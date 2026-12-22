import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { today } from './date.ts';
import { exists, mkdir, readJson, rm, writeText } from './disk.ts';
import { configDir } from './paths.ts';
import type { AnswerValue } from './types.ts';
import { version } from './version.ts';

export type ResumeEntry = { id: string; value: AnswerValue };

export type Checkpoint = { version: string; date: string; entries: ResumeEntry[] };

export type ResumeOffer =
  | { kind: 'none' }
  | { kind: 'stale'; version: string }
  | { kind: 'ready'; checkpoint: Checkpoint };

export function checkpointFile(): string {
  return join(configDir(), 'run.json');
}

export async function readCheckpoint(): Promise<ResumeOffer> {
  const path = checkpointFile();
  if (!(await exists(path))) return { kind: 'none' };

  const checkpoint = parseCheckpoint(await readJson(path).catch(() => null));
  if (checkpoint === null || checkpoint.entries.length === 0) return { kind: 'none' };
  if (checkpoint.version !== (await version())) {
    return { kind: 'stale', version: checkpoint.version };
  }
  return { kind: 'ready', checkpoint };
}

export async function writeCheckpoint(entries: ResumeEntry[]): Promise<void> {
  const checkpoint: Checkpoint = { version: await version(), date: today(), entries };
  try {
    await mkdir(configDir(), { recursive: true });
    await writeText(checkpointFile(), `${JSON.stringify(checkpoint, null, 2)}\n`);
  } catch {
    // Nothing to report it to — the caller is between two questions and the run goes on.
  }
}

export async function clearCheckpoint(): Promise<void> {
  await rm(checkpointFile(), { force: true });
}

export type RunOutcome = 'written' | 'already-current' | 'dry-run' | 'declined';

export function retiresCheckpoint(outcome: RunOutcome): boolean {
  return outcome === 'written' || outcome === 'already-current';
}

export function hasCheckpoint(): boolean {
  return existsSync(checkpointFile());
}

export function describeCheckpoint(checkpoint: Checkpoint): string {
  return `${checkpoint.entries.length} answer(s), last saved ${checkpoint.date}`;
}

export type AnswerTape = {
  replayed(id: string, value?: AnswerValue): ResumeEntry | null;
  record(entry: ResumeEntry): Promise<void>;
  rewind(): Promise<void>;
};

export function answerTape(replay: ResumeEntry[]): AnswerTape {
  const kept: ResumeEntry[] = [];
  let replaying = replay.length > 0;

  return {
    replayed(id, value) {
      const next = replaying ? replay[kept.length] : undefined;
      if (
        next !== undefined &&
        next.id === id &&
        (value === undefined || next.value === value)
      ) {
        kept.push(next);
        return next;
      }
      replaying = false;
      return null;
    },
    async record(entry) {
      kept.push(entry);
      await writeCheckpoint(kept);
    },
    async rewind() {
      if (kept.length === 0) return;
      kept.pop();
      // No `replaying = false` here, though going back plainly ends a replay: `replayed()` has
      // already set it. A rewind only ever follows a question the person was *shown*, and a
      // question is only shown once `replayed()` has returned null — which is the same line
      // that stops the replay. Written down because the guard looked missing, was added, and
      // then could not be made to fail: a check that cannot fire reads as evidence when it is
      // none. Verified by mutation 2026-09-15 — removing it broke no test, and none can be
      // written without a second caller that rewinds mid-replay.
      await writeCheckpoint(kept);
    },
  };
}

function parseCheckpoint(parsed: unknown): Checkpoint | null {
  if (!isRecord(parsed) || !Array.isArray(parsed.entries)) return null;
  const entries: unknown[] = parsed.entries;
  if (!entries.every(isEntry)) return null;
  return {
    version: typeof parsed.version === 'string' ? parsed.version : '',
    date: typeof parsed.date === 'string' ? parsed.date : '',
    entries,
  };
}

function isEntry(value: unknown): value is ResumeEntry {
  return isRecord(value) && typeof value.id === 'string' && isAnswerValue(value.value);
}

function isAnswerValue(value: unknown): value is AnswerValue {
  if (Array.isArray(value)) return value.every((item) => typeof item === 'string');
  return typeof value === 'string' || typeof value === 'boolean';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
