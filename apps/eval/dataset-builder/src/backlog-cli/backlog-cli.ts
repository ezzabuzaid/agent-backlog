import { parseArgs } from 'node:util';

/** `search` matches keywords, `similar` matches meaning. */
type Flag = 'search' | 'similar';

export interface Search {
  readonly query: string;
  readonly flag: Flag;
}

/** An option that takes a query, as `parseArgs` reads it, and how it searches. */
interface QueryOption {
  readonly type: 'string';
  readonly short?: string;
  readonly flag: Flag;
}

// The boolean options that the CLI takes before its command. -v and --help end
// the run instead.
const globalOptions = new Set(['--json', '--non-interactive', '--no-color']);

/** One version of the agent-backlog CLI, of which only the list of items searches. */
export abstract class BacklogCli {
  protected abstract readonly queryOptions: Readonly<
    Record<string, QueryOption>
  >;

  /** Whether a run whose first words are these lists the items. */
  protected abstract listsItems(first?: string, second?: string): boolean;

  /** The search of a run with these arguments; none when the run does not search. */
  search(args: readonly string[]): Search | undefined {
    const words = args.slice(args.findIndex((arg) => !globalOptions.has(arg)));
    if (!this.listsItems(...words)) return undefined;
    const { values } = parseArgs({
      args: words,
      options: this.queryOptions,
      strict: false,
    });
    for (const [name, { flag }] of Object.entries(this.queryOptions)) {
      const query = values[name];
      // The CLI runs a blank query as a plain list.
      if (typeof query === 'string' && query.trim()) return { query, flag };
    }
    return undefined;
  }
}

/** The CLI until 2026-12-17: `list --search`. */
export class VerbCli extends BacklogCli {
  protected readonly queryOptions = {
    search: { type: 'string', flag: 'search' },
    similar: { type: 'string', flag: 'similar' },
  } as const;

  protected listsItems(verb?: string): boolean {
    return verb === 'list';
  }
}

/** The CLI since then: `items list -q`, where `items` with no verb lists too. */
export class NounVerbCli extends BacklogCli {
  protected readonly queryOptions = {
    query: { type: 'string', short: 'q', flag: 'search' },
    similar: { type: 'string', flag: 'similar' },
  } as const;

  protected listsItems(noun?: string, verb = 'list'): boolean {
    return noun === 'items' && (verb === 'list' || verb.startsWith('-'));
  }
}
