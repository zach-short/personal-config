import { execFile, spawn } from 'node:child_process';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { exists, realpath, stat } from './disk.ts';

const run = promisify(execFile);

/**
 * `maxBuffer` well above the 1 MB default: `trackedReferrers` runs `git grep` over a whole repo,
 * and overrunning the buffer rejects — which this function turns into `null`, i.e. "no hits" in
 * every caller. A silent wrong answer on big repos only, so it is set once, here.
 */
const MAX_OUTPUT = 64 * 1024 * 1024;

async function git(
  cwd: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  try {
    const { stdout } = await run('git', args, { cwd, env, maxBuffer: MAX_OUTPUT });
    return stdout.trim();
  } catch {
    return null;
  }
}

function folderOnly(): NodeJS.ProcessEnv {
  const { GIT_DIR, GIT_WORK_TREE, GIT_COMMON_DIR, ...rest } = process.env;
  return rest;
}

function locate(cwd: string, args: string[]): Promise<string | null> {
  return git(cwd, args, folderOnly());
}

export async function documentRoot(dir: string): Promise<string> {
  const out = await locate(dir, [
    'rev-parse',
    '--path-format=absolute',
    '--git-dir',
    '--git-common-dir',
    '--show-prefix',
  ]);
  const [gitDir, commonDir, prefix = ''] = (out ?? '').split('\n');
  if (!gitDir || !commonDir || !isAbsolute(gitDir) || !isAbsolute(commonDir)) return dir;
  if (gitDir === commonDir) return dir;
  const main = await mainCheckout(commonDir);
  return main === null ? dir : resolve(main, prefix);
}

/**
 * The checkout whose git dir is `commonDir`, or null. `git worktree list` is not asked: for a
 * submodule's worktrees it names `.git/modules/<name>`, the git dir, as the main worktree
 * (git 2.49.0). The candidate is the folder holding a `.git` common dir, or `core.worktree`
 * where one is set, and it counts only if git, asked from there, names the same git dir and the
 * candidate as its own top level, and if the files its index tracks are there.
 *
 * That last test is for `git init --separate-git-dir=<x>/.git`: git takes any folder holding a
 * git dir named `.git` as that git dir's work tree, so `<x>` round-trips although the checkout
 * is elsewhere and nothing in git records where (row 122 review, finding 2). From `<x>` every
 * tracked file reads as deleted; from the real checkout almost none do.
 */
async function mainCheckout(commonDir: string): Promise<string | null> {
  const candidate =
    basename(commonDir) === '.git' ? dirname(commonDir) : await configuredWorktree(commonDir);
  if (candidate === null) return null;
  const out = await locate(candidate, [
    'rev-parse',
    '--path-format=absolute',
    '--git-dir',
    '--show-toplevel',
  ]);
  const [gitDir, top] = (out ?? '').split('\n');
  if (gitDir !== commonDir || top !== candidate) return null;
  return (await holdsItsFiles(candidate)) ? candidate : null;
}

async function holdsItsFiles(dir: string): Promise<boolean> {
  const [indexed, missing] = await Promise.all([
    locate(dir, ['ls-files', '-z']),
    locate(dir, ['ls-files', '-z', '--deleted']),
  ]);
  if (indexed === null || missing === null) return false;
  const count = (list: string) => list.split('\0').filter(Boolean).length;
  return count(indexed) === 0 || count(missing) < count(indexed);
}

async function configuredWorktree(commonDir: string): Promise<string | null> {
  const value = await locate(commonDir, [
    'config',
    '--file',
    join(commonDir, 'config'),
    'core.worktree',
  ]);
  if (!value) return null;
  return realpath(resolve(commonDir, value)).catch(() => null);
}

export async function isTracked(dir: string, path: string): Promise<boolean> {
  return (await locate(dir, ['ls-files', '--error-unmatch', '--', path])) !== null;
}

export function commitsAmong(dir: string, hashes: string[]): Promise<Set<string> | null> {
  if (hashes.length === 0) return Promise.resolve(new Set());
  return new Promise((done) => {
    const child = spawn('git', ['cat-file', '--batch-check=%(objecttype)'], {
      cwd: dir,
      env: folderOnly(),
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      out += chunk;
    });
    child.stdin.on('error', () => {});
    child.on('error', () => done(null));
    child.on('close', (code) => {
      if (code !== 0) return done(null);
      const types = out.split('\n');
      done(new Set(hashes.filter((_, index) => types[index] === 'commit')));
    });
    child.stdin.end(hashes.map((hash) => `${hash}^{commit}\n`).join(''));
  });
}

export async function isGitRepo(dir: string): Promise<boolean> {
  return (await exists(join(dir, '.git', 'HEAD'))) || (await exists(join(dir, '.git')));
}

/**
 * Whether git could hold a commit for anything under `dir`: a `.git` at it or at any folder above
 * it, the same search git makes. Read from the filesystem and never from `git rev-parse`, which
 * also fails where git is not installed, and a repo read as "no git" would fold `DONE` items
 * whose code is in no commit yet. A stray `.git` errs the safe way: `DONE` items stay live.
 */
export async function insideGit(dir: string): Promise<boolean> {
  const here = resolve(dir);
  // Any entry counts, which `exists` would not give: it is true only for a regular file, and
  // a checkout's `.git` is a directory. Reading it as absent would fold uncommitted work.
  if (
    await stat(join(here, '.git')).then(
      () => true,
      () => false,
    )
  )
    return true;
  const up = dirname(here);
  return up === here ? false : insideGit(up);
}

export async function excludeFile(dir: string): Promise<string> {
  const out = await git(dir, ['rev-parse', '--git-path', 'info/exclude']);
  return out ? resolve(dir, out) : join(dir, '.git', 'info', 'exclude');
}

export async function remoteUrl(dir: string): Promise<string | null> {
  return git(dir, ['remote', 'get-url', 'origin']);
}

export async function isIgnored(dir: string, path: string): Promise<boolean> {
  try {
    await run('git', ['check-ignore', '-q', '--', path], { cwd: dir, maxBuffer: MAX_OUTPUT });
    return true;
  } catch {
    return false;
  }
}

/**
 * The rule that hides a path, as `check-ignore -v` names it: `source:line:pattern`, where the
 * source can be a file outside the repo entirely — the owner's global excludes file is the case
 * this exists for (board item 98). Null where nothing hides it, which includes a path git already
 * tracks: an ignore rule does not apply to a tracked file, so there is nothing to warn about.
 *
 * Two calls, because `-v` alone cannot answer the question. With `-v`, git exits 0 and prints
 * the last pattern that *matched*, and that can be a negation: a global `HANDOFF.md` and a repo
 * `!HANDOFF.md` print `.gitignore:1:!HANDOFF.md` for a file `git add` takes (git 2.49.0). The
 * plain `-q` exit is git's own verdict on whether the path is ignored, so it decides and `-v`
 * only names the rule. Reading a leading `!` off the pattern instead would be this code
 * re-deriving git's precedence rules, which is the thing `isIgnored` exists to avoid.
 */
export async function ignoreRule(dir: string, path: string): Promise<string | null> {
  if (!(await isIgnored(dir, path))) return null;
  const out = await git(dir, ['check-ignore', '-v', '--', path]);
  if (!out) return null;
  const tab = out.indexOf('\t');
  return tab === -1 ? out : out.slice(0, tab);
}

export function ownerFromRemote(url: string | null): string | null {
  if (!url) return null;
  const match = url.match(/[:/]([^/:]+)\/[^/]+?(?:\.git)?$/);
  return match?.[1] ?? null;
}

export async function worktreeCount(dir: string): Promise<number> {
  const out = await git(dir, ['worktree', 'list']);
  return out ? out.split('\n').filter(Boolean).length : 0;
}

export async function githubLogin(): Promise<string | null> {
  try {
    const { stdout } = await run('gh', ['api', 'user', '--jq', '.login']);
    const out = stdout.trim();
    if (out) return out;
  } catch {
    // gh is not installed, or nobody is signed in; fall through to git config.
  }
  return git(process.cwd(), ['config', 'github.user']);
}

/** True only when we can prove ownership. An unknown login is treated as not-yours. */
export function ownsRepo(login: string | null, owner: string | null): boolean {
  if (!login || !owner) return false;
  return login.toLowerCase() === owner.toLowerCase();
}

export async function currentBranch(dir: string): Promise<string | null> {
  return git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
}

export async function topLevel(dir: string): Promise<string | null> {
  return git(dir, ['rev-parse', '--show-toplevel']);
}

export async function lastCommit(dir: string, paths: string[]): Promise<string | null> {
  const out = await git(dir, ['log', '-1', '--format=%h', '--', ...paths]);
  return out === null || out === '' ? null : out;
}

export async function uncommittedUnder(dir: string, path: string): Promise<string[]> {
  const out = await git(dir, ['status', '--porcelain', '--', path]);
  return out === null || out === '' ? [] : out.split('\n').filter(Boolean);
}

export async function trackedReferrers(dir: string, needle: string): Promise<string[]> {
  const out = await git(dir, ['grep', '-n', '-F', '-e', needle]);
  return out === null || out === '' ? [] : out.split('\n').filter(Boolean);
}

export async function diffAgainstHead(dir: string): Promise<string | null> {
  return git(dir, ['diff', 'HEAD', '-U0', '--relative', '--', '.']);
}

export async function gitMove(dir: string, from: string, to: string): Promise<boolean> {
  return (await git(dir, ['mv', from, to])) !== null;
}
