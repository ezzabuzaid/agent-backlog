import type { Listing, Step } from '@deepagents/trajectory';

// A date-time field's canonical form: UTC to the millisecond.
export function instant(date: Date): string {
  return date.toISOString();
}

// Every Claude Code step a probe of 39,712 steps read carried a time, so a
// step without one is a transcript this source cannot place, not a row with a
// filler time.
export function stepTime(listing: Listing<unknown>, step: Step): string {
  if (step.timestamp == null)
    throw new TypeError(
      `Step ${step.step_id} of session ${listing.id} records no time`,
    );
  return instant(new Date(step.timestamp));
}
