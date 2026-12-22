import { basename, join } from 'node:path';
import { detectConventionsDocs } from './conventions-docs.ts';
import { exists as isFile, readdir } from './disk.ts';
import { isGitRepo, ownerFromRemote, remoteUrl, worktreeCount } from './git.ts';
import { hasItemsFolder } from './items.ts';
import { expandHome } from './paths.ts';
import {
  type DocNames,
  readArchiveHome,
  readDocNames,
  readGateCommand,
  readLedgerFrozenAt,
} from './repo-config.ts';
import type { RepoScan, TargetKind, WorkProfile } from './types.ts';

const LANGUAGE_MARKERS: Array<[string, string]> = [
  ['package.json', 'typescript'],
  ['tsconfig.json', 'typescript'],
  ['go.mod', 'go'],
  ['Package.swift', 'swift'],
  ['project.yml', 'swift'],
  ['pyproject.toml', 'python'],
  ['Cargo.toml', 'rust'],
];

const LOCKFILES: Array<[string, string]> = [
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['package-lock.json', 'npm'],
];

const MIGRATION_DIRS = ['migrations', 'supabase/migrations', 'db/migrate'];

const FOLDER_MARKERS = ['docs/incomplete'];
const DOC_MARKERS = [
  'docs/incomplete',
  'AGENT-PRACTICES.md',
  'docs/agent-practices.md',
  'CLAUDE.md',
  'CLAUDE.local.md',
  'AGENTS.md',
];

const TOOL_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  'target',
  'vendor',
  'Pods',
  'DerivedData',
  '__pycache__',
  'venv',
  'site-packages',
]);

export async function scanProjectsDir(dir: string): Promise<RepoScan[]> {
  const root = expandHome(dir);
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const candidates = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.'));
  const scans = await Promise.all(
    candidates.map(async (e) => {
      const path = join(root, e.name);
      if (await isGitRepo(path)) return scanRepo(path, 'git');
      return (await admitsFolder(path, e.name)) ? scanRepo(path, 'folder') : null;
    }),
  );
  return scans
    .filter((s): s is RepoScan => s !== null)
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function admitsFolder(path: string, name: string): Promise<boolean> {
  if (TOOL_DIRS.has(name)) return false;
  const entries = await readdir(path).catch(() => []);
  return entries.some((entry) => !entry.startsWith('.'));
}

/**
 * The git reads are asked of git targets only, and that is load-bearing rather than tidy.
 * Every git command resolves the *enclosing* repository, so `git remote get-url origin` run in
 * a plain folder that happens to sit inside one answers with that repository's remote — a
 * folder under a scanned directory inside a checkout would report an owner it does not have,
 * and the ownership guard would then decide a target's track mode from somebody else's remote.
 * Found 2026-09-17 by the fixtures, which live inside this repo. A folder has no remote and no
 * worktrees; saying so here is cheaper than every caller having to remember it.
 */
export async function scanRepo(path: string, kind: TargetKind = 'git'): Promise<RepoScan> {
  const names = await readDocNames(path);
  const git = kind === 'git';
  const [
    languages,
    packageManager,
    hasCi,
    migrations,
    existingDocs,
    conventionsDocs,
    worktrees,
    owner,
    ledgerFrozenAt,
    gateCommand,
    archiveHome,
  ] = await Promise.all([
    detectLanguages(path),
    detectPackageManager(path),
    exists(join(path, '.github', 'workflows')),
    detectPresent(path, MIGRATION_DIRS),
    detectPresent(path, [names.ledger, names.board, ...DOC_MARKERS]),
    detectConventionsDocs(path),
    git ? worktreeCount(path) : 0,
    git ? remoteUrl(path).then(ownerFromRemote) : null,
    readLedgerFrozenAt(path),
    readGateCommand(path),
    readArchiveHome(path),
  ]);

  const adopted = adoptedDocs(names, existingDocs);
  return {
    path,
    name: basename(path),
    kind,
    languages,
    packageManager,
    hasCi,
    migrations,
    existingDocs,
    ...adopted,
    itemsDoc: hasItemsFolder(join(path, names.items)) ? names.items : null,
    ledgerFrozenAt,
    gateCommand,
    archiveHome,
    conventionsDocs,
    worktrees,
    remoteOwner: owner,
    impliedProfile: impliedProfile(existingDocs, adopted),
  };
}

type AdoptedDocs = Pick<RepoScan, 'ledgerDoc' | 'boardDoc'>;

function adoptedDocs(names: DocNames, existingDocs: string[]): AdoptedDocs {
  return {
    ledgerDoc: existingDocs.includes(names.ledger) ? names.ledger : null,
    boardDoc: existingDocs.includes(names.board) ? names.board : null,
  };
}

function impliedProfile(existingDocs: string[], adopted: AdoptedDocs): WorkProfile | null {
  if (adopted.ledgerDoc || adopted.boardDoc) return 'ledger';
  if (FOLDER_MARKERS.some((m) => existingDocs.includes(m))) return 'folders';
  return null;
}

async function detectLanguages(path: string): Promise<string[]> {
  const hits = await Promise.all(
    LANGUAGE_MARKERS.map(async ([marker, lang]) =>
      (await exists(join(path, marker))) ? lang : null,
    ),
  );
  return [...new Set(hits.filter((l): l is string => l !== null))];
}

async function detectPackageManager(path: string): Promise<string | null> {
  for (const [lockfile, manager] of LOCKFILES) {
    if (await exists(join(path, lockfile))) return manager;
  }
  return null;
}

async function detectPresent(path: string, names: string[]): Promise<string[]> {
  const hits = await Promise.all(
    names.map(async (name) => ((await exists(join(path, name))) ? name : null)),
  );
  return hits.filter((n): n is string => n !== null);
}

async function exists(path: string): Promise<boolean> {
  if (await isFile(path)) return true;
  return readdir(path)
    .then(() => true)
    .catch(() => false);
}
