// The tests of search.test.ts once more, with each command through
// agent-backlog serve over the test's database.
await import(new URL('./search.test.ts?backend=remote', import.meta.url).href);
