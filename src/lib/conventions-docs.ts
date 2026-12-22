import { join } from 'node:path';
import { readdir } from './disk.ts';

const SUFFIXES: Record<string, [language: string, rank: number]> = {
  ts: ['typescript', 0],
  tsx: ['typescript', 0],
  typescript: ['typescript', 1],
  js: ['typescript', 2],
  javascript: ['typescript', 2],
  golang: ['go', 0],
  go: ['go', 1],
  py: ['python', 0],
  python: ['python', 1],
  rs: ['rust', 0],
  rust: ['rust', 1],
  swift: ['swift', 1],
};

const PATTERN = /^conventions-(.+)\.md$/;

export async function detectConventionsDocs(path: string): Promise<Record<string, string>> {
  const entries = await readdir(join(path, 'docs')).catch(() => []);
  const best: Record<string, [file: string, rank: number]> = {};
  for (const entry of [...entries].sort()) {
    const claim = claimOf(entry);
    if (!claim) continue;
    const [language, rank] = claim;
    const held = best[language];
    if (!held || rank < held[1]) best[language] = [`docs/${entry}`, rank];
  }
  return Object.fromEntries(Object.entries(best).map(([language, [file]]) => [language, file]));
}

function claimOf(entry: string): [string, number] | null {
  const suffix = PATTERN.exec(entry)?.[1];
  return suffix ? (SUFFIXES[suffix.toLowerCase()] ?? null) : null;
}
