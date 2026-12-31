# Agents

Nx monorepo on npm workspaces. Runnable products are in `apps/`, shared modules in `packages/`, repo tools in `tools/`, and the Claude Code mod in `backlog-tickets/` (its targets come from `@zukhruf/nx/mod`).

Any work on an evaluation dataset (`apps/eval/dataset-builder`, `packages/coding-agent-sessions`, or a new dataset; the framework itself is `@capricious/datasets`, in the capricious repo) follows [docs/dataset-framework.md](docs/dataset-framework.md): its rulings, layers, machinery and gap order.

## Commands

- Run each command through an Nx target, from the workspace root: `npx nx run <project>:<target>`.
- `npx nx run <project>:typecheck` runs `lint`, `format:check`, then `tsc`. Never run raw `tsc`.
- `npx nx run <project>:test` builds the dependencies first.
- A check changes no file. `npx nx run <project>:format` writes the files.
- Read `npx nx show project <project> --json` before you say that a target exists. Most targets are inferred, so no file lists them.
- `apps/eval/search` is a [capricious](https://github.com/ezzabuzaid/capricious) root: run its bin from the repo root, `npx capricious <command> --root apps/eval/search`, with `npx varlock run --path apps/eval/search/.env.schema --` before it for a system that asks a model (it reads the drafts from the local hub, which `npx nx run eval-dataset-builder:stage` starts and fills; `.env.schema` names the one key, which is in the secret store of the OS). `capricious judge` on a `dev` split needs no go (Ezz, 2026-12-31): read the count of `capricious plan`, then run it. Never run it on `test`, or run `judge-check`, without Ezz's go. Each spends the usage limits of the Claude plans through claude-pool (the cost it prints is Anthropic's list price, and nobody is charged). While he is away, a proof of up to 20 small calls on the plans is allowed and is listed for him when he is back (Ezz, 2026-12-27). `apps/eval/search/output/cache/paid/` holds OpenRouter's paid vectors and reranker scores, git-ignored: move it, never delete it. The search indexes beside it, in `output/cache/elt/`, are built again from it: `npx nx run eval-search:prune-indexes` removes those that no collection reads. The systems `similar*`, `meaning*`, `merged` and `any-word-windows-meaning-reranked` pay OpenRouter for embeddings and send it private backlog text, so a `capricious repro` with no stage name runs the paid embedder and the paid rerankers too: name the stage.
- When Nx stops with an error that you do not expect, run it again with the output in a file: `NX_DAEMON=false npx nx … > log 2>&1; echo $?`.

## elt code

An app on `@eltjs/elt` has one file for each `Connection`, which default-exports it, and a `pipeline.ts` that default-exports `new Pipeline`. A dataset project has no `pipeline.ts`: `capricious-datasets build` makes the pipeline from its files (#11228). Each step writes its own `new Copy(stream, target, { id, syncMode, destinationSyncMode })`. No function wraps `Copy`, `Connection` or `Pipeline` (Ezz, 2026-12-22; zukhruf #9642 will lint it). Copy the shape of `apps/eval/dataset-builder/src`.

## Live checkout

- On the Mac the global `agent-backlog` runs from this checkout's `apps/cli` source, so a broken save breaks every Mac session at once. Keep the CLI runnable after every saved edit; check with `cd /tmp && agent-backlog items list -n 1 --json --repository agent-backlog` (outside a git checkout the CLI needs `--repository`, since 0c6e8ed).
- Keep work that does not run yet as a patch outside the checkout, and apply it when it runs.
- On devbox the CLI and the server run from the installed `main` head, which a timer moves to `main` within 10 minutes, but not to a version that `doctor --on-copy` or a search after the switch refuses: that one gets a backlog item (#11722). Keep a store or wire change compatible between the Mac's checkout and devbox's `main`.
- Before the push of a schema change, a search change or a package move, try the checkout on a copy of the live data, on devbox: `env -u AGENT_BACKLOG_URL node --conditions=@agent-backlog/source apps/cli/src/cli.ts doctor --on-copy`.
