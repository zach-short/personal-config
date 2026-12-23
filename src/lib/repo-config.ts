import { join } from 'node:path';
import { exists, readJson } from './disk.ts';
import type { TrackMode, WorkProfile } from './types.ts';

export type DocNames = { ledger: string; board: string; items: string };

export const DEFAULT_DOC_NAMES: DocNames = {
  ledger: 'HANDOFF.md',
  board: 'PASSOFF.md',
  items: itemsDirFor('PASSOFF.md'),
};

export async function readDocNames(repoDir: string): Promise<DocNames> {
  const parsed = await readRepoJson(repoDir);
  if (parsed === null) return DEFAULT_DOC_NAMES;

  const board = stringAt(parsed, 'boardFile') ?? DEFAULT_DOC_NAMES.board;
  return {
    ledger: stringAt(parsed, 'ledgerFile') ?? DEFAULT_DOC_NAMES.ledger,
    board,
    items: stringAt(parsed, 'itemsDir') ?? itemsDirFor(board),
  };
}

export function itemsDirFor(boardFile: string): string {
  return docStem(boardFile).toLowerCase();
}

export async function readLedgerFrozenAt(repoDir: string): Promise<number | null> {
  const parsed = await readRepoJson(repoDir);
  if (!isRecord(parsed)) return null;
  const value = parsed.ledgerFrozenAt;
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

export async function readStandardPath(repoDir: string): Promise<string | null> {
  return stringAt(await readRepoJson(repoDir), 'standardPath');
}

/**
 * `"generated": false` keeps the board commands working in a repo whose instructions are written
 * by hand: `setup`, `init` and `profile apply` then write nothing there.
 */
export async function readGenerated(repoDir: string): Promise<boolean> {
  const parsed = await readRepoJson(repoDir);
  return !(isRecord(parsed) && parsed.generated === false);
}

export async function readWorktreePath(repoDir: string): Promise<string | null> {
  return stringAt(await readRepoJson(repoDir), 'worktreePath');
}

/**
 * Where this repo's closed work goes (§2.2, Part 7). Stored resolved — `<repo>` is substituted
 * at setup time — and stored with a leading `~` where it is under the home directory, so the
 * caller expands it.
 */
export async function readArchiveHome(repoDir: string): Promise<string | null> {
  return stringAt(await readRepoJson(repoDir), 'archiveHome');
}

/**
 * The completion-gate hook's command. No question asks for it, so only a person or Part 0 ever
 * sets it, and a re-render reads it back here rather than blanking it: an empty value turns the
 * gate off without a word (found 2026-10-16, an `init` re-run).
 */
export async function readGateCommand(repoDir: string): Promise<string | null> {
  return stringAt(await readRepoJson(repoDir), 'gateCommand');
}

export async function readTrackMode(repoDir: string): Promise<'tracked' | 'untracked' | null> {
  const value = stringAt(await readRepoJson(repoDir), 'trackMode');
  return value === 'tracked' || value === 'untracked' ? value : null;
}

/**
 * The shape `setup` rendered — a ledger, or project folders — as `renderRepoConfig` recorded it.
 * `doctor` re-renders against this rather than against the `workProfile` *answer*, which is the
 * shared default and not what this target got: `planRepo` writes an adopted profile into the
 * per-repo answers only, and nothing copies it back (stamp-provenance `DESIGN.md` D2).
 */
export async function readWorkProfile(repoDir: string): Promise<WorkProfile | null> {
  const value = stringAt(await readRepoJson(repoDir), 'workProfile');
  return value === 'ledger' || value === 'folders' ? value : null;
}

export async function readRecordedTrackMode(repoDir: string): Promise<TrackMode | null> {
  const value = stringAt(await readRepoJson(repoDir), 'trackMode');
  return value === 'tracked' || value === 'untracked' || value === 'n/a' ? value : null;
}

async function readRepoJson(repoDir: string): Promise<unknown> {
  const path = join(repoDir, '.personal-config.json');
  if (!(await exists(path))) return null;
  return readJson(path).catch(() => null);
}

export function docStem(fileName: string): string {
  return fileName.replace(/\.md$/i, '');
}

/** Profile P writes `""` for both names, which means "no such file", not "override the default". */
function stringAt(parsed: unknown, key: string): string | null {
  if (!isRecord(parsed)) return null;
  const value = parsed[key];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
