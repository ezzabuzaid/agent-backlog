import { RoutedJudge } from '@capricious/assessor';
import { MemoryCorpus, Topics } from '@capricious/collections';

import sameWorkHaiku from '../judges/same-work-haiku.ts';
import sameWorkOpus from '../judges/same-work-opus.ts';
import sameWorkSonnet from '../judges/same-work-sonnet.ts';
import umbrelaHaiku from '../judges/umbrela-haiku.ts';

/** What each judge answers on one made-up pair, sent as `capricious judge` sends it. */
export async function askJudges() {
  const judges = { umbrelaHaiku, sameWorkHaiku, sameWorkSonnet, sameWorkOpus };
  const answers: Record<string, unknown> = {};
  for (const [name, judge] of Object.entries(judges)) {
    const routed = new RoutedJudge<number>(judge);
    const prompts = await routed.prompts(
      new Topics({
        queries: new Map([['query', 'Another ticket']]),
        corpus: new MemoryCorpus(
          new Map([['document', { title: 'A ticket', text: 'Its text' }]]),
        ),
        ignoreIdenticalIds: false,
      }),
      [{ query: 'query', document: 'document' }],
    );
    const options = routed.options(prompts, undefined);
    for await (const result of judge.sending.send(options))
      answers[name] =
        result.status === 'succeeded' ? result.output : result.error;
  }
  return answers;
}
