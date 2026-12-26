import { readFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { isAbsolute, join } from 'node:path';

import { isErrno } from '@zukhruf/fs';
import { z } from 'zod';

// The user's settings can name a proxy, such as claude-pool, that answers with
// another login. They win over the environment, and this flag wins over them.
const DIRECT = [
  '--settings',
  JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://api.anthropic.com' } }),
] as const;

// Claude Code would spend each of these in place of the plan login.
const OTHER_CREDENTIALS = {
  ANTHROPIC_API_KEY: undefined,
  ANTHROPIC_AUTH_TOKEN: undefined,
  CLAUDE_CODE_USE_BEDROCK: undefined,
  CLAUDE_CODE_USE_VERTEX: undefined,
  CLAUDE_CODE_USE_FOUNDRY: undefined,
  // The folder of the credentials, away from the record of their login.
  CLAUDE_SECURESTORAGE_CONFIG_DIR: undefined,
};

/** What Claude Code records of the login that it is signed in with. */
const loginRecord = z.object({
  oauthAccount: z.object({ hasExtraUsageEnabled: z.boolean() }),
});

// Claude Code reads its first files before it applies these, and the rest from
// where they point, so which record counts cannot be told.
const settingsInPlace = z.object({
  env: z
    .object({
      CLAUDE_CONFIG_DIR: z.undefined().optional(),
      CLAUDE_SECURESTORAGE_CONFIG_DIR: z.undefined().optional(),
      HOME: z.undefined().optional(),
    })
    .optional(),
});

/** This machine's own Claude login, as a Claude Code process with `env` finds it. */
export class OwnLogin {
  readonly #env: NodeJS.ProcessEnv;

  constructor(env: NodeJS.ProcessEnv) {
    this.#env = env;
  }

  /**
   * The arguments and the environment with which Claude Code talks to Anthropic
   * on this login. Rejects unless the record of the login says that paid extra
   * usage is off: with it on, a call past the limit of the plan is billed.
   */
  async withoutExtraUsage(): Promise<{
    readonly args: readonly string[];
    readonly env: NodeJS.ProcessEnv;
  }> {
    const { path, text } = await this.#record();
    const { oauthAccount } = this.#parsed(
      loginRecord,
      { path, text },
      { misfit: 'does not say', remedy: 'Sign in with "claude auth login"' },
    );
    if (oauthAccount.hasExtraUsageEnabled)
      throw new Error(
        `The Claude login of this machine has paid extra usage on (${path}): a run past the plan limit would be billed. Switch it off at https://claude.ai/settings/usage, then sign in again with "claude auth login".`,
      );
    return { args: DIRECT, env: { ...this.#env, ...OTHER_CREDENTIALS } };
  }

  /** The one record that Claude Code uses. */
  async #record() {
    const named = this.#folder('CLAUDE_CONFIG_DIR');
    const home = this.#folder('HOME') ?? userInfo().homedir;
    const folder = named ?? join(home, '.claude');
    const path = join(named ?? home, '.claude.json');
    if (!isAbsolute(folder))
      throw this.#unknown(
        path,
        'is not an absolute path',
        'Name CLAUDE_CONFIG_DIR and HOME in full',
      );

    const settings = join(folder, 'settings.json');
    this.#parsed(
      settingsInPlace,
      { path: settings, text: (await this.#text(settings)) ?? '{}' },
      {
        misfit:
          'names CLAUDE_CONFIG_DIR, CLAUDE_SECURESTORAGE_CONFIG_DIR or HOME',
        remedy: 'Correct that file',
      },
    );

    const old = join(folder, '.config.json');
    const oldText = await this.#text(old);
    if (oldText !== undefined) return { path: old, text: oldText };
    const text = await this.#text(path);
    if (text === undefined)
      throw this.#unknown(
        path,
        'is missing',
        'Sign in with "claude auth login"',
      );
    return { path, text };
  }

  /** Claude Code takes an empty name for none. */
  #folder(name: 'CLAUDE_CONFIG_DIR' | 'HOME') {
    const folder = this.#env[name];
    return folder === '' ? undefined : folder;
  }

  async #text(path: string) {
    try {
      return await readFile(path, 'utf8');
    } catch (error) {
      if (isErrno(error, 'ENOENT')) return undefined;
      throw error;
    }
  }

  /** Without the error of the parser, which quotes the private file. */
  #parsed<T>(
    schema: z.ZodType<T>,
    { path, text }: { readonly path: string; readonly text: string },
    { misfit, remedy }: { readonly misfit: string; readonly remedy: string },
  ): T {
    try {
      return schema.parse(JSON.parse(text));
    } catch (error) {
      if (error instanceof SyntaxError)
        throw this.#unknown(path, 'is not JSON', remedy);
      if (error instanceof z.ZodError)
        throw this.#unknown(path, misfit, remedy);
      throw error;
    }
  }

  #unknown(path: string, why: string, remedy: string) {
    return new Error(
      `Cannot tell whether the Claude login of this machine has paid extra usage on: ${path} ${why}. ${remedy}.`,
    );
  }
}
