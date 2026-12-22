import type { Finding } from '../../lib/types.ts';
import { type Doc, proseLines, stripMentions } from '../scan.ts';

const ABSENCE = /\b(there is no|nothing does)\b/i;

const EVIDENCE =
  /`[^`]*\b(grep|rg|ripgrep|ag|ast-grep|find|git|ls|select|query|psql|sqlite3)\b[^`]*`/i;

export const absenceEvidence = {
  id: 'absence-evidence',
  standardId: 'R4',
  appliesTo: (doc: Doc) => doc.kind !== 'other',
  check(doc: Doc): Finding[] {
    return proseLines(doc)
      .filter(({ text }) => !isQuotation(text))
      .filter(({ text }) => ABSENCE.test(stripMentions(text)))
      .filter(
        ({ text, line }) => !EVIDENCE.test(text) && !EVIDENCE.test(nextNonEmpty(doc, line)),
      )
      .map(({ text, line }) => ({
        rule: 'absence-evidence',
        standardId: 'R4',
        file: doc.path,
        line,
        message: `"${stripMentions(text).match(ABSENCE)?.[0]}" with no search beside it — R4 asks for the grep or query that produced the absence`,
        fixable: false,
      }));
  },
};

function isQuotation(text: string): boolean {
  return text.trimStart().startsWith('>');
}

function nextNonEmpty(doc: Doc, line: number): string {
  return doc.lines.slice(line).find((text) => text.trim() !== '') ?? '';
}
