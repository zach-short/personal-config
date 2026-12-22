import { backupFiles, type Manifest } from './backup.ts';
import { diffSummary } from './diff.ts';
import { exists, modeOf, readText, rm, setMode, writeText } from './disk.ts';
import { isOurs, markAdapted, readStamp, sameButForStampDate } from './stamp.ts';
import type { PlannedFile, Prune } from './types.ts';

export type PlannedChange = {
  file: PlannedFile;
  before: string;
  after: string;
  summary: string;
  guard: 'none' | 'no-stamp' | 'adapted' | 'kept' | 'edited';
  chmod?: number;
  remove?: true;
};

/**
 * A planned removal (D14). It goes through the plan for the reason every write does: the preview
 * names it, `commitPlan` backs it up before anything is deleted, and `undo` copies it back. A
 * fold's item file is often in an untracked folder, so that backup is the only copy git does not
 * hold.
 *
 * No stamp guard: the guard asks whether this tool may *replace* a file's contents, and a removal
 * replaces nothing. The caller has already proved the bytes are elsewhere (the fold's read-back).
 * A path with no file behind it plans nothing, so a re-run after a removal is a no-op.
 */
export async function resolveRemoval(path: string, label: string): Promise<PlannedChange> {
  const file: PlannedFile = { path, contents: '', label, strategy: 'overwrite' };
  if (!(await exists(path))) {
    return { file, before: '', after: '', guard: 'none', summary: 'already absent' };
  }
  const before = await readText(path);
  const lines = before === '' ? 0 : before.replace(/\n$/, '').split('\n').length;
  return {
    file,
    before,
    after: '',
    guard: 'none',
    summary: `removed, ${lines} lines`,
    remove: true,
  };
}

export async function resolveLeftover(
  path: string,
  label: string,
): Promise<PlannedChange | null> {
  if (!(await exists(path))) return null;
  const stamp = readStamp(await readText(path));
  if (stamp === null || stamp.adapted) return null;
  return resolveRemoval(path, label);
}

export type PriorRender = (path: string, before: string) => string | null;

export async function resolvePlan(
  files: PlannedFile[],
  prior: PriorRender = () => null,
): Promise<PlannedChange[]> {
  return Promise.all(files.map((file) => resolveOne(file, prior)));
}

async function resolveOne(file: PlannedFile, prior: PriorRender): Promise<PlannedChange> {
  const before = (await exists(file.path)) ? await readText(file.path) : '';
  const stamped = stampGuard(file, before);
  const guard = stamped === 'none' ? recordGuard(file, before, prior) : stamped;
  const rendered = guard === 'none' ? applyStrategy(file, before) : before;
  const after = sameButForStampDate(before, rendered) ? before : rendered;
  const chmod = guard === 'none' ? await pendingMode(file) : undefined;
  return { file, before, after, guard, chmod, summary: diffSummary(before, after) };
}

async function pendingMode(file: PlannedFile): Promise<number | undefined> {
  if (file.mode === undefined) return undefined;
  return (await modeOf(file.path)) === file.mode ? undefined : file.mode;
}

export function willWrite(change: PlannedChange): boolean {
  return change.before !== change.after || change.chmod !== undefined || change.remove === true;
}

function stampGuard(file: PlannedFile, before: string): PlannedChange['guard'] {
  if (before.length === 0) return 'none';
  if (file.strategy === 'mark-adapted' || file.inPlace === true) return 'none';
  if (!isOurs(file.contents)) return 'none';
  const stamp = readStamp(before);
  if (stamp === null) return 'no-stamp';
  return stamp.adapted ? 'adapted' : 'none';
}

export function recordGuard(
  file: PlannedFile,
  before: string,
  prior: PriorRender,
): PlannedChange['guard'] {
  if (before.length === 0 || file.replace === undefined) return 'none';
  if (sameButForStampDate(before, file.contents)) return 'none';
  if (file.replace === 'never') return 'kept';
  return unedited(file, before, prior) ? 'none' : 'edited';
}

function unedited(file: PlannedFile, before: string, prior: PriorRender): boolean {
  if (file.unadaptedMark !== undefined && holdsLine(before, file.unadaptedMark)) return true;
  return prior(file.path, before) === before;
}

/**
 * A whole line, not a substring. The standard's Appendix A names `{{WORKTREE_SETUP}}` inline in
 * its table and keeps it there after Part 0 (its "Placeholders" paragraph says an adapted copy
 * has `{{` hits only in that table), so a substring test would call every adapted standard
 * unadapted and replace it: the bug this work exists to close.
 */
function holdsLine(text: string, line: string): boolean {
  return text.split('\n').some((candidate) => candidate.trim() === line);
}

function applyStrategy(file: PlannedFile, before: string): string {
  if (file.strategy === 'overwrite') return file.contents;
  if (file.strategy === 'append-lines') return appendMissingLines(before, file.contents);
  if (file.strategy === 'mark-adapted') return markAdapted(before, adaptedLine(file));
  const merged = mergeJson(before, file.contents);
  return file.prune === undefined || file.prune.length === 0
    ? merged
    : pruneJson(merged, file.prune);
}

/**
 * The bound on what `mark-adapted` can put into a file: its contents must be one adapted stamp
 * line, or the strategy would be a way to prepend anything to a file the guard has just waved
 * through. A caller that gets here with anything else is a bug, and the throw names the path.
 */
function adaptedLine(file: PlannedFile): string {
  if (readStamp(file.contents)?.adapted !== true) {
    throw new Error(`mark-adapted needs an adapted stamp line as its contents: ${file.path}`);
  }
  return file.contents;
}

function appendMissingLines(before: string, additions: string): string {
  const existing = new Set(before.split('\n').map((l) => l.trim()));
  const missing = additions.split('\n').filter((l) => l.trim() && !existing.has(l.trim()));
  if (missing.length === 0) return before;
  const base = before.length === 0 || before.endsWith('\n') ? before : `${before}\n`;
  return `${base}${missing.join('\n')}\n`;
}

function mergeJson(before: string, additions: string): string {
  const base = before.trim() ? (JSON.parse(before) as unknown) : {};
  const merged = mergeValues(base, JSON.parse(additions) as unknown);
  return `${JSON.stringify(merged, null, 2)}\n`;
}

function mergeValues(base: unknown, next: unknown): unknown {
  if (Array.isArray(base) && Array.isArray(next)) return mergeArrays(base, next);
  if (isRecord(base) && isRecord(next)) {
    const out: Record<string, unknown> = { ...base };
    for (const [key, value] of Object.entries(next)) {
      out[key] = key in base ? mergeValues(base[key], value) : value;
    }
    return out;
  }
  return next;
}

function mergeArrays(base: unknown[], next: unknown[]): unknown[] {
  const seen = new Set(base.map((item) => JSON.stringify(item)));
  return [...base, ...next.filter((item) => !seen.has(JSON.stringify(item)))];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pruneJson(merged: string, prune: Prune[]): string {
  const root: unknown = JSON.parse(merged);
  for (const { at, item } of prune) pruneOne(root, at, item);
  return `${JSON.stringify(root, null, 2)}\n`;
}

function pruneOne(root: unknown, at: string[], item: unknown): void {
  const chain = containersAlong(root, at);
  const parent = chain.at(-1);
  const key = at.at(-1);
  if (parent === undefined || key === undefined) return;
  const list = parent[key];
  if (!Array.isArray(list)) return;
  const kept = list.filter((entry) => !sameJson(entry, item));
  if (kept.length === list.length) return;
  parent[key] = kept;
  dropEmptied(chain, at);
}

function containersAlong(root: unknown, at: string[]): Record<string, unknown>[] {
  const chain: Record<string, unknown>[] = [];
  let node = root;
  for (const key of at) {
    if (!isRecord(node)) return [];
    chain.push(node);
    node = node[key];
  }
  return chain;
}

function dropEmptied(chain: Record<string, unknown>[], at: string[]): void {
  for (let depth = chain.length - 1; depth >= 0; depth--) {
    const holder = chain[depth];
    const key = at[depth];
    if (holder === undefined || key === undefined) return;
    const value = holder[key];
    const empty = Array.isArray(value)
      ? value.length === 0
      : isRecord(value) && Object.keys(value).length === 0;
    if (!empty) return;
    delete holder[key];
  }
}

export function sameJson(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isRecord(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export type WriteResult = {
  written: string[];
  skipped: string[];
  removed: string[];
  manifest: Manifest | null;
};

export async function commitPlan(changes: PlannedChange[]): Promise<WriteResult> {
  const real = changes.filter(willWrite);
  const moved = await movedSince(real);
  if (moved.length > 0) throw new Error(movedNote(moved));
  const overwritten = await onDiskNow(
    real.filter((c) => c.before !== c.after || c.remove === true),
  );
  const manifest = overwritten.length > 0 ? await backupFiles(overwritten) : null;

  for (const change of real) await apply(change, manifest);

  return {
    written: real.map((c) => c.file.path),
    skipped: changes.filter((c) => !willWrite(c)).map((c) => c.file.path),
    removed: real.filter((c) => c.remove === true).map((c) => c.file.path),
    manifest,
  };
}

async function apply(change: PlannedChange, manifest: Manifest | null): Promise<void> {
  if (change.remove === true) return removeBackedUp(change.file.path, manifest);
  if (change.before !== change.after) {
    await writeText(change.file.path, change.after, change.chmod);
  } else if (change.chmod !== undefined) {
    await setMode(change.file.path, change.chmod);
  }
}

async function removeBackedUp(path: string, manifest: Manifest | null): Promise<void> {
  const held = manifest?.entries.some((entry) => entry.original === path) === true;
  if (!held && (await exists(path))) {
    throw new Error(`refusing to remove ${path}: it is not in this run's backup`);
  }
  await rm(path, { force: true });
}

async function movedSince(real: PlannedChange[]): Promise<string[]> {
  const checked = await Promise.all(
    real.map(async (c) => {
      const now = (await exists(c.file.path)) ? await readText(c.file.path) : '';
      return now === c.before ? null : c.file.path;
    }),
  );
  return checked.filter((path): path is string => path !== null);
}

function movedNote(paths: string[]): string {
  return [
    `${paths.length} file(s) changed on disk after this run read them: ${paths.join(', ')}.`,
    'Nothing in this batch was written. Run it again, so it plans from what is there now.',
  ].join('\n');
}

async function onDiskNow(real: PlannedChange[]): Promise<string[]> {
  const checked = await Promise.all(
    real.map(async (c) => ((await exists(c.file.path)) ? c.file.path : null)),
  );
  return checked.filter((path): path is string => path !== null);
}
