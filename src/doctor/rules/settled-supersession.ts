import { join } from 'node:path';
import { diffAgainstHead } from '../../lib/git.ts';
import type { Finding } from '../../lib/types.ts';
import { type Doc, proseLines } from '../scan.ts';

const SETTLED = /^(#{2,6})\s+Settled\b/i;

const HEADING = /^#{1,6}\s/;

const SUPERSESSION = /supersed/i;

export async function settledSupersession(root: string, docs: Doc[]): Promise<Finding[]> {
  const diff = await diffAgainstHead(root);
  if (!diff) return [];

  return parseDiff(diff)
    .filter((file) => !file.supersedes)
    .flatMap((file) => {
      const doc = docs.find((candidate) => candidate.path === join(root, file.path));
      return doc && !doc.isTemplate && doc.kind !== 'other' ? findingsIn(doc, file.hunks) : [];
    });
}

function findingsIn(doc: Doc, hunks: Hunk[]): Finding[] {
  const ranges = settledRanges(doc);
  if (ranges.length === 0) return [];

  return hunks
    .filter((hunk) => hunk.removes)
    .map((hunk) => Math.max(hunk.newStart, 1))
    .filter((line) => ranges.some(([start, end]) => line >= start && line <= end))
    .map((line) => ({
      rule: 'settled-supersession',
      standardId: 'R8',
      file: doc.path,
      line,
      message:
        'a Settled entry changed with no supersession in this file — R8 asks for a dated supersession naming what it replaces',
      fixable: false,
    }));
}

function settledRanges(doc: Doc): Array<[number, number]> {
  const headings = proseLines(doc).filter(({ text }) => HEADING.test(text));

  return headings.flatMap(({ text, line }, index) => {
    const level = text.match(SETTLED)?.[1]?.length;
    if (level === undefined) return [];
    const next = headings.slice(index + 1).find((after) => headingLevel(after.text) <= level);
    return [[line, next ? next.line - 1 : doc.lines.length] as [number, number]];
  });
}

function headingLevel(text: string): number {
  return text.match(/^#{1,6}/)?.[0].length ?? 0;
}

type Hunk = { newStart: number; removes: boolean };
type FileDiff = { path: string; hunks: Hunk[]; supersedes: boolean };

function parseDiff(text: string): FileDiff[] {
  const reader: Reader = { files: [], file: null, inHunk: false };
  for (const line of text.split('\n')) read(reader, line);
  return reader.files;
}

type Reader = { files: FileDiff[]; file: FileDiff | null; inHunk: boolean };

function read(reader: Reader, line: string): void {
  if (line.startsWith('diff --git ')) {
    reader.file = null;
    reader.inHunk = false;
  } else if (!reader.inHunk && line.startsWith('+++ ')) {
    reader.file = openFile(line);
    if (reader.file) reader.files.push(reader.file);
  } else if (reader.file && line.startsWith('@@')) {
    reader.inHunk = true;
    openHunk(reader.file, line);
  } else if (reader.file && reader.inHunk) {
    record(reader.file, line);
  }
}

function openFile(header: string): FileDiff | null {
  const path = header.slice(4).trim();
  return path === '/dev/null'
    ? null
    : { path: path.replace(/^b\//, ''), hunks: [], supersedes: false };
}

function openHunk(file: FileDiff, header: string): void {
  const start = header.match(/^@@ -\d+(?:,\d+)? \+(\d+)/)?.[1];
  if (start !== undefined) file.hunks.push({ newStart: Number(start), removes: false });
}

function record(file: FileDiff, line: string): void {
  if (line.startsWith('-')) {
    const hunk = file.hunks.at(-1);
    if (hunk) hunk.removes = true;
  } else if (line.startsWith('+') && SUPERSESSION.test(line)) {
    file.supersedes = true;
  }
}
