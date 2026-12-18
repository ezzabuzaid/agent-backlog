# Agents

Nx monorepo on npm workspaces. Runnable products are in `apps/`, shared modules in `packages/`, repo tools in `tools/`, and the Claude Code mod in `backlog-tickets/` (its targets come from `@zukhruf/nx/mod`).

Any work on an evaluation dataset (`apps/eval/dataset`, `packages/datasets`, `packages/coding-agent-sessions`, or a new dataset) follows [docs/dataset-framework.md](docs/dataset-framework.md): its rulings, layers, machinery and gap order.

## Commands

- Run each command through an Nx target, from the workspace root: `npx nx run <project>:<target>`.
- `npx nx run <project>:typecheck` runs `lint`, `format:check`, then `tsc`. Never run raw `tsc`.
- `npx nx run <project>:test` builds the dependencies first.
- A check changes no file. `npx nx run <project>:format` writes the files.
- Read `npx nx show project <project> --json` before you say that a target exists. Most targets are inferred, so no file lists them.
- `apps/eval/search` is a [capricious](https://github.com/ezzabuzaid/capricious) root: run its bin from the repo root, `npx capricious <command> --root apps/eval/search --env-file .env` (`HF_TOKEN` is the devbox's Hugging Face login, a write token that machines' `modules/hugging-face.nix` exports in every shell: the search root reads the private dataset with it, the builders of `apps/eval/dataset` publish with it; `.env` holds the other keys). Never run `capricious judge` or `judge-check` without Ezz's go: each sends a paid batch. `apps/eval/search/output/cache/` holds the search indexes, the vectors and OpenRouter's paid reranker scores, and `apps/eval/dataset/output/cache/` the synthetic queries' generations, both git-ignored: move them, never delete them.
- When Nx stops with an error that you do not expect, run it again with the output in a file: `NX_DAEMON=false npx nx … > log 2>&1; echo $?`.

## Live checkout

- On the Mac the global `agent-backlog` runs from this checkout's `apps/cli` source, so a broken save breaks every Mac session at once. Keep the CLI runnable after every saved edit; check with `cd /tmp && agent-backlog items list -n 1 --json --repository agent-backlog` (outside a git checkout the CLI needs `--repository`, since 0c6e8ed).
- Keep work that does not run yet as a patch outside the checkout, and apply it when it runs.
- On devbox the CLI and the server run from the installed `main` head, which a timer moves to `main` within 10 minutes. Keep a store or wire change compatible between the Mac's checkout and devbox's `main`.
- Dry-run a schema change on a `sqlite3 .backup` copy of the live database before the push.
