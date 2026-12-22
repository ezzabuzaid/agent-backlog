import { hash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

import z from 'zod';

import { InvalidReleaseLock } from './invalid-release-lock.ts';

type Content = {
  release: string;
  asOf: string;
  rules: Readonly<Record<string, string>>;
  tables: Readonly<Record<string, { rows: number; sha256: string }>>;
  splits: Readonly<Record<string, Readonly<Record<string, number>>>>;
  funnel: Readonly<Record<string, Readonly<Record<string, number>>>>;
  checks: readonly {
    name: string;
    severity: 'warn' | 'error';
    failing: number;
  }[];
};

const count = z.number().int().nonnegative();

export const lockFile = z.strictObject({
  release: z.string(),
  asOf: z.string(),
  rules: z.record(z.string(), z.string()),
  tables: z.record(
    z.string(),
    z.strictObject({ rows: count, sha256: z.string() }),
  ),
  splits: z.record(z.string(), z.record(z.string(), count)),
  funnel: z.record(z.string(), z.record(z.string(), count)),
  checks: z.array(
    z.strictObject({
      name: z.string(),
      severity: z.enum(['warn', 'error']),
      failing: count,
    }),
  ),
  digest: z.string(),
});

function compareKeys([a]: [string, unknown], [b]: [string, unknown]) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

// Keys are sorted at every depth so the digest depends on content, not on insertion order.
function canonicalJson(value: unknown) {
  return JSON.stringify(value, (_key, nested: unknown) => {
    if (nested === null || typeof nested !== 'object' || Array.isArray(nested))
      return nested;
    return Object.fromEntries(Object.entries(nested).sort(compareKeys));
  });
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

export class ReleaseLock {
  readonly release: Content['release'];
  // The bronze as-of point the build read.
  readonly asOf: Content['asOf'];
  // Table → rule fingerprint.
  readonly rules: Content['rules'];
  readonly tables: Content['tables'];
  // Subset → split → number of queries.
  readonly splits: Content['splits'];
  // Table → reason → rows not kept.
  readonly funnel: Content['funnel'];
  readonly checks: Content['checks'];
  readonly digest: string;

  constructor(content: Content) {
    const { release, asOf, rules, tables, splits, funnel, checks } = deepFreeze(
      structuredClone(content),
    );
    this.release = release;
    this.asOf = asOf;
    this.rules = rules;
    this.tables = tables;
    this.splits = splits;
    this.funnel = funnel;
    this.checks = checks;
    this.digest = hash(
      'sha256',
      canonicalJson({ release, asOf, rules, tables, splits, funnel, checks }),
    );
    Object.freeze(this);
  }

  toJSON() {
    return {
      release: this.release,
      asOf: this.asOf,
      rules: this.rules,
      tables: this.tables,
      splits: this.splits,
      funnel: this.funnel,
      checks: this.checks,
      digest: this.digest,
    };
  }

  async write(path: string) {
    await writeFile(path, `${JSON.stringify(this, null, 2)}\n`);
  }

  static async read(path: string): Promise<ReleaseLock> {
    const text = await readFile(path, 'utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw new InvalidReleaseLock(`${path} is not valid JSON.`, {
        cause: error,
      });
    }
    const result = lockFile.safeParse(parsed);
    if (!result.success)
      throw new InvalidReleaseLock(
        `${path} is not a release lock: ${z.prettifyError(result.error)}`,
        { cause: result.error },
      );
    return verifyDigest(path, result.data);
  }
}

export function verifyDigest(
  path: string,
  { digest, ...content }: z.infer<typeof lockFile>,
): ReleaseLock {
  const lock = new ReleaseLock(content);
  if (lock.digest !== digest)
    throw new InvalidReleaseLock(
      `${path} stores digest ${digest}, but its content hashes to ${lock.digest}.`,
    );
  return lock;
}
