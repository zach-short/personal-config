import { join, resolve, sep } from 'node:path';
import { copyTo, exists, mkdir, readdir, readJson, readText, writeText } from './disk.ts';
import { backupsDir } from './paths.ts';

export type BackupEntry = { original: string; stored: string };
export type Manifest = { timestamp: string; entries: BackupEntry[]; root?: string };

export type Backup = { dir: string; manifest: Manifest; restoredAt: string | null };

const RESTORED = 'restored-at';

export function timestampDir(now = new Date()): string {
  return now.toISOString().replace(/\..+$/, '').replaceAll(':', '-');
}

async function claimDir(stamp: string): Promise<string> {
  await mkdir(backupsDir(), { recursive: true });
  for (let n = 0; ; n += 1) {
    const dir = join(backupsDir(), `${stamp}-${String(n).padStart(3, '0')}`);
    try {
      await mkdir(dir);
      return dir;
    } catch (error) {
      if (!alreadyClaimed(error)) throw error;
    }
  }
}

function alreadyClaimed(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'EEXIST';
}

export async function backupFiles(
  paths: string[],
  stamp = timestampDir(),
  root = process.cwd(),
): Promise<Manifest> {
  const dir = await claimDir(stamp);
  const entries: BackupEntry[] = [];

  for (const [index, original] of paths.entries()) {
    if (!(await exists(original))) continue;
    const stored = join(dir, 'files', `${index}-${original.replaceAll('/', '_')}`);
    await copyTo(original, stored);
    entries.push({ original, stored });
  }

  const manifest: Manifest = { timestamp: stamp, entries, root };
  await writeText(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

export async function latestBackup(root?: string): Promise<Backup | null> {
  const dirs = (await readdir(backupsDir()).catch(() => [])).sort().reverse();
  for (const name of dirs) {
    const backup = await readBackup(join(backupsDir(), name));
    if (backup !== null && (root === undefined || touches(backup.manifest, root)))
      return backup;
  }
  return null;
}

async function readBackup(dir: string): Promise<Backup | null> {
  const path = join(dir, 'manifest.json');
  if (!(await exists(path))) return null;
  return {
    dir,
    manifest: asManifest(await readJson(path), path),
    restoredAt: await restoredAt(dir),
  };
}

function touches(manifest: Manifest, root: string): boolean {
  const base = resolve(root);
  if (manifest.root !== undefined && resolve(manifest.root) === base) return true;
  return manifest.entries.some((entry) => {
    const original = resolve(entry.original);
    return original === base || original.startsWith(base + sep);
  });
}

function asManifest(parsed: unknown, path: string): Manifest {
  if (!isRecord(parsed)) throw new Error(`${path} is not a backup manifest`);
  if (typeof parsed.timestamp !== 'string') {
    throw new Error(`${path}: "timestamp" is not a string`);
  }
  if (!Array.isArray(parsed.entries)) {
    throw new Error(`${path}: "entries" is not a list`);
  }
  return {
    timestamp: parsed.timestamp,
    entries: parsed.entries.map((e) => asEntry(e, path)),
    ...(typeof parsed.root === 'string' ? { root: parsed.root } : {}),
  };
}

function asEntry(value: unknown, path: string): BackupEntry {
  if (!isRecord(value)) throw new Error(entryProblem(path));
  const { original, stored } = value;
  if (typeof original !== 'string' || typeof stored !== 'string') {
    throw new Error(entryProblem(path));
  }
  return { original, stored };
}

function entryProblem(path: string): string {
  return `${path}: "entries" holds something that is not a backed-up file`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function restoredAt(dir: string): Promise<string | null> {
  const path = join(dir, RESTORED);
  if (!(await exists(path))) return null;
  const stamp = (await readText(path)).trim();
  return stamp === '' ? 'an earlier run' : stamp;
}

export async function restore(backup: Backup, now = new Date()): Promise<string[]> {
  const restored: string[] = [];
  for (const entry of backup.manifest.entries) {
    if (!(await exists(entry.stored))) continue;
    await copyTo(entry.stored, entry.original);
    restored.push(entry.original);
  }
  await writeText(join(backup.dir, RESTORED), `${now.toISOString()}\n`);
  return restored;
}
