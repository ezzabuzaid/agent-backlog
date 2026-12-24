import type { ModelCompleteRequest, ModelCompleteResult } from 'claude-code';

/** `job.json` of a job folder, which `ClaudeCodeBatch` writes. */
export type Job = {
  /** How many calls run at the same time. */
  readonly concurrency: number;
  /**
   * The first byte and the length of each request's line in `requests.jsonl`:
   * one `$.fs.read` answers at most 4 MiB, and a job can be larger.
   */
  readonly lines: readonly (readonly [offset: number, length: number])[];
};

/** One line of `requests.jsonl`. */
export type JobRequest = {
  readonly id: string;
  readonly ask: ModelCompleteRequest;
};

/**
 * `rows/<line number>.json`: what the model call gave, or why Claude Code
 * refused to send it. `ClaudeCodeBatch` decides whether it is an answer.
 */
export type Row =
  | ModelCompleteResult
  | {
      readonly isAnswered: false;
      readonly reason: 'refused';
      readonly error: string;
    };

/**
 * `stop.json`: the error that stopped the job, which only a person can clear.
 * `last-error.json`: the last error of the last request that ran out of tries.
 */
export type Fault = Extract<
  ModelCompleteResult,
  { readonly isAnswered: false }
>;
