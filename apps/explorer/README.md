# Explorer

The web UI over the global backlog database, `~/.agent-backlog/backlog.sqlite`,
or over the `agent-backlog serve` of `AGENT_BACKLOG_URL` when it is set.

## Run the explorer

Opening `explorer.playground` serves the UI. To start it by hand, from this folder:

```sh
npx vite
```

The page and its API (`src/server/backlog-api.ts`, a Vite plugin) resolve the
workspace packages to their source through the `@agent-backlog/source`
condition, so neither needs a build first.

The interface defaults to all repositories and refreshes from SQLite every five
seconds. It only reads: every change goes through the `agent-backlog` CLI, so
agents have one surface that writes.
