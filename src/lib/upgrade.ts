import { type ChangelogEntry, entriesBetween } from './changelog.ts';
import { compareVersions } from './semver.ts';

export type Verdict =
  | { kind: 'current'; version: string }
  | { kind: 'behind'; from: string; to: string; entries: ChangelogEntry[] }
  | { kind: 'ahead'; from: string; to: string }
  | { kind: 'unnamed' }
  | { kind: 'unreadable'; from: string };

export function assess(stamped: string, installed: string, entries: ChangelogEntry[]): Verdict {
  if (stamped === 'unknown') return { kind: 'unnamed' };
  const order = compareVersions(stamped, installed);
  if (order === null) return { kind: 'unreadable', from: stamped };
  if (order === 0) return { kind: 'current', version: installed };
  if (order > 0) return { kind: 'ahead', from: stamped, to: installed };
  return {
    kind: 'behind',
    from: stamped,
    to: installed,
    entries: entriesBetween(entries, stamped, installed),
  };
}

export function isFailure(verdict: Verdict): boolean {
  return verdict.kind === 'ahead' || verdict.kind === 'unreadable';
}

export function verdictLine(path: string, verdict: Verdict): string {
  switch (verdict.kind) {
    case 'current':
      return `${path} — adapted from standard v${verdict.version}, which is the installed one. Nothing to do.`;
    case 'behind':
      return `${path} — adapted from standard v${verdict.from}; v${verdict.to} is installed. ${entryCount(verdict.entries.length)}`;
    case 'ahead':
      return `${path} — adapted from standard v${verdict.from}, newer than the v${verdict.to} this copy of personal-config ships. Update the package (\`npm install -g personal-config@latest\`, or clear the \`npx\` cache) and run this again; reading the changelog backwards would tell you to undo a change.`;
    case 'unnamed':
      return `${path} — adapted, but its stamp names no standard version. Write the one it was adapted from into the stamp as \`standard v<x>\` and run this again.`;
    case 'unreadable':
      return `${path} — adapted from standard v${verdict.from}, which is not a version this can compare. Correct the stamp to \`standard v<major>.<minor>.<patch>\`.`;
  }
}

function entryCount(count: number): string {
  if (count === 0) {
    return "The standard's changelog has no entry between the two — it is missing one, so nothing below says what changed.";
  }
  return count === 1 ? 'One changelog entry between:' : `${count} changelog entries between:`;
}

export function entriesText(entries: ChangelogEntry[], level = '##'): string {
  return entries
    .map((entry) => `${level} ${entry.version} — ${entry.date}\n\n${entry.body}`)
    .join('\n\n');
}
