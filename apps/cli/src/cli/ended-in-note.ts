import type { BacklogItem } from '@agent-backlog/backlog';

// The phrases and the guards are a copy of the rule of the duplicates dataset
// (docs/copied-code.md, C29). A possessive ("#682's rule") names a part of an
// item, so it is no note.
const PHRASE = String.raw`\b(?:dup(?:licate)? of|(?:the )?same as|(?:superseded|replaced|subsumed|covered) by|(?:merged|folded|subsumed) into|(?:subsumed|covered) in) #`;
const NAMED = String.raw`${PHRASE}(?<item>\d+)(?!\d|['’]s)`;

// Elsewhere in a sentence the words deny the note or speak of another item:
// "Not folded into #5400", "#1184 closed as a duplicate of #682".
const NOTES = [
  new RegExp(String.raw`^closed\b(?:(?!\bnot\b)[^.#])+?${NAMED}`, 'i'),
  new RegExp(
    String.raw`^(?:(?:closed|done|as a|\d{4}-\d{2}-\d{2}|\([^)]*\)|[:,])\s*)*${NAMED}`,
    'i',
  ),
];

// A full stop or a semicolon in a bracketed remark ends no sentence, but the
// guards need its words: "Closed by the sibling (#8), which was merged into #5".
// In a remark that is itself the note it does end one: "Closed (not urgent;
// duplicate of #682)".
const REMARK = new RegExp(
  String.raw`\((?![^()\n]*${PHRASE}\d)[^()\n]*\)`,
  'gi',
);

/** The other item that the description names as the one the item ended in. */
export function itemEndedIn({
  id,
  description,
}: BacklogItem): number | undefined {
  const sentences = description
    .replace(REMARK, (remark) => remark.replaceAll(/[.;]/g, ','))
    .split(/\n|(?<=[.;])\s/);
  for (const sentence of sentences) {
    for (const note of NOTES) {
      const named = note.exec(sentence.trim())?.groups?.['item'];
      if (named !== undefined && Number(named) !== id) return Number(named);
    }
  }
  return undefined;
}
