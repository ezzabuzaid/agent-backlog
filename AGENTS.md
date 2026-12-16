# Agents

Nx monorepo on npm workspaces. Runnable products are in `apps/`, shared modules in `packages/`, and repo tools in `tools/`.

## Commands

- Run each command through an Nx target, from the workspace root: `npx nx run <project>:<target>`.
- `npx nx run <project>:typecheck` runs `lint`, `format:check`, then `tsc`. Never run raw `tsc`.
- `npx nx run <project>:test` builds the dependencies first.
- A check changes no file. `npx nx run <project>:format` writes the files.
- Read `npx nx show project <project> --json` before you say that a target exists. Most targets are inferred, so no file lists them.
- In zsh, quote a task name in a variable (`"${p}:lint"`): `:l` and `:t` are modifiers.
- `apps/eval/search` is a [capricious](https://github.com/ezzabuzaid/capricious) root: run its bin from the repo root, `npx capricious <command> --root apps/eval/search --env-file .env` (`.env` holds `HF_TOKEN`, a token of the private dataset: the search root reads it, the builders of `apps/eval/dataset` write it). Never run `capricious judge` or `judge-check` without Ezz's go: each sends a paid batch. `apps/eval/search/output/cache/` holds the search indexes, the vectors and OpenRouter's paid reranker scores, and `apps/eval/dataset/output/cache/` the synthetic queries' generations, both git-ignored: move them, never delete them.
- When Nx stops with an error that you do not expect, run it again with the output in a file: `NX_DAEMON=false npx nx … > log 2>&1; echo $?`.
