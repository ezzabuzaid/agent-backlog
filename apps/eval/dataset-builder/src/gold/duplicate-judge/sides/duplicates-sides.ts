/**
 * The salt and the dev share that agent-backlog-duplicates gives its roles
 * with (gold/duplicates/duplicates.ts). Both datasets hold the same tickets, so
 * with another salt a ticket could be on dev in one and on test in the other.
 */
export const duplicatesSides = {
  salt: 'agent-backlog-duplicates',
  devShare: 0.5,
} as const;
