/**
 * The merge candidate's order: the items that hold every word, those that
 * the search by meaning and words ranks first in its order, then the rest in
 * their keyword order. An id that only the fused search finds is left out,
 * so the list holds exactly the keyword matches.
 */
export function fusedOrder(
  matches: readonly number[],
  fused: readonly number[],
): number[] {
  const matched = new Set(matches);
  const ranked = fused.filter((id) => matched.has(id));
  const placed = new Set(ranked);
  return [...ranked, ...matches.filter((id) => !placed.has(id))];
}
