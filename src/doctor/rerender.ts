import { basename, join, resolve, sep } from 'node:path';
import { loadConfig } from '../lib/config.ts';
import { scanRepo } from '../lib/discover.ts';
import { exists, readText } from '../lib/disk.ts';
import { isGitRepo } from '../lib/git.ts';
import { readRecordedTrackMode, readWorkProfile } from '../lib/repo-config.ts';
import { readStamp, type StampParts } from '../lib/stamp.ts';
import type { Cli, Config, PlannedFile, RepoPlan } from '../lib/types.ts';
import type { PriorRender } from '../lib/write-plan.ts';
import { type RenderContext, targetAnswers } from '../render/context.ts';
import { renderAll } from '../render/index.ts';
import type { Doc } from './scan.ts';

export type Rerender = (doc: Compared) => PlannedFile | null;

export type Compared = Pick<Doc, 'path' | 'text'>;

export async function rerender(
  root: string,
  config: Config,
  docs: Compared[],
): Promise<Rerender> {
  const stamps = plainStamps(docs);
  if (stamps.size === 0) return () => null;

  const repo = await recordedPlan(root, config);
  const byStamp = new Map<string, Map<string, PlannedFile>>();
  for (const [key, stamp] of stamps) byStamp.set(key, await renderAt(config, repo, stamp));

  return (doc) => {
    const stamp = readStamp(doc.text);
    // Checked here as well as in `plainStamps`: an adapted file's siblings usually share its
    // provenance, so the map has an entry for its key — and a render for its path — anyway.
    if (stamp === null || stamp.adapted) return null;
    return byStamp.get(stampKey(stamp))?.get(resolve(doc.path)) ?? null;
  };
}

/**
 * The record guard's `prior` for a `setup` or `init` run (record-overwrite): each `if-unedited`
 * file rendered at its own stamp, from the answers its repo saved before this run, which is the
 * same render `doctor` compares the file against. Built before anything is written, so the repo's
 * `.personal-config.json` still holds the last run's answers rather than this run's.
 *
 * `--from` is dropped from the layers: it carries this run's new answers, and a render from them
 * would call every file that predates them edited. A repo with no `.personal-config.json` has
 * nothing to render from, so it gets no prior and its differing files are refused, as `doctor`
 * reports nothing for a plain stamp there.
 */
export async function priorRender(
  cli: Cli,
  roots: string[],
  files: PlannedFile[],
): Promise<PriorRender> {
  const renders = await Promise.all(roots.map((root) => priorFor(cli, root, files)));
  return (path, before) => {
    for (const render of renders) {
      const file = render({ path, text: before });
      if (file !== null) return file.contents;
    }
    return null;
  };
}

async function priorFor(cli: Cli, root: string, files: PlannedFile[]): Promise<Rerender> {
  if (!(await exists(join(root, '.personal-config.json')))) return () => null;
  const inside = files.filter(
    (file) =>
      file.replace === 'if-unedited' && resolve(file.path).startsWith(`${resolve(root)}${sep}`),
  );
  const docs = await Promise.all(
    inside.map(async (file) => ({
      path: file.path,
      text: (await exists(file.path)) ? await readText(file.path) : '',
    })),
  );
  return rerender(root, await loadConfig({ ...cli, from: null }, root), docs);
}

function plainStamps(docs: Compared[]): Map<string, StampParts> {
  const found = new Map<string, StampParts>();
  for (const doc of docs) {
    const stamp = readStamp(doc.text);
    if (stamp !== null && !stamp.adapted) found.set(stampKey(stamp), stamp);
  }
  return found;
}

function stampKey(stamp: StampParts): string {
  return [stamp.version, stamp.date, stamp.configHash, stamp.standardVersion].join(' ');
}

async function renderAt(
  config: Config,
  repo: RepoPlan,
  stamp: StampParts,
): Promise<Map<string, PlannedFile>> {
  const answers = targetAnswers(config.answers, repo);
  const ctx: RenderContext = {
    config: { ...config, answers },
    answers,
    stamp,
    date: stamp.date,
    repo,
  };
  const files = await renderAll(ctx);
  return new Map(files.filter(isCompared).map((file) => [file.path, file]));
}

function isCompared(file: PlannedFile): boolean {
  if (file.replace === 'never') return false;
  return file.path.endsWith('.md') && basename(file.path) !== 'PART0-PROMPT.md';
}

async function recordedPlan(root: string, config: Config): Promise<RepoPlan> {
  const path = resolve(root);
  const kind = (await isGitRepo(path)) ? 'git' : 'folder';
  const [scan, workProfile, trackMode] = await Promise.all([
    scanRepo(path, kind),
    readWorkProfile(root),
    readRecordedTrackMode(root),
  ]);
  const ceiling = config.answers.tierCeiling;
  return {
    scan,
    workProfile: workProfile ?? 'ledger',
    trackMode: trackMode ?? (kind === 'folder' ? 'n/a' : 'untracked'),
    archiveHome: config.archiveHome,
    owned: true,
    proofLine: String(config.answers.proofLine ?? '').trim(),
    offLimits: String(config.answers.offLimits ?? '').trim(),
    tierCeiling: (ceiling === 'default' || ceiling === 'mechanical' ? ceiling : 'deep') as
      | 'deep'
      | 'default'
      | 'mechanical',
  };
}
