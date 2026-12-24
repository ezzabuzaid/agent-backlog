import { atom, read, update } from 'claude-code';
import type { EngineInterface, Register } from 'claude-code';

import type {
  Condition,
  Inspected,
  Listed,
  Shown,
  Ticket,
  View,
} from '../types/index.d.ts';

const PANE = 'backlog-ticket';
// A reserved TLD (RFC 2606): a ctrl or cmd click, which bypasses the mod, opens nothing real.
const LINK = 'https://agent-backlog.invalid/';
// `#7194`, not part of a word, a path, a URL fragment, an HTML entity or a link's own text.
const ID = /(?<![\w/#&[])#(\d{3,6})\b/g;

/** The person's setting of where a clicked ticket opens, kept in the plugin's store. */
class ViewSetting {
  readonly key = 'view';
  readonly choices: readonly View[] = ['pane', 'full', 'inline', 'band'];

  accepts(value: unknown): value is View {
    return this.choices.some((view) => view === value);
  }

  /** The view that a stored value stands for: the band until the person chooses one. */
  resolve(stored: unknown): View {
    return this.accepts(stored) ? stored : 'band';
  }
}

const viewSetting = new ViewSetting();

const shown = atom({ plugin: 'backlog-tickets', key: 'shown' } as const, null, {
  shape: 'shown-3',
});

/** Text split into prose (even) and code (odd): a link cannot be drawn inside code. */
function prose(text: string): string[] {
  return text.split(/(```[\s\S]*?```|`[^`\n]*`)/);
}

/** The distinct #numbers of the text's prose, first seen first. */
function idsIn(text: string): string[] {
  const ids = new Set<string>();
  prose(text).forEach((part, index) => {
    if (index % 2 === 0)
      for (const [match] of part.matchAll(ID)) ids.add(match.slice(1));
  });
  return [...ids];
}

/** The text with each #number of its prose that is a ticket made a link. */
function linkify(text: string, tickets: readonly string[]): string {
  return prose(text)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part.replace(ID, (match, id: string) =>
            tickets.includes(id) ? `[#${id}](${LINK}${id})` : match,
          ),
    )
    .join('');
}

/**
 * Which of a reply's ids are tickets, keyed by the ids joined with commas; `asking` until
 * agent-backlog answers. A draw may not write state, so the answer is kept here, and a
 * reload only asks again.
 */
const known = new Map<string, readonly string[] | 'asking'>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isListed(value: unknown): value is Listed {
  return (
    isRecord(value) &&
    Array.isArray(value['items']) &&
    value['items'].every(
      (item) => isRecord(item) && typeof item['id'] === 'number',
    )
  );
}

function isCondition(value: unknown): value is Condition {
  if (
    !isRecord(value) ||
    !['met', 'not-met', 'unknown'].some((state) => state === value['state'])
  )
    return false;
  switch (value['kind']) {
    case 'blocked-by':
      return typeof value['blockingItemId'] === 'number';
    case 'published':
      return (
        typeof value['packageName'] === 'string' &&
        typeof value['range'] === 'string'
      );
    case 'clean':
      return (
        typeof value['repositoryName'] === 'string' &&
        typeof value['glob'] === 'string'
      );
    case 'until':
      return typeof value['text'] === 'string';
    case 'decision':
      return typeof value['question'] === 'string';
    default:
      return false;
  }
}

const TICKET_TEXTS = [
  'title',
  'description',
  'kind',
  'workType',
  'status',
  'readiness',
  'repositoryName',
] as const satisfies readonly (keyof Ticket)[];

function isInspected(value: unknown): value is Inspected {
  if (!isRecord(value)) return false;
  const ticket = value['item'];
  return (
    isRecord(ticket) &&
    typeof ticket['id'] === 'number' &&
    TICKET_TEXTS.every((field) => typeof ticket[field] === 'string') &&
    Array.isArray(ticket['conditions']) &&
    ticket['conditions'].every(isCondition)
  );
}

/** The JSON that agent-backlog printed, checked against the shape the views read. */
function printed<T>(
  stdout: string,
  command: string,
  is: (value: unknown) => value is T,
): T {
  const value: unknown = JSON.parse(stdout);
  if (is(value)) return value;
  throw new TypeError(
    `agent-backlog ${command} --json printed another shape: ${stdout.slice(0, 200)}`,
  );
}

/**
 * Asks agent-backlog which of the ids are tickets, keeps the answer and draws again. When
 * agent-backlog cannot start or runs past the timeout, `$.process.run` rejects with the
 * engine's `HooksError`, and the reply keeps no links.
 */
async function ask($: EngineInterface, key: string): Promise<void> {
  known.set(key, 'asking');
  try {
    const run = await $.process.run(
      ['agent-backlog', 'items', 'list', '--item', key, '--json'],
      { timeoutMs: 15_000 },
    );
    known.set(
      key,
      run.exitCode === 0
        ? printed(run.stdout, 'items list', isListed).items.map((ticket) =>
            String(ticket.id),
          )
        : [],
    );
  } catch (error) {
    if (!(error instanceof Error && error.name === 'HooksError')) throw error;
    $.ui.log(`backlog-tickets: ${error.message}`, { to: 'debug' });
    known.set(key, []);
  }
  $.ui.invalidate('ui.render');
}

/**
 * Asks for a view in the engine's dialog: none when the person dismisses it or types another
 * text. `$.ui.ask` rejects with the engine's `HooksError` when it gets no answer.
 */
async function choose(
  $: EngineInterface,
  current: View,
): Promise<View | undefined> {
  try {
    const answer = await $.ui.ask('Where should a clicked ticket open?', {
      options: viewSetting.choices,
      header: `now: ${current}`,
    });
    return viewSetting.accepts(answer) ? answer : undefined;
  } catch (error) {
    if (error instanceof Error && error.name === 'HooksError') return undefined;
    throw error;
  }
}

async function load(
  $: EngineInterface,
  id: string,
  view: View,
  reply: string,
): Promise<void> {
  await update($, shown, (): Shown => ({ id, view, reply, state: 'loading' }));
  if (view === 'pane') await $.ui.open({ id: PANE, title: `#${id}` });
  if (view === 'full')
    await $.ui.open({
      id: PANE,
      title: `#${id}`,
      placement: 'full',
      closeOnEscape: true,
    });
  const run = await $.process.run(
    ['agent-backlog', 'items', 'inspect', id, '--json'],
    { timeoutMs: 15_000 },
  );
  const next: Shown =
    run.exitCode === 0
      ? {
          id,
          view,
          reply,
          state: 'loaded',
          ticket: printed(run.stdout, 'items inspect', isInspected).item,
        }
      : {
          id,
          view,
          reply,
          state: 'failed',
          exitCode: run.exitCode,
          stderr: run.stderr.trim(),
        };
  await update($, shown, () => next);
}

/** A click: show the ticket in the chosen view; on the inline card it is showing, fold it. */
async function press(
  $: EngineInterface,
  id: string,
  reply: string,
): Promise<void> {
  const view = viewSetting.resolve(await $.store.get(viewSetting.key));
  const current = await read($, shown);
  if (
    view === 'inline' &&
    current?.view === 'inline' &&
    current.id === id &&
    current.reply === reply
  ) {
    await update($, shown, () => null);
    return;
  }
  await load($, id, view, reply);
}

function conditionWhat(condition: Condition): string {
  switch (condition.kind) {
    case 'blocked-by':
      return `after #${condition.blockingItemId}`;
    case 'published':
      return `published ${condition.packageName}@${condition.range}`;
    case 'clean':
      return `clean ${condition.repositoryName}:${condition.glob}`;
    case 'until':
      return `until ${condition.text}`;
    case 'decision':
      return `decision: ${condition.question}`;
  }
}

function conditionLine(condition: Condition): string {
  return `${condition.state === 'met' ? 'met' : 'waits'}: ${conditionWhat(condition)}`;
}

type Elements = ReturnType<EngineInterface['ui']['resolve']>;

/** The ticket's rows, the same in the pane and the inline card. */
function lines({ Text }: Elements, current: Shown) {
  if (current.state === 'loading')
    return [<Text dimColor>Loading #{current.id}…</Text>];
  if (current.state === 'failed') {
    return [
      <Text color="red">
        #{current.id}: {failure(current)}
      </Text>,
    ];
  }
  const ticket = current.ticket;
  return [
    <Text weight="semibold" wrap="wrap">
      #{ticket.id} {ticket.title}
    </Text>,
    <Text dimColor>{summary(ticket)}</Text>,
    ...ticket.conditions.map((condition) => (
      <Text dimColor={condition.state === 'met'}>
        {conditionLine(condition)}
      </Text>
    )),
    ...(ticket.description
      ? [<Text wrap="wrap">{ticket.description}</Text>]
      : []),
  ];
}

function summary(ticket: Ticket): string {
  return `${ticket.status} · ${ticket.readiness} · ${ticket.kind} · ${ticket.workType} · ${ticket.repositoryName}`;
}

/** What agent-backlog said when the inspect failed: its stderr, or its exit code when it wrote none. */
function failure(current: Extract<Shown, { state: 'failed' }>): string {
  return current.stderr === ''
    ? `agent-backlog exited ${current.exitCode}`
    : current.stderr;
}

/** The one line of the band above the prompt. */
function bandLine(current: Shown): string {
  if (current.state === 'loading') return `#${current.id} loading…`;
  if (current.state === 'failed') return `#${current.id}: ${failure(current)}`;
  const { ticket } = current;
  // Status first: the terminal cuts the line's end (wrap="truncate"), so only the title shortens.
  return `#${ticket.id} · ${ticket.status} · ${ticket.readiness} · ${ticket.title}`;
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    const started = await next(e);
    await $.command.register({
      name: 'ticket-view',
      description: 'Where a clicked ticket id opens',
      argumentHint: viewSetting.choices.join('|'),
    });
    return started;
  });

  // Bare, or with a value it does not know, the command asks with the four views as choices.
  // `$.ui.ask` rejects when the person dismisses the dialog: the view then stays as it is.
  on('command.run', { command: 'ticket-view' }, async ($, e) => {
    const current = viewSetting.resolve(await $.store.get(viewSetting.key));
    const typed = (e.args ?? '').trim();
    const chosen = viewSetting.accepts(typed)
      ? typed
      : await choose($, current);
    if (chosen === undefined) return { text: `Tickets open in: ${current}.` };
    await $.store.set(viewSetting.key, chosen);
    return { text: `Clicked tickets now open in: ${chosen}.` };
  });

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    const ids = idsIn(e.props.text);
    if (ids.length === 0) return next(e);
    const key = ids.join(',');
    const tickets = known.get(key);
    if (tickets === undefined) void ask($, key);
    if (tickets === undefined || tickets === 'asking' || tickets.length === 0)
      return next(e);
    const elements = $.ui.resolve(e);
    const { Box, Markdown } = elements;
    const reply = e.requestId;
    const current = await read($, shown);
    const card =
      current?.view === 'inline' && current.reply === reply ? current : null;
    return (
      <Box flexDirection="column">
        <Markdown
          key="tickets"
          text={linkify(e.props.text, tickets)}
          pressableLinks={tickets.map((id) => `${LINK}${id}`)}
          onLinkPress={(link) => press($, link.href.slice(LINK.length), reply)}
        />
        {card ? (
          <Box flexDirection="column" borderStyle="round" paddingX={1}>
            {lines(elements, card)}
          </Box>
        ) : (
          []
        )}
      </Box>
    );
  });

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const elements = $.ui.resolve(e);
    const { Box, Text } = elements;
    const current = await read($, shown);
    if (
      current === null ||
      current.view === 'inline' ||
      current.view === 'band'
    ) {
      return <Text dimColor>Click a ticket id in a reply.</Text>;
    }
    return (
      <Box flexDirection="column" gap={1}>
        {lines(elements, current)}
      </Box>
    );
  });

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const current = await read($, shown);
    if (e.props.hasSurvey || current?.view !== 'band') return next(e);
    const { Box, Button, Text } = $.ui.resolve(e);
    const line = bandLine(current);
    return (
      <Box>
        <Text wrap="truncate">{line} </Text>
        <Button
          key="dismiss-ticket"
          label="Dismiss"
          onPress={() => update($, shown, () => null)}
        />
      </Box>
    );
  });
};
