import { diffSummary } from '../../lib/diff.ts';
import { isOlder } from '../../lib/semver.ts';
import { readStamp, type StampParts } from '../../lib/stamp.ts';
import type { Finding } from '../../lib/types.ts';
import type { Doc } from '../scan.ts';

export type StampExpectation = {
  standardVersion: string;
  rendered: string | null;
  keptOnRerun?: boolean;
  configured: boolean;
};

export function stampDrift(doc: Doc, expected: StampExpectation): Finding[] {
  const stamp = readStamp(doc.text);
  if (!stamp) return [];
  if (stamp.adapted) return adaptedLag(doc, stamp, expected.standardVersion);
  if (!expected.configured) return [];
  return [
    ...renderDrift(doc, expected.rendered, expected.keptOnRerun === true),
    ...standardLag(doc, stamp, expected.standardVersion),
  ];
}

function renderDrift(doc: Doc, rendered: string | null, kept: boolean): Finding[] {
  if (rendered === null || rendered === doc.text) return [];
  const diff = diffSummary(doc.text, rendered);
  return [
    finding(
      doc,
      kept
        ? `this file differs from what \`setup\` wrote (${diff}), so a re-run leaves it alone — add \` · adapted\` to its stamp to keep it, or move it aside and re-run \`setup\` to take a fresh one`
        : `\`setup\` would now write this file differently (${diff}) — re-run it; or, if Part 0 rewrote this file, add \` · adapted\` to its stamp to keep it`,
    ),
  ];
}

function standardLag(doc: Doc, stamp: StampParts, current: string): Finding[] {
  if (!isOlder(stamp.standardVersion, current)) return [];
  return [finding(doc, `standard v${stamp.standardVersion} is behind v${current}`)];
}

function adaptedLag(doc: Doc, stamp: StampParts, current: string): Finding[] {
  if (stamp.standardVersion === 'unknown') {
    return [
      advisory(
        doc,
        'adapted from a standard version the stamp does not name — write it in as `standard v<x>` so a lag can be reported',
      ),
    ];
  }
  if (!isOlder(stamp.standardVersion, current)) return [];
  return [
    advisory(
      doc,
      `adapted from standard v${stamp.standardVersion}; v${current} is installed — \`personal-config upgrade\` prints what changed, and \`setup\` will not touch an adapted file`,
    ),
  ];
}

function finding(doc: Doc, message: string): Finding {
  return {
    rule: 'stamp-drift',
    standardId: null,
    file: doc.path,
    line: 1,
    message,
    fixable: false,
  };
}

function advisory(doc: Doc, message: string): Finding {
  return { ...finding(doc, message), advisory: true };
}
