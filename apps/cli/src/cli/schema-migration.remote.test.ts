// The tests of schema-migration.test.ts once more, with each command through
// agent-backlog serve over the test's database.
await import(
  new URL('./schema-migration.test.ts?backend=remote', import.meta.url).href
);
