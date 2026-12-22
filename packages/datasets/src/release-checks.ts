import type { DraftRelease } from './draft-release.ts';
import { findMissingOrDoubledRows } from './missing-or-doubled-row.ts';
import { findNearDuplicates } from './near-duplicates-on-two-sides.ts';
import { findQueriesOnTwoSides } from './query-on-two-sides.ts';
import type { ReleaseLock } from './release-lock.ts';
import { ReleaseRefused } from './release-refused.ts';

const checks = [
  {
    name: 'query-on-two-sides',
    severity: 'error',
    findRows: findQueriesOnTwoSides,
  },
  {
    name: 'missing-or-doubled-row',
    severity: 'error',
    findRows: findMissingOrDoubledRows,
  },
  {
    name: 'near-duplicates-on-two-sides',
    severity: 'warn',
    findRows: findNearDuplicates,
  },
] as const;

export function checkRelease(
  dataset: string,
  release: DraftRelease,
): ReleaseLock['checks'] {
  const results = checks.map(({ name, severity, findRows }) => ({
    name,
    severity,
    rows: findRows(release),
  }));
  const failures = results
    .filter(({ severity, rows }) => severity === 'error' && rows.length > 0)
    .map(({ name, rows }) => ({ check: name, rows }));
  if (failures.length > 0) throw new ReleaseRefused(dataset, failures);
  return results.map(({ name, severity, rows }) => ({
    name,
    severity,
    failing: rows.length,
  }));
}
