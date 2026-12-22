import { DEFAULT_DOC_NAMES } from '../lib/repo-config.ts';
import type { StampParts } from '../lib/stamp.ts';
import { withStamp } from '../lib/stamp.ts';
import type { Answers, Config, PlannedFile, RepoPlan, WorkProfile } from '../lib/types.ts';

export type RenderContext = {
  config: Config;
  answers: Answers;
  stamp: StampParts;
  date: string;
  repo: RepoPlan | null;
};

export function answer(ctx: RenderContext, key: string, fallback = ''): string {
  const value = ctx.answers[key];
  return typeof value === 'string' ? value : fallback;
}

export function planned(
  ctx: RenderContext,
  path: string,
  label: string,
  contents: string,
  options: PlanOptions = {},
): PlannedFile {
  const {
    extension = 'md',
    strategy = 'overwrite',
    stamp = true,
    replace,
    unadaptedMark,
  } = options;
  return {
    path,
    label,
    strategy,
    mode: modeFor(extension),
    contents: stamp ? withStamp(contents, ctx.stamp, extension) : contents,
    ...(replace === undefined ? {} : { replace }),
    ...(unadaptedMark === undefined ? {} : { unadaptedMark }),
  };
}

export function plannedRecord(path: string, label: string, contents: string): PlannedFile {
  return { path, label, strategy: 'overwrite', contents };
}

export type PlanOptions = {
  extension?: string;
  strategy?: PlannedFile['strategy'];
  stamp?: boolean;
  replace?: PlannedFile['replace'];
  unadaptedMark?: string;
};

/**
 * Executability is derived from the extension rather than asked for at the call site, because
 * every shell script this tool writes is written to be run: they are hook scripts, and
 * `settings.json` registers them as `command` entries invoked by bare path. Without the bit
 * those entries exit 126 and the harness reports a failed hook, which is why the commit guard
 * and the session banner had never fired for anyone who installed them (found 2026-09-17).
 *
 * Keyed on `sh` and not on the comment style, which `yml` shares with it: a rendered `.yml` is
 * data and has no business being executable.
 */
function modeFor(extension: string): number | undefined {
  return extension === 'sh' ? 0o755 : undefined;
}

/**
 * A file a command changes *in place* rather than generates — the board row `passoff claim`
 * marks, the line `archive` adds to an index. It carries no stamp, and that is the point: a
 * stamp claims this tool produced the file, and re-stamping an edited one would also refresh the
 * config hash `doctor` compares against, hiding drift in a file nothing re-rendered. A board a
 * person wrote by hand would acquire a stamp it never earned.
 *
 * It still enters the plan through this module, so an edit gets the same preview, the same
 * backup and the same `undo` as a generated file.
 */
export function edit(path: string, label: string, contents: string): PlannedFile {
  return { path, label, contents, strategy: 'overwrite' };
}

export type Track = {
  workKind: 'code' | 'non-code';
  weight: 'full' | 'light';
  usesGit: boolean;
};

export function trackOf(ctx: RenderContext): Track {
  return {
    workKind: answer(ctx, 'workKind', 'code') === 'non-code' ? 'non-code' : 'code',
    weight: answer(ctx, 'configWeight', 'full') === 'light' ? 'light' : 'full',
    usesGit: answer(ctx, 'usesGit', 'yes') !== 'no',
  };
}

export function isShortTrack(ctx: RenderContext): boolean {
  const track = trackOf(ctx);
  return track.workKind === 'non-code' || track.weight === 'light';
}

export function hasBoard(ctx: RenderContext): boolean {
  return trackOf(ctx).weight === 'full';
}

export function workRecordShape(ctx: RenderContext): WorkProfile {
  if (isShortTrack(ctx)) return 'ledger';
  return ctx.repo?.workProfile ?? 'ledger';
}

export function ledgerFile(ctx: RenderContext): string {
  return ctx.repo?.scan.ledgerDoc ?? DEFAULT_DOC_NAMES.ledger;
}

export function boardFile(ctx: RenderContext): string {
  return ctx.repo?.scan.boardDoc ?? DEFAULT_DOC_NAMES.board;
}

export function routerFile(ctx: RenderContext): string {
  return ctx.repo?.trackMode === 'untracked' ? 'CLAUDE.local.md' : 'CLAUDE.md';
}

export function standardPath(ctx: RenderContext): string {
  return ctx.repo?.trackMode === 'untracked'
    ? 'AGENT-PRACTICES.local.md'
    : 'docs/AGENT-PRACTICES.md';
}

export function conventionsPath(ctx: RenderContext, language: string): string {
  return ctx.repo?.scan.conventionsDocs[language] ?? `docs/conventions-${language}.md`;
}

export function projectName(ctx: RenderContext): string {
  return ctx.repo?.scan.name ?? 'your project';
}

export function proofLine(ctx: RenderContext): string {
  return answer(ctx, 'proofLine').trim();
}

export function offLimits(ctx: RenderContext): string {
  return answer(ctx, 'offLimits').trim();
}

/**
 * The answers one target renders from: the shared `you` and `practices` answers, plus what was
 * asked once for this target. The proof line is asked in the `discover` phase into a per-target
 * map and carried on the `RepoPlan`; nothing copied it back, so at 0.3.0 it was asked and then
 * dropped before any renderer or the saved `.personal-config.json` saw it (found 2026-09-19).
 * Laid over the shared answers here, it is hashed with them and saved with them, so `doctor`
 * rebuilds the same expectation from the repo's own record.
 *
 * `offLimits` (D23) takes the same trip for the same reason, added 2026-09-22 by following that
 * bug's path line by line rather than by finding it again.
 */
export function targetAnswers(answers: Answers, repo: RepoPlan | null): Answers {
  return repo ? { ...answers, proofLine: repo.proofLine, offLimits: repo.offLimits } : answers;
}

export function commitRuleLine(answers: Answers): string {
  const policy = answers.commitPolicy;
  if (policy === 'agent-pushes')
    return 'Claude may run any git command, including `git add`, `git commit`, `git merge` and `git push`.';
  if (policy === 'agent-commits')
    return 'Commit in small slices; never `git push`, never `git add -A`.';
  if (policy === 'no-rule') return '';
  return 'Never run `git commit`, `git push`, `git add -A` or `git add .` — print the two blocks instead.';
}

export type { Config, RepoPlan };
