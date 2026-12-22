import { eachLine } from '../../lib/markdown.ts';
import { readStamp, stampLine } from '../../lib/stamp.ts';
import type { Finding, PlannedFile } from '../../lib/types.ts';
import type { Doc } from '../scan.ts';

/**
 * §0.7's header, at the start of a line. It is the one surviving evidence that a Part 0 session
 * rewrote a file: §0.8 told that session to delete the stamp and grep to prove none survived, so
 * the repos that most need this migration have no stamp to key on (stamp-provenance `DESIGN.md`
 * D3, H2). The header is agent-written prose and varies after these words — one adapted copy
 * this was scoped against closes the bold there, the other runs on into a sentence — so the
 * match stops where the protocol's wording stops.
 */
const HEADER = /^\*\*Adapted to this repo\b/;

const NAMED_VERSION = /\bstandard\b[^\n]*?(?:\bversion:?\s*v?|\bv)(\d+\.\d+\.\d+)\b/i;

const PREAMBLE_LIMIT = 120;

export const UNSTAMPED_ADAPTATION = 'unstamped-adaptation';

export const unstampedAdaptation = {
  id: UNSTAMPED_ADAPTATION,
  standardId: '§0.7',
  appliesTo: () => true,
  check(doc: Doc): Finding[] {
    if (readStamp(doc.text) !== null) return [];
    const header = eachLine(doc.text).find(({ text }) => HEADER.test(text));
    if (!header) return [];
    return [
      {
        rule: UNSTAMPED_ADAPTATION,
        standardId: '§0.7',
        file: doc.path,
        line: header.line,
        message: messageFor(adaptedStandardVersion(doc.text)),
        fixable: true,
      },
    ];
  },
};

function messageFor(named: string): string {
  const from =
    named === 'unknown'
      ? 'from a standard version its header does not name'
      : `from standard v${named}`;
  return `adapted by Part 0 ${from} and carries no stamp, so nothing can report when that standard moves — \`doctor --fix\` writes an adapted stamp, which \`setup\` never overwrites`;
}

export function adaptedStandardVersion(text: string): string {
  for (const { text: line } of preamble(text)) {
    const match = line.match(NAMED_VERSION);
    if (match?.[1]) return match[1];
  }
  return 'unknown';
}

function preamble(text: string): Array<{ text: string; line: number }> {
  const lines = eachLine(text);
  const body = lines.findIndex(({ text: line }) => /^# Part\b/.test(line));
  return lines.slice(0, body === -1 ? PREAMBLE_LIMIT : body);
}

const UNKNOWN_HASH = '00000000';

export function adaptationFix(
  path: string,
  text: string,
  at: { version: string; date: string },
): PlannedFile {
  const contents = stampLine({
    version: at.version,
    date: at.date,
    configHash: UNKNOWN_HASH,
    standardVersion: adaptedStandardVersion(text),
    adapted: true,
  });
  return { path, contents, label: 'adapted stamp', strategy: 'mark-adapted' };
}
