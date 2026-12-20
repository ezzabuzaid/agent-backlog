import {
  type Adapter,
  type Listing,
  SessionReadError,
  type Store,
  type Trajectory,
} from '@deepagents/trajectory';
import trajectoryPackage from '@deepagents/trajectory/package.json' with { type: 'json' };
import {
  Catalog,
  type ChangeSignal,
  type CopyConfiguration,
  type ExtractionCoverage,
  type PartitionStates,
  Source,
  type SourceMessage,
  type Stream,
  diffGroupedSnapshot,
  resumeGroupedSnapshot,
} from '@eltjs/elt';
import { Period } from '@zukhruf/async';

import { isGone } from './gone.ts';
import { sessionRecords, sessionsStream } from './streams/sessions-stream.ts';
import { stepRecords, stepsStream } from './streams/steps-stream.ts';
import {
  toolCallRecords,
  toolCallsStream,
} from './streams/tool-calls-stream.ts';

const readers = new Map<
  string,
  (
    store: Store<unknown>,
    listing: Listing<unknown>,
    trajectory: Trajectory,
  ) => Record<string, unknown>[] | Promise<Record<string, unknown>[]>
>([
  [sessionsStream.name, sessionRecords],
  [stepsStream.name, stepRecords],
  [toolCallsStream.name, toolCallRecords],
]);
const catalog = new Catalog([sessionsStream, stepsStream, toolCallsStream]);

// Raise it whenever a stream's rows change for one unchanged transcript, so
// each saved group is read again.
const readerVersion = 1;

// trajectory decodes the transcripts, so a new release of it can change the
// rows of an unchanged transcript too.
const decoderVersion = trajectoryPackage.version;

// A watch passes on this period; a pass lists every session and reads only
// those whose transcript changed. trajectory's Store gives no change signal of
// its own.
const pollIntervalMs = 60_000;

// One listing of the store for a read, so every stream covers the same
// sessions.
class StoreRead<Session> implements AsyncDisposable {
  readonly listings: readonly Listing<Session>[];

  constructor(listings: readonly Listing<Session>[]) {
    this.listings = listings;
  }

  async [Symbol.asyncDispose]() {}
}

// Copies the sessions of one coding agent's trajectory store: one row per
// session, one per step and one per tool call of it and of its subagents. The
// streams declare no deletions: a transcript the store no longer lists keeps
// its rows, whether the agent cleaned it up, moved it or failed to list it.
export class CodingAgentSessionsSource<Session> extends Source<
  StoreRead<Session>
> {
  readonly identity: string;
  protected readonly catalog = catalog;
  readonly sessions = catalog.get(sessionsStream.name);
  readonly steps = catalog.get(stepsStream.name);
  readonly toolCalls = catalog.get(toolCallsStream.name);
  readonly store: Store<Session>;

  constructor({ store }: { store: Store<Session> }) {
    super();
    this.identity = `coding-agent-sessions:${store.adapter.agent}`;
    this.store = store;
    Object.freeze(this);
  }

  protected override async open(
    _streams: readonly Stream[],
    _signal: AbortSignal | undefined,
    _states: unknown,
  ): Promise<StoreRead<Session>> {
    return new StoreRead(
      await Array.fromAsync(this.store.sessions({ since: new Date(0) })),
    );
  }

  override coverage(): ExtractionCoverage {
    return {
      description: `Every session the ${this.store.adapter.agent} store has listed, with its subagents. A session the store no longer lists keeps its rows.`,
      selection: {},
    };
  }

  // The agent writes its store while it runs, so the store is current now.
  override currentAsOf(): Promise<Date | null> {
    return Promise.resolve(null);
  }

  override changeSignals(streams: readonly Stream[]): Iterable<ChangeSignal> {
    return [
      {
        gauge: new Period(pollIntervalMs),
        streams,
        interval: pollIntervalMs,
        // A read of the clock: a check that takes the whole interval is stuck.
        timeout: pollIntervalMs,
      },
    ];
  }

  // One group per session: a session whose transcript's change time did not
  // change keeps its rows unread.
  protected override async *extract(
    configuration: CopyConfiguration,
    _state: unknown,
    _partition: null,
    read: StoreRead<Session>,
    signal: AbortSignal | undefined,
    states: PartitionStates,
  ): AsyncGenerator<SourceMessage> {
    const records = readers.get(configuration.stream.name);
    if (records === undefined)
      throw new TypeError(
        `Coding agent sessions have no ${configuration.stream.name} stream`,
      );
    const { store } = this;
    await using snapshot = await resumeGroupedSnapshot(configuration, states);
    yield* diffGroupedSnapshot(
      configuration,
      read.listings.map((listing) => ({
        key: listing.id,
        fingerprint: `${readerVersion}:${decoderVersion}:${listing.changed.getTime()}`,
        async *records() {
          const trajectory = await readTrajectory(store.adapter, listing);
          if (trajectory !== undefined)
            yield* await records(store, listing, trajectory);
        },
      })),
      snapshot,
      states,
      { signal },
    );
  }
}

// A transcript that holds no step yet, or that the agent removed since the
// listing, has no rows now; any other failed read fails the stream.
async function readTrajectory<Session>(
  adapter: Adapter<Session>,
  listing: Listing<Session>,
): Promise<Trajectory | undefined> {
  try {
    return (await adapter.read(listing.session)).trajectory;
  } catch (error) {
    if (!(error instanceof SessionReadError)) throw error;
    // trajectory's read throws with no cause only for a transcript that holds
    // no step (ADR 0009: its kinds differ only in cause).
    if (error.cause === undefined) return undefined;
    if (isGone(error.cause)) return undefined;
    throw error;
  }
}
