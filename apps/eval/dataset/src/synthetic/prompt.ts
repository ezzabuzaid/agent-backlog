export type Job = 'similar' | 'duplicate';

export type Document = {
  readonly id: string;
  readonly title: string;
  readonly text: string;
};

export type Example = { readonly query: string; readonly item: Document };

// Cut so the prompt of the costliest candidate stays small.
const EXAMPLE_CHARACTERS = 600;
const TARGET_CHARACTERS = 2_000;

export const JOBS = {
  similar: {
    task: 'An agent works in a repository whose backlog is searched with `agent-backlog list --similar "<text>"`, which ranks the items by meaning. Given a backlog item, write the text the agent passes to --similar when it looks for this item.',
    label: 'Search',
  },
  duplicate: {
    task: 'An agent is about to file a backlog item for a piece of work. It does not know that the backlog already holds an item for the same work. Given that existing item, write the title the agent gives the new item it files for this same work.',
    label: 'Title',
  },
} as const satisfies Record<Job, { task: string; label: string }>;

export function prompt(
  job: Job,
  examples: readonly Example[],
  target: Document,
): { readonly system: string; readonly prompt: string } {
  const { task, label } = JOBS[job];
  const shown = (item: Document, characters: number) =>
    `Item: ${item.title}\n${item.text.slice(0, characters)}`;
  return {
    system: [
      task,
      'The examples are real ones. Write in their style and length.',
      'Do not copy any span of 3 or more consecutive words from the item.',
      `Answer with the ${label.toLowerCase()} alone, on one line, with no quotes and no label.`,
    ].join('\n'),
    prompt: [
      ...examples.map(
        ({ item, query }) =>
          `${shown(item, EXAMPLE_CHARACTERS)}\n${label}: ${query}`,
      ),
      `${shown(target, TARGET_CHARACTERS)}\n${label}:`,
    ].join('\n\n'),
  };
}
