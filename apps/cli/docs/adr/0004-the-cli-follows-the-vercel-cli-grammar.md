# 4. The CLI follows the Vercel CLI grammar

Status: accepted, 2026-12-17. Tracked in #8815.

Amended on 2026-12-17: the SQLite bench (`apps/sqlite-bench`) was removed, as
its pilot had its answer. The eval's reader in
`apps/eval/dataset/src/sources/agent-searches/backlog-calls.ts` is now the
only reader of both grammars, so the copy entry C12 left `docs/copied-code.md`.

Amended on 2026-12-22: that reader is now
`apps/eval/dataset-builder/src/backlog-cli/command-lines.ts`.

Amended on 2026-12-24: that file is now
`apps/eval/dataset-builder/src/silver/backlog-cli/backlog-cli.ts`, with one
class for each grammar: `VerbCli` and `NounVerbCli`.

## Context

Agents and people run the CLI many times each day. Before this decision, the
CLI had these defects:

- One set of options served all 18 commands. A command accepted an option that
  it did not read, and did nothing with it (#7151, #8312).
- A refusal of the database came out as a raw SQLite error, with no reason and
  no next command (#7446, #6261).
- A cancel, or a declined removal, exited 0.
- Only `process.stdin.isTTY` decided whether to prompt. An agent on a terminal
  could get a prompt that it cannot answer.
- `list`, `ready`, `decisions` and `stats` registered the current repository.
  A read made a write.
- The verbs did not say what they destroy: `remove` destroyed an item, and the
  tool had no command to take a condition out of an item (ADR 0003).
- The short options `-d`, `-s`, `-t`, `-k` and `-w` were letters that the guide
  reserves for other uses or does not list. `--until <text>` used the name of
  the guide's standard time range option.

The Vercel CLI guide (<https://vercel.com/design/cli>) gives one set of rules
for the grammar, the options, the modes, the consent, the errors and the JSON
of a CLI. On 2026-12-16 the owner chose to follow the guide in full, with the
rename of the commands (#8815).

## Decision

The CLI follows the guide. These are the parts:

1. **Noun and verb.** A command is `agent-backlog <noun> <verb> [<id>]
[options]`. The nouns are plural: `items`, `conditions` and `repos`. A noun
   alone runs its `list`. The verbs come from the guide's table:
   - `items list | inspect | create | update | complete | reopen | delete | stats`
   - `conditions list | add | remove | resolve`
   - `repos list | relink`

   `delete` destroys an item. `remove` takes a condition out of its item; the
   item stays. `create` makes an item, which has its own lifecycle; `add` puts
   a condition on an item. `relink` is a new verb: the guide's `move` changes a
   position in an ordered list, and its `link` joins a folder to a project.
   Four commands stay at the top: `ready`, a shortcut that ADR 0001 teaches;
   and `doctor`, `explore` and `serve`, which are tools on this machine. `help`
   is new.

2. **Options of each command.** Each command declares its own operands and
   options. An option of another command fails with `unknown_option`. Options
   come after the command. Only `--json`, `--non-interactive` and `--no-color`
   are global. The short letters are those of the guide (`-h`, `-v`, `-y`,
   `-n`, `-q`, `-a`) and `-r, --repository`, which most commands take. The
   search option is `-q, --query`; the until condition option is `--event`;
   the note of a met condition and the answer of a decision are `--message`.

3. **Context before effects.** Each command declares its context: none, a
   repository, the setup of a repository, an item or a condition. The CLI
   resolves the context before the command runs. A read never registers a
   repository. Only `items create` registers the current checkout. In a
   checkout that is not registered, a read gives an empty result.

4. **Consent by consequence.** Each write declares its highest tier:
   - Ordinary: no question.
   - Destructive: a Yes/No question, or `--yes`. `conditions remove` is
     destructive only when the condition holds a met note or an answer, which
     are the user's words. `repos relink` is destructive only when it deletes
     an empty repository.
   - Severe: the user types the item ID, or gives `--yes`. `items delete` is
     severe, because an item holds the user's words.

   `--dry-run` on these three commands shows the effects and changes nothing.
   Without a prompt and without `--yes`, the write fails with
   `confirmation_required`, and its data lists the effects.

5. **Modes in one place.** `--json`, `--non-interactive`, `CI`, an agent
   (`CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, `AI_AGENT`), or a stdin or stderr
   that is no terminal, turns the prompts off. A command never reads these
   itself.

6. **Typed reasons and exit codes.** A failure is a `CliError` with a status,
   a reason from one list, a message, data and next commands. With `--json`,
   it is one line of JSON on stderr, and stdout stays empty. `status` is
   `action_required` when an input or an approval would let the command run.
   The class of the reason sets the exit code: 2 for a usage error or a missing
   input, 1 for any other failure, 130 for a cancel or a declined confirmation.
   The CLI maps each refusal of the backlog (`packages/backlog`) to its reason,
   for example `BlockingItemRemovalError` to `item_has_dependents`.

7. **JSON envelopes.** A result has its noun as the key:
   - read one: `{ "item": {…} }`;
   - list: `{ "items": […], "pagination": { "next": null } }`;
   - write: `{ "<noun>": {…}, "outcome", "next" }`, where the outcome is the
     verb in the past tense, `unchanged` for a write that changes nothing, or
     `planned` for a dry run.

   `help --json`, and `<command> --help --json`, give each command as data.

8. **No aliases.** An old command word fails with `unknown_command`, and the
   message names the new command (`done` gives `items complete`). The guide
   keeps a deprecated alias for one major version. This tool keeps none.

## Consequences

- Every caller of the CLI changes with this decision: the backlog-tickets mod,
  the hooks and skills of agent-plugin, the git-hooks of zukhruf, and the
  memories and prose that name commands. A caller that is not changed fails
  with `unknown_command`, and the message tells it the new command.
- The Claude Code transcripts that the eval and the SQLite bench read hold the
  old words. Their readers read both grammars, because the transcripts are a
  record of history, not calls to the CLI (`docs/copied-code.md` C12).
- The session events keep their actions (`add`, `wait`, `met`, `ask`,
  `decide`, `done`, `reopen`, `remove`): they are stored data, and a rename
  needs a schema change.
- An agent can read the result of each command with one shape for each kind,
  and can act on a failure by its reason, without reading the message.
- A read in a new checkout no longer registers it. A checkout that was moved
  must be relinked before its first `items create`, or it gets a new
  repository.
- `ready` still writes the marks of the items it saw, a write inside a read.
  "Newly ready" is its job (ADR 0001).

## Alternatives that we did not choose

- **Keep the old words as aliases for a time.** The guide asks for this when a
  contract changes. Two names keep two paths alive, and agents learn both. An
  old word fails, and its message names the new command.
- **More shortcuts at the top** (`list`, `inspect`). The guide allows them for
  the primary resource. One path for each command keeps agents on one form.
  Only `ready` stays.
- **`items close`**, as gh and beads have. `close` is not in the guide's verb
  table, and `complete` is.
- **`decisions` as a noun.** A decision is a kind of condition (ADR 0001). It
  is `conditions list --kind decision`.
- **`--force` as the consent to delete**, as beads has. The guide's `--force`
  replaces or runs again, and is not consent.
- **A condition addressed by its item and its blocking item**, as
  `bd dep remove` does. Condition IDs are unique across kinds (ADR 0002), so
  one ID is enough for all five kinds.
- **Rules of the guide that the CLI does not apply.** The CLI has no sign-in,
  team, purchases, extensions, telemetry, update notices, streams or child
  processes, so it has none of their options; the guide says never to show an
  option before it works. `--next` paging waits until the store pages, and
  `--fields` waits for a need. `-d, --debug`, `-t, --token` and `--cwd` have no
  use here: `-r` gives the repository. The effects digest of a severe action
  is not built: the target of `items delete` is its ID in argv.
