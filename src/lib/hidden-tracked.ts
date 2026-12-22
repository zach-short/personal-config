import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { ignoreRule } from './git.ts';
import { contractHome } from './paths.ts';
import type { PlannedFile, RepoPlan } from './types.ts';
import type { PlannedChange } from './write-plan.ts';

export type HiddenFile = { repo: string; path: string; rule: string };

const PERSONAL_BY_NAME = ['.claude/settings.local.json'];

export function meantToBeTracked(root: string, files: PlannedFile[]): string[] {
  const ownIgnores = files
    .filter(
      (file) => file.strategy === 'append-lines' && file.path === join(root, '.gitignore'),
    )
    .flatMap((file) => file.contents.split('\n'))
    .map((line) => line.trim().replace(/^\//, ''))
    .filter(Boolean);
  const skip = [...ownIgnores, ...PERSONAL_BY_NAME];
  return files
    .filter((file) => file.strategy !== 'append-lines')
    .map((file) => relative(root, file.path).split(sep).join('/'))
    .filter((path) => path !== '' && !path.startsWith('../') && !isAbsolute(path))
    .filter((path) => !skip.some((entry) => keptOutBy(entry, path)));
}

function keptOutBy(entry: string, path: string): boolean {
  return entry.endsWith('/') ? path.startsWith(entry) : path === entry;
}

export async function hiddenByIgnore(
  repos: RepoPlan[],
  changes: PlannedChange[],
): Promise<HiddenFile[]> {
  const files = changes.map((change) => change.file);
  const tracked = repos.filter((repo) => repo.trackMode === 'tracked');
  const found = await Promise.all(tracked.map((repo) => hiddenIn(repo.scan.path, files)));
  return found.flat();
}

export function hiddenNote(hidden: HiddenFile[]): string | null {
  if (hidden.length === 0) return null;
  return [
    `\n${hidden.length} file(s) meant to be tracked are hidden by an ignore rule, so \`git add\` will refuse them:`,
    ...hidden.map((file) => `  ${file.repo}/${file.path}  (${contractHome(file.rule)})`),
    'Nothing in this run changes for it. To commit them, remove the rule or `git add -f` them;',
    'to keep them private, leave it. A worktree holds only what is committed.',
  ].join('\n');
}

async function hiddenIn(root: string, files: PlannedFile[]): Promise<HiddenFile[]> {
  const paths = meantToBeTracked(root, files);
  const rules = await Promise.all(paths.map((path) => ignoreRule(root, path)));
  return paths.flatMap((path, i) => {
    const rule = rules[i];
    return rule ? [{ repo: basename(root), path, rule }] : [];
  });
}
