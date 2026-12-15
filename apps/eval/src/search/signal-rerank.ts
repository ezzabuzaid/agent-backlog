import type {
  Passage,
  RetrievalResult,
  RetrieveOptions,
  Retriever,
  ScoredPassage,
} from '@zukhruf/retrieval';

import type { ItemHistory } from './item-history.ts';
import type { LookupQuery } from './lookup-query.ts';

/** A signal of an item for a lookup, as of the lookup's time T in epoch milliseconds. */
export type Signal = (item: string, query: LookupQuery, at: number) => number;

/** 1 when the lookup's session wrote the item before T. */
export const touched =
  (history: ItemHistory): Signal =>
  (item, { session }, at) =>
    history.touchedBy(item, session, at) ? 1 : 0;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Elasticsearch's `gauss` decay of the item's age at T: 1 at age 0 and 0.5 at
 * `scaleDays`; 0 for an item created at or after T.
 */
export const recency =
  (history: ItemHistory, scaleDays: number): Signal =>
  (item, _query, at) => {
    const age = history.ageAt(item, at);
    if (age === null) return 0;
    return Math.exp(-((age / (scaleDays * DAY_MS)) ** 2) * Math.LN2);
  };

/**
 * How the signal meets the text score: `boost` adds `weight` times the signal
 * to the text score over the query's top text score, as Elasticsearch's
 * `rank_feature` adds to a query's score; `tiebreak` orders by the signal only
 * the items whose text scores are equal, as Algolia's custom ranking does.
 */
export type Blend =
  | { readonly kind: 'boost'; readonly weight: number }
  | { readonly kind: 'tiebreak' };

const WINDOW = 100;

/**
 * Re-ranks the top 100 of a text retriever by the text score and one signal
 * of each item, the passage's source, taken as of the lookup's time. The
 * retriever gets the lookup's text. Items of equal score keep the
 * retriever's order.
 */
export class SignalRerank<
  P extends Passage,
  I extends ScoredPassage<P>,
> implements Retriever<LookupQuery, P, I> {
  readonly #retriever: Retriever<string, P, I>;
  readonly #signal: Signal;
  readonly #blend: Blend;

  constructor(options: {
    readonly retriever: Retriever<string, P, I>;
    readonly signal: Signal;
    readonly blend: Blend;
  }) {
    this.#retriever = options.retriever;
    this.#signal = options.signal;
    this.#blend = options.blend;
  }

  readonly retrieve = async (
    query: LookupQuery,
    options: RetrieveOptions<P> = {},
  ): Promise<RetrievalResult<P, I>> => {
    const topK = options.topK ?? WINDOW;
    if (topK > WINDOW)
      throw new RangeError(
        `A topK of ${topK} is above the rank window of ${WINDOW}.`,
      );
    const result = await this.#retriever.retrieve(query.query, {
      ...options,
      topK: WINDOW,
    });
    if (result.passages.length === 0) return result;
    const at = Date.parse(query.at);
    const top = Math.max(...result.passages.map(({ score }) => score));
    if (!(top > 0))
      throw new RangeError(
        `The top text score of "${query.query}" is ${top}, so no score can be normalized by it.`,
      );
    const scored = result.passages.map((item) => ({
      item,
      text: item.score / top,
      signal: this.#signal(item.passage.source, query, at),
    }));
    const blend = this.#blend;
    const ranked =
      blend.kind === 'boost'
        ? scored
            .map((each) => ({
              ...each,
              score: each.text + blend.weight * each.signal,
            }))
            .toSorted((a, b) => b.score - a.score)
            .map(({ item, score }) => ({ ...item, score }))
        : scored
            .toSorted(
              (a, b) => b.item.score - a.item.score || b.signal - a.signal,
            )
            .map(({ item }) => item);
    return { ...result, passages: ranked.slice(0, topK) };
  };
}
