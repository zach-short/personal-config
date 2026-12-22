import { proseLines } from './markdown.ts';
import { versionsBetween } from './semver.ts';

export type ChangelogEntry = {
  version: string;
  date: string;
  body: string;
};

const ENTRY = /^## (\S+) — (\d{4}-\d{2}-\d{2})\s*$/;

export function parseChangelog(text: string): ChangelogEntry[] {
  const lines = text.split('\n');
  const headings = proseLines(text).filter(({ text: line }) => /^## /.test(line));

  return headings.flatMap((heading, index) => {
    const match = heading.text.match(ENTRY);
    if (!match?.[1] || !match[2]) return [];
    const end = headings[index + 1]?.line ?? lines.length + 1;
    const body = lines.slice(heading.line, end - 1).join('\n');
    return [{ version: match[1], date: match[2], body: trimBlankLines(body) }];
  });
}

export function entriesBetween(
  entries: ChangelogEntry[],
  from: string,
  to: string,
): ChangelogEntry[] {
  const wanted = versionsBetween(
    entries.map((entry) => entry.version),
    from,
    to,
  );
  return wanted.flatMap((version) => entries.filter((entry) => entry.version === version));
}

function trimBlankLines(text: string): string {
  return text.replace(/^\s*\n/, '').replace(/\s+$/, '');
}
