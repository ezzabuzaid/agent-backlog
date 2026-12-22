import { InvalidDeclaration } from './invalid-declaration.ts';
import type { Split } from './split.ts';

export function releaseFilter(
  { name, releases }: Split,
  draft: string,
): (release: string) => boolean {
  if (releases === 'all') return () => true;
  if (releases === 'newest') return (release) => release === draft;
  if (releases === 'closed') return (release) => release !== draft;
  const unknown = releases.filter((release) => release !== draft);
  if (unknown.length > 0)
    throw new InvalidDeclaration(
      `Split ${name} names ${unknown.join(', ')}, and the dataset has only the release ${draft}.`,
    );
  return (release) => releases.includes(release);
}
