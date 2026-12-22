import type { Finding } from '../../lib/types.ts';
import { type Doc, eachLine, stripMentions } from '../scan.ts';

const PATTERN =
  /\b(today|yesterday|tomorrow|recently|currently|last (?:week|month|year)|this (?:week|month|year)|(?:days|weeks|months) ago)\b/i;

export const relativeDates = {
  id: 'relative-dates',
  standardId: 'R1',
  appliesTo: (doc: Doc) => doc.kind !== 'other',
  check(doc: Doc): Finding[] {
    return eachLine(doc)
      .filter(({ text }) => PATTERN.test(stripMentions(text)))
      .map(({ text, line }) => ({
        rule: 'relative-dates',
        standardId: 'R1',
        file: doc.path,
        line,
        message: `relative date "${stripMentions(text).match(PATTERN)?.[0]}" — use an absolute date (YYYY-MM-DD)`,
        fixable: false,
      }));
  },
};
