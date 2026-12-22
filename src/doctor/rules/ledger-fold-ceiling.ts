import type { Finding } from '../../lib/types.ts';
import type { Doc } from '../scan.ts';
import { ceilingFrom } from './always-on-weight.ts';
import { unfolded } from './unfolded.ts';

export const LEDGER_CHAR_CEILING = 60_000;

export function ledgerFoldCeiling(override: unknown) {
  const ceiling = ceilingFrom(override, LEDGER_CHAR_CEILING);
  return {
    id: 'ledger-fold-ceiling',
    standardId: '§2.1',
    appliesTo: unfolded.appliesTo,
    check(doc: Doc): Finding[] {
      return doc.text.length <= ceiling ? [] : [finding(doc, ceiling)];
    },
  };
}

function finding(doc: Doc, ceiling: number): Finding {
  return {
    rule: 'ledger-fold-ceiling',
    standardId: '§2.1',
    file: doc.path,
    line: 1,
    message: `${doc.text.length} characters, over the ${ceiling} ceiling — run \`personal-config fold ${doc.kind}\`, then archive or shorten what a fold keeps`,
    fixable: false,
  };
}
