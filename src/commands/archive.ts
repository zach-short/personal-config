import { dirname, join, relative } from 'node:path';
import { withIndexLine } from '../lib/archive-index.ts';
import { confirmWrite } from '../lib/ask.ts';
import { today } from '../lib/date.ts';
import { mkdir, readdir, readText, rename, stat } from '../lib/disk.ts';
import {
  documentRoot,
  gitMove,
  isGitRepo,
  lastCommit,
  topLevel,
  trackedReferrers,
  uncommittedUnder,
} from '../lib/git.ts';
import { expandHome } from '../lib/paths.ts';
import { readArchiveHome } from '../lib/repo-config.ts';
import type { Cli, PlannedFile } from '../lib/types.ts';
import { previewTree, renderDiff, say, short } from '../lib/ui.ts';
import { commitPlan, type PlannedChange, resolvePlan } from '../lib/write-plan.ts';
import { edit } from '../render/context.ts';

const USAGE = [
  'usage: personal-config archive <slug> [--move]',
  '',
  '<slug> is a folder under `docs/incomplete/` (Profile P) or any path in the repo (Profile L).',
  'Run it before the move to see what the move costs; run it again after, to write the two index',
  'lines. `--move` does both halves in one go.',
].join('\n');

const IN_PROGRESS = join('docs', 'incomplete');

type Target = {
  path: string;
  name: string;
  repoPaths: string[];
  files: string[];
};

type Plan = {
  target: Target;
  destination: string;
  archiveHome: string;
  moved: boolean;
  runtimeReferrers: string[];
  proseReferrers: string[];
  uncommitted: string[];
  commit: string | null;
  topic: string;
};

export async function runArchive(cli: Cli): Promise<number> {
  const slug = cli.paths[0];
  if (slug === undefined) return refuse(USAGE);

  const root = process.cwd();
  if (!(await isGitRepo(root))) return refuse(`${short(root)} is not a git repository.`);

  const plan = await prepare(root, slug);
  if (typeof plan === 'string') return refuse(plan);

  report(plan);
  return plan.moved ? afterMove(cli, root, plan) : beforeMove(cli, root, plan);
}

async function prepare(root: string, slug: string): Promise<Plan | string> {
  const home = await readArchiveHome(await documentRoot(root));
  if (home === null) return noArchiveHome(root);

  const archiveHome = expandHome(home);
  if (!(await exists(join(archiveHome, 'INDEX.md')))) return noIndex(archiveHome);

  const inRepo = await findInRepo(root, slug);
  const name = inRepo?.name ?? slug;
  const destination = join(archiveHome, name);
  const inArchive = await exists(destination);

  if (inRepo && inArchive) return bothPlaces(inRepo.path, destination);
  if (!inRepo && !inArchive) return notFound(root, slug, archiveHome);

  const target = inRepo ?? (await archived(destination, name));
  return {
    target,
    destination,
    archiveHome,
    moved: inRepo === null,
    ...(await facts(root, target)),
  };
}

async function facts(root: string, target: Target) {
  const referrers = await trackedReferrers(root, target.name);
  const own = target.repoPaths.map((path) => `${path}/`);
  const outside = referrers.filter((line) => !own.some((path) => line.startsWith(path)));
  return {
    runtimeReferrers: outside.filter((line) => !isProse(line)),
    proseReferrers: outside.filter(isProse),
    uncommitted: await uncommitted(root, target),
    commit: await lastCommit(root, target.repoPaths),
    topic: await topicOf(target),
  };
}

async function uncommitted(root: string, target: Target): Promise<string[]> {
  const first = target.repoPaths[0];
  return first === undefined ? [] : uncommittedUnder(root, first);
}

function isProse(line: string): boolean {
  return /\.(md|mdx|txt)$/i.test(line.split(':')[0] ?? '');
}

async function findInRepo(root: string, slug: string): Promise<Target | null> {
  for (const candidate of [join(root, IN_PROGRESS, slug), join(root, slug)]) {
    const info = await stat(candidate).catch(() => null);
    if (!info) continue;
    return {
      path: candidate,
      name: basenameOf(candidate),
      repoPaths: [relative(root, candidate)],
      files: info.isDirectory() ? await filesUnder(candidate) : [],
    };
  }
  return null;
}

async function archived(destination: string, name: string): Promise<Target> {
  const info = await stat(destination).catch(() => null);
  return {
    path: destination,
    name,
    repoPaths: [join(IN_PROGRESS, name), name],
    files: info?.isDirectory() === true ? await filesUnder(destination) : [],
  };
}

function basenameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

async function filesUnder(dir: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const found: string[] = [];
  for (const entry of entries) {
    const at = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) found.push(...(await filesUnder(join(dir, entry.name), at)));
    else found.push(at);
  }
  return found;
}

async function topicOf(target: Target): Promise<string> {
  const candidates =
    target.files.length === 0
      ? [target.path]
      : ['SCOPE.md', 'README.md', 'DESIGN.md'].map((name) => join(target.path, name));

  for (const path of candidates) {
    const text = await readText(path).catch(() => '');
    const heading = text.split('\n').find((line) => line.startsWith('# '));
    if (heading) return heading.slice(2).trim();
  }
  return target.name;
}

function report(plan: Plan): void {
  const { target, destination, commit, topic, moved } = plan;
  const size = target.files.length === 0 ? 'one file' : `${target.files.length} file(s)`;
  const where = moved
    ? `already at ${short(destination)}`
    : `${short(target.path)} → ${short(destination)}`;
  say(`archive: ${where}`);
  say(
    `  ${size} · last commit ${commit ? `\`${commit}\`` : '(none — never committed)'} · "${topic}"\n`,
  );
  say(referrerReport(plan));
  if (!moved) say(commitStateReport(plan));
}

function referrerReport(plan: Plan): string {
  const { runtimeReferrers, proseReferrers, target, moved } = plan;
  if (runtimeReferrers.length === 0 && proseReferrers.length === 0) {
    return `Referrers (step 1): no tracked file outside it cites \`${target.name}\`.`;
  }
  const prose = moved
    ? 'prose citations — each of these now points at nothing:'
    : 'prose citations — these do not block, but they will point at nothing:';
  return [
    `Referrers (step 1) — tracked files citing \`${target.name}\`:`,
    ...section('read at runtime — these block the move:', runtimeReferrers),
    ...section(prose, proseReferrers),
  ].join('\n');
}

function section(title: string, lines: string[]): string[] {
  return lines.length === 0 ? [] : [`  ${title}`, ...lines.map((line) => `    ${line}`)];
}

function commitStateReport(plan: Plan): string {
  if (plan.uncommitted.length === 0) {
    return '\nCommit state (step 2): clean — the repo already records how it ended.';
  }
  return [
    `\nCommit state (step 2): ${plan.uncommitted.length} uncommitted change(s) under it.`,
    'The repo must record its final state before the move. Run:',
    '',
    '```bash',
    `git add ${plan.target.repoPaths[0]}`,
    '```',
    '',
    '```bash',
    // Naming the path implies `--only`: a bare `git commit` here would sweep in whatever a
    // parallel session has staged. The repo's settled ritual, 2026-09-15 (HANDOFF 14).
    `git commit ${plan.target.repoPaths[0]} -m "close out ${plan.target.name}"`,
    '```',
  ].join('\n');
}

async function beforeMove(cli: Cli, root: string, plan: Plan): Promise<number> {
  say(`\n${moveBlock(root, plan, await sameRepo(root, plan))}`);
  const changes = await resolvePlan(await indexEdits(root, plan));
  say(`\n${preview(changes)}`);

  if (!cli.move) {
    say(
      '\nNeither line is written yet. An index line pointing at a folder that is not there is',
    );
    say('worse than no line at all (§8.2), so they are written on the run *after* the move —');
    say(`\`personal-config archive ${plan.target.name}\` again, once it has landed.`);
    return 0;
  }

  const blocker = blocking(plan);
  if (blocker !== null) return refuse(blocker);
  if (cli.dryRun) return note('\n--dry-run: nothing was moved, nothing was written.');
  if (!(await confirmWrite('Move it and write both index lines?', cli.force))) {
    return note('Nothing was moved.');
  }

  const failure = await move(root, plan);
  if (failure !== null) return refuse(failure);
  return write(root, plan, await resolvePlan(await indexEdits(root, plan)));
}

async function afterMove(cli: Cli, root: string, plan: Plan): Promise<number> {
  const changes = await resolvePlan(await indexEdits(root, plan));
  say(`\n${preview(changes)}`);

  if (cli.dryRun) return note('\n--dry-run: nothing was written.');
  if (changes.every((change) => change.before === change.after)) {
    return note('\nBoth index lines already say this. Nothing to write.');
  }
  if (!(await confirmWrite('Write the index lines?', cli.force))) {
    return note('Nothing was written.');
  }
  return write(root, plan, changes);
}

async function write(root: string, plan: Plan, changes: PlannedChange[]): Promise<number> {
  const result = await commitPlan(changes);
  say(`\nWrote ${result.written.length} file(s).`);
  if (result.manifest) say('`personal-config undo` restores the index files as they were.');
  say(await reminders(root, plan));
  return 0;
}

function preview(changes: PlannedChange[]): string {
  const real = changes.filter((change) => change.before !== change.after);
  if (real.length === 0) return 'Index lines: both already say this.';
  return [
    'The index lines (steps 4 and 5):',
    '',
    previewTree(real),
    ...real.map((change) => `\n${renderDiff(change)}`),
  ].join('\n');
}

function blocking(plan: Plan): string | null {
  if (plan.uncommitted.length > 0) {
    return '\n--move refused: commit it first (step 2 above). Moving now loses how it ended.';
  }
  if (plan.runtimeReferrers.length > 0) {
    return '\n--move refused: something reads that path at runtime (step 1 above). Repoint it first.';
  }
  return null;
}

async function move(root: string, plan: Plan): Promise<string | null> {
  await mkdir(dirname(plan.destination), { recursive: true });
  const from = plan.target.repoPaths[0] ?? plan.target.path;
  const moved = (await sameRepo(root, plan))
    ? await gitMove(root, from, relative(root, plan.destination))
    : await rename(plan.target.path, plan.destination).then(
        () => true,
        () => false,
      );
  if (!moved) return `the move failed — ${short(plan.target.path)} is still where it was.`;

  const missing = await missingAfterMove(plan);
  if (missing.length > 0) {
    return `moved, but ${missing.length} file(s) did not arrive: ${missing.slice(0, 5).join(', ')}. Nothing was indexed.`;
  }
  say(`\nMoved, and verified ${plan.target.files.length || 1} file(s) arrived (step 3).`);
  return null;
}

async function missingAfterMove(plan: Plan): Promise<string[]> {
  if (plan.target.files.length === 0) {
    return (await exists(plan.destination)) ? [] : [plan.target.name];
  }
  const arrived = new Set(await filesUnder(plan.destination));
  return plan.target.files.filter((file) => !arrived.has(file));
}

async function sameRepo(root: string, plan: Plan): Promise<boolean> {
  const here = await topLevel(root);
  const there = await topLevel(await nearestExisting(plan.archiveHome));
  return here !== null && here === there;
}

async function nearestExisting(dir: string): Promise<string> {
  let current = dir;
  while (!(await exists(current)) && dirname(current) !== current) current = dirname(current);
  return current;
}

function moveBlock(root: string, plan: Plan, same: boolean): string {
  const from = plan.target.repoPaths[0] ?? plan.target.path;
  const line = same
    ? `git mv ${from} ${relative(root, plan.destination)}`
    : `mv ${short(plan.target.path)} ${short(plan.destination)}`;
  return [
    'The move (step 3) — run it yourself, or re-run this with --move:',
    '',
    '```bash',
    line,
    '```',
  ].join('\n');
}

async function reminders(root: string, plan: Plan): Promise<string> {
  const top = await topLevel(await nearestExisting(plan.archiveHome));
  const commit =
    top === null || top === (await topLevel(root))
      ? []
      : [
          '',
          'The archive is its own repository, so its commit is rooted there and names its own files:',
          '',
          '```bash',
          `git -C ${short(top)} add ${relative(top, plan.destination)}`,
          '```',
          '',
          '```bash',
          `git -C ${short(top)} commit ${relative(top, plan.destination)} -m "archive ${plan.target.name}"`,
          '```',
        ];
  return [
    ...commit,
    '',
    'Left to you, and neither is a formality:',
    `  step 6 — anything ${plan.target.name} leaves behind that still governs the code moves to`,
    '           "Standing rules that outlived their doc" (§8.3). A rule nobody can find is a',
    '           rule nobody follows.',
    '  step 7 — the memory entry (Part 10) gets its final state and what was left owed.',
    '',
    `\`personal-config doctor ${short(plan.archiveHome)}\` checks the index both ways.`,
  ].join('\n');
}

async function indexEdits(root: string, plan: Plan): Promise<PlannedFile[]> {
  return [...(await archiveIndexEdit(plan)), ...(await docsIndexEdit(root, plan))];
}

async function archiveIndexEdit(plan: Plan): Promise<PlannedFile[]> {
  const path = join(plan.archiveHome, 'INDEX.md');
  const text = await readText(path);
  const slash = plan.target.files.length === 0 ? '' : '/';
  if (text.includes(`**${plan.target.name}${slash}**`)) return [];

  const entry = `- **${plan.target.name}${slash}** ✅ — ${plan.topic}. Closed ${today()}, last commit \`${plan.commit ?? 'none'}\`.`;
  return [edit(path, 'archive index — one line for this entry', withIndexLine(text, entry))];
}

async function docsIndexEdit(root: string, plan: Plan): Promise<PlannedFile[]> {
  const path = join(root, 'docs', 'README.md');
  const text = await readText(path).catch(() => null);
  if (text === null) return [];

  const updated = withDocsNote(text, plan);
  if (updated === null) return [];
  return [edit(path, 'docs index — the line for this doc, marked archived', updated)];
}

const ENTRY = /^\s*([-*]|\|)/;

function withDocsNote(text: string, plan: Plan): string | null {
  let changed = false;
  const lines = text.split('\n').map((line) => {
    if (!ENTRY.test(line) || !line.includes(plan.target.name) || /archived/i.test(line)) {
      return line;
    }
    changed = true;
    return `${line.trimEnd()} **Archived ${today()}** → \`${short(plan.destination)}\`.`;
  });
  return changed ? lines.join('\n') : null;
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

function notFound(root: string, slug: string, archiveHome: string): string {
  return [
    `Nothing to archive under \`${slug}\`. Looked for:`,
    `  ${join(IN_PROGRESS, slug)}/ — a Profile P effort's folder`,
    `  ${slug} — any path in ${short(root)}`,
    `  ${short(join(archiveHome, slug))} — already moved, waiting to be indexed`,
  ].join('\n');
}

function bothPlaces(inRepo: string, destination: string): string {
  return [
    'It is in both places:',
    `  ${short(inRepo)}`,
    `  ${short(destination)}`,
    'Compare them and delete one before archiving; nothing here can tell which is the real one.',
  ].join('\n');
}

function noArchiveHome(root: string): string {
  return [
    `${short(root)} has no archive home recorded in .personal-config.json.`,
    'Run `personal-config setup` in this repo and answer the archive question first —',
    'without it there is nowhere to move this to.',
  ].join('\n');
}

function noIndex(archiveHome: string): string {
  return [
    `${short(archiveHome)} has no INDEX.md.`,
    'An archive without its index is a folder of orphans (§8.2), and seeding one is',
    "`personal-config setup`'s job, not this command's.",
  ].join('\n');
}

function note(message: string): number {
  say(message);
  return 0;
}

function refuse(message: string): number {
  say(message);
  return 1;
}
