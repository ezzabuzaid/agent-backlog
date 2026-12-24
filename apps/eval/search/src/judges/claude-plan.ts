import { sanitizeJsonSchema } from '@ai-sdk/anthropic/internal';
import { Backoff, type WallClock, delay } from '@zukhruf/async';
import type { LanguageModelProvider } from '@zukhruf/batch';
import {
  APICallError,
  NoObjectGeneratedError,
  UnsupportedFunctionalityError,
  generateId,
} from 'ai';
import { asLanguageModelUsage } from 'ai/internal';
import { z } from 'zod';

import { ClaudeCodeHost } from './claude-code-host.ts';

type Model = Extract<
  ReturnType<LanguageModelProvider['languageModel']>,
  { readonly specificationVersion: 'v4' }
>;
type Options = Parameters<Model['doGenerate']>[0];
type Result = Awaited<ReturnType<Model['doGenerate']>>;
type Schema = Parameters<typeof sanitizeJsonSchema>[0];

// Every setting that `$.model.complete` applies, and each is required: a
// request with another one, or without one, is refused, not sent with a default
// of Claude Code.
const settings = z
  .strictObject({
    prompt: z.tuple([
      z.strictObject({
        role: z.literal('user'),
        content: z.tuple([
          z.strictObject({
            type: z.literal('text'),
            text: z.string(),
            providerOptions: z.undefined().optional(),
          }),
        ]),
        providerOptions: z.undefined().optional(),
      }),
    ]),
    maxOutputTokens: z.int().positive(),
    responseFormat: z.strictObject({
      type: z.literal('json'),
      schema: z.custom<Schema>(
        (value) => typeof value === 'object' && value !== null,
      ),
    }),
    providerOptions: z.strictObject({
      anthropic: z.strictObject({
        effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']),
      }),
    }),
    // The AI SDK adds these two to each request.
    toolChoice: z.strictObject({ type: z.literal('auto') }).optional(),
    headers: z.strictObject({ 'user-agent': z.string() }),
  })
  .transform(
    ({ prompt, maxOutputTokens, responseFormat, providerOptions }) => ({
      prompt: prompt[0].content[0].text,
      maxTokens: maxOutputTokens,
      effort: providerOptions.anthropic.effort,
      // As the AI SDK's own Anthropic provider sends it: the API refuses a
      // schema with a keyword that it does not take.
      schema: sanitizeJsonSchema(responseFormat.schema),
    }),
  );

const tokens = z.int().nullish();
const usage = z.object({
  input_tokens: z.int(),
  output_tokens: z.int(),
  cache_read_input_tokens: tokens,
  cache_creation_input_tokens: tokens,
});
const answered = z.object({
  isAnswered: z.literal(true),
  text: z.string(),
  isSchemaApplied: z.boolean().optional(),
  usage,
});
const emptyReply = z.object({
  isAnswered: z.literal(false),
  reason: z.literal('empty-reply'),
  usage,
});
const unanswered = z.discriminatedUnion('reason', [
  z.object({
    isAnswered: z.literal(false),
    reason: z.literal('api-error'),
    error: z.string(),
    /** The HTTP status; null when no response arrived. */
    status: z.int().nullable(),
  }),
  z.object({
    isAnswered: z.literal(false),
    reason: z.literal('refused'),
    /** Why Claude Code did not send the request. */
    error: z.string(),
  }),
  z.object({ isAnswered: z.literal(false), reason: z.literal('aborted') }),
]);
const modelReply = z.discriminatedUnion('isAnswered', [
  answered,
  z.discriminatedUnion('reason', [emptyReply, unanswered]),
]);
type Reply = z.infer<typeof modelReply>;
type PaidReply = z.infer<typeof answered> | z.infer<typeof emptyReply>;

const isLimited = (reply: Reply) =>
  !reply.isAnswered &&
  reply.reason === 'api-error' &&
  reply.error === 'rate_limit';

const limitWaits = new Backoff({
  initial: 1000,
  multiplier: 2,
  max: 300_000,
  jitter: { kind: 'none' },
});

// The session window of a plan is 5 hours, so a longer limit is no session limit.
const LIMIT_BOUND = 5.25 * 60 * 60 * 1000;

// A limit on the requests of one minute clears before this, and is not worth a
// line.
const LONG_WAIT = 120_000;

type Wait = { readonly since: number };

/**
 * Waits out the refusals of the plan, each request for itself. The requests
 * that wait long share one line on stderr.
 */
class PlanLimit {
  readonly #clock: WallClock;
  readonly #longWaits = new Set<Wait>();

  constructor(clock: WallClock) {
    this.#clock = clock;
  }

  /**
   * Asks a refused request again until the plan takes it. Throws when the limit
   * is no limit of the session window.
   */
  async waitOut(
    ask: () => Promise<Reply>,
    signal: AbortSignal | undefined,
  ): Promise<Reply> {
    const clock = this.#clock;
    const wait = { since: clock.performance.now() };
    try {
      for (let refusals = 0; ; refusals += 1) {
        const waited = clock.performance.now() - wait.since;
        const left = LIMIT_BOUND - waited;
        if (left <= 0)
          throw new Error(
            'The Claude plan refused a request for 5 hours and 15 minutes. A limit longer than its 5-hour window is a weekly limit, or a refusal of this route.',
          );
        if (waited >= LONG_WAIT) this.#tell(wait, left);
        await delay(Math.min(limitWaits.duration(refusals), left), {
          clock,
          signal,
        });
        const reply = await ask();
        if (isLimited(reply)) continue;
        if (this.#longWaits.delete(wait) && this.#longWaits.size === 0)
          process.stderr.write(
            'Claude plan: the wait for the limit is over.\n',
          );
        return reply;
      }
    } finally {
      this.#longWaits.delete(wait);
    }
  }

  #tell(wait: Wait, left: number) {
    if (this.#longWaits.size === 0) {
      const end = new Date(this.#clock.Date.now() + left);
      process.stderr.write(
        `Claude plan: the limit is reached. Requests wait for it until ${end.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'long' })}, then the send stops.\n`,
      );
    }
    this.#longWaits.add(wait);
  }
}

/**
 * The models of the Claude plan that Claude Code is signed in to: each call is
 * one `$.model.complete` of one Claude Code session, so it spends the plan's
 * usage limits and no API key.
 *
 * A plan or rate limit is waited out, for the length of the plan's session
 * window, and stderr says when a wait of minutes starts and ends. A fault of
 * one request is an `APICallError`, which the AI SDK retries when it can clear.
 * On the SDK's first try, whose error it does not wrap in a `RetryError`, a paid
 * reply that is unfit is a `NoObjectGeneratedError` with its usage, and a fault
 * that a person must clear is a plain `Error`, on which `LocalBatch` stops the
 * whole send.
 */
export class ClaudePlan implements LanguageModelProvider, AsyncDisposable {
  readonly #clock: WallClock;
  readonly #limit: PlanLimit;
  readonly #host: ClaudeCodeHost;

  /**
   * `env` is the environment of Claude Code, which its PATH finds. `clock` is
   * `globalThis`, but in a test.
   */
  constructor({
    env,
    clock,
  }: {
    readonly env: NodeJS.ProcessEnv;
    readonly clock: WallClock;
  }) {
    this.#clock = clock;
    this.#limit = new PlanLimit(clock);
    this.#host = new ClaudeCodeHost(env, clock);
  }

  languageModel(modelId: string): Model {
    return {
      specificationVersion: 'v4',
      // The part before the dot names the price list.
      provider: 'anthropic.claude-code',
      modelId,
      supportedUrls: {},
      doGenerate: (options) => this.#generate(modelId, options),
      doStream: () =>
        Promise.reject(
          new UnsupportedFunctionalityError({ functionality: 'streaming' }),
        ),
    };
  }

  async [Symbol.asyncDispose]() {
    await this.#host[Symbol.asyncDispose]();
  }

  async #generate(
    model: string,
    { abortSignal, ...options }: Options,
  ): Promise<Result> {
    const ask = settings.parse(
      Object.fromEntries(
        Object.entries<unknown>(options).filter(
          ([, value]) => value !== undefined,
        ),
      ),
    );
    const askHost = async () =>
      modelReply.parse(await this.#host.ask({ model, ...ask }, abortSignal));
    const first = await askHost();
    const reply = isLimited(first)
      ? await this.#limit.waitOut(askHost, abortSignal)
      : first;
    if (reply.isAnswered || reply.reason === 'empty-reply')
      return this.#result(reply, model, ask.maxTokens);
    throw this.#fault(reply);
  }

  #result(reply: PaidReply, modelId: string, maxTokens: number): Result {
    const {
      input_tokens: noCache,
      output_tokens: output,
      cache_read_input_tokens,
      cache_creation_input_tokens,
    } = reply.usage;
    const cacheRead = cache_read_input_tokens ?? 0;
    const cacheWrite = cache_creation_input_tokens ?? 0;
    const usage: Result['usage'] = {
      inputTokens: {
        total: noCache + cacheRead + cacheWrite,
        noCache,
        cacheRead,
        cacheWrite,
      },
      outputTokens: { total: output, text: undefined, reasoning: undefined },
    };
    const text = reply.isAnswered ? reply.text : '';
    const unfit = (message: string, finishReason: 'stop' | 'length') =>
      new NoObjectGeneratedError({
        message: `Claude Code: ${message}`,
        text,
        response: {
          id: generateId(),
          timestamp: new Date(this.#clock.Date.now()),
          modelId,
        },
        usage: asLanguageModelUsage(usage),
        finishReason,
      });
    // Claude Code sends a higher cap than the one it is asked for, and does not
    // say whether the cap cut the reply. So the cap is held here.
    if (output >= maxTokens)
      throw unfit(
        `the reply has ${output} tokens and the cap is ${maxTokens}`,
        'length',
      );
    if (!reply.isAnswered) throw unfit('the reply has no text', 'stop');
    if (reply.isSchemaApplied !== true)
      throw unfit('the schema was not applied', 'stop');
    return {
      content: [{ type: 'text', text }],
      finishReason: { unified: 'stop', raw: undefined },
      usage,
      warnings: [],
    };
  }

  /** The error of a call that gave no reply; each unnamed kind stops the send. */
  #fault(reply: z.infer<typeof unanswered>): Error {
    switch (reply.reason) {
      case 'aborted':
        return this.#callError('no reply in ten minutes', {
          isRetryable: true,
        });
      case 'refused':
        return this.#callError(reply.error, { isRetryable: false });
      case 'api-error': {
        const { error: kind, status } = reply;
        const statusCode = status ?? undefined;
        const message = status === null ? kind : `${kind} (HTTP ${status})`;
        switch (kind) {
          case 'overloaded':
          case 'server_error':
            return this.#callError(message, { statusCode, isRetryable: true });
          case 'invalid_request':
          case 'model_not_found':
          case 'max_output_tokens':
            return this.#callError(message, { statusCode, isRetryable: false });
          case 'unknown':
            // No response arrived: a dropped connection.
            if (status === null)
              return this.#callError('no response arrived', {
                isRetryable: true,
              });
        }
        return new Error(`Claude Code cannot answer: ${message}`);
      }
    }
  }

  #callError(
    message: string,
    fault: { readonly statusCode?: number; readonly isRetryable: boolean },
  ) {
    return new APICallError({
      message: `Claude Code: ${message}`,
      url: 'claude-code:$.model.complete',
      requestBodyValues: {},
      ...fault,
    });
  }
}
