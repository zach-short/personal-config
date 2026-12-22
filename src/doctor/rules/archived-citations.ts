import { basename } from 'node:path';
import type { Finding } from '../../lib/types.ts';
import { type Doc, proseLines } from '../scan.ts';

export function archivedCitations(
  docs: Doc[],
  archived: { names: string[]; dirs: string[] },
): Finding[] {
  if (archived.names.length === 0) return [];
  const names = new Set(archived.names.map((n) => basename(n)));

  return docs
    .filter((doc) => !archived.dirs.some((dir) => doc.path.startsWith(`${dir}/`)))
    .flatMap((doc) =>
      proseLines(doc)
        .filter(({ text }) => [...names].some((name) => text.includes(name)))
        .map(({ text, line }) => ({
          rule: 'archived-citations',
          standardId: '§7',
          file: doc.path,
          line,
          message: `cites \`${[...names].find((n) => text.includes(n))}\`, which now lives in the archive`,
          fixable: false,
        })),
    );
}
