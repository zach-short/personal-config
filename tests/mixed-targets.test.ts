import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { planRepo } from '../src/commands/setup.ts';
import { defaultsPrompter } from '../src/lib/ask.ts';
import type { Answers, PlannedFile, RepoScan } from '../src/lib/types.ts';
import { renderAll } from '../src/render/index.ts';
import {
  cleanup,
  DEFAULT_ANSWERS,
  tempDir,
  testConfig,
  testContext,
  testScan,
} from './helpers.ts';

const COMMIT_LINE = 'Never run `git commit`, `git push`, `git add -A`';

const COMMIT_POLICY = 'print exactly two copyable `bash` blocks';

const CUT_PART_SIX = 'Part 6 — parallel sessions, worktrees and the commit rules';

const IN_GIT = '## If this work is in git';

const GIT_YES: Answers = { ...DEFAULT_ANSWERS, usesGit: 'yes', archiveHome: '' };
const GIT_NO: Answers = { ...DEFAULT_ANSWERS, usesGit: 'no', archiveHome: '' };
const LIGHT_GIT_YES: Answers = { ...GIT_YES, configWeight: 'light' };

function folderScan(dir: string): RepoScan {
  return testScan({
    kind: 'folder',
    name: 'accounts',
    path: dir,
    remoteOwner: null,
    languages: [],
    packageManager: null,
    hasCi: false,
  });
}

function gitScan(dir: string): RepoScan {
  return testScan({ kind: 'git', name: 'ledger-app', path: dir, remoteOwner: 'me' });
}

async function renderFor(
  scan: RepoScan,
  answers: Answers,
  login: string | null,
): Promise<PlannedFile[]> {
  const plan = await planRepo(scan, login, { ...answers }, testConfig(), defaultsPrompter());
  return renderAll(testContext(answers, plan));
}

function contentsAt(files: PlannedFile[], ...segments: string[]): string {
  const path = join(...segments);
  const found = files.find((f) => f.path === path);
  if (!found) throw new Error(`nothing planned at ${path}`);
  return found.contents;
}

describe('a folder target is rendered as a folder, whatever the person answered', () => {
  test('violates: the router hands a folder a rule about `git commit`', async () => {
    const dir = await tempDir('pc-mixed-');
    try {
      const files = await renderFor(folderScan(dir), GIT_YES, null);

      expect(contentsAt(files, dir, 'CLAUDE.md')).not.toContain(COMMIT_LINE);
    } finally {
      await cleanup(dir);
    }
  });

  test('violates: the standard hands a folder a commit policy for Part 11', async () => {
    const dir = await tempDir('pc-mixed-');
    try {
      const files = await renderFor(folderScan(dir), GIT_YES, null);

      expect(contentsAt(files, dir, 'docs', 'AGENT-PRACTICES.md')).not.toContain(COMMIT_POLICY);
    } finally {
      await cleanup(dir);
    }
  });

  test('violates: Part 0 is never told Part 6 is a candidate to cut', async () => {
    const dir = await tempDir('pc-mixed-');
    try {
      const files = await renderFor(folderScan(dir), GIT_YES, null);
      const part0 = contentsAt(files, dir, 'PART0-PROMPT.md');

      expect(part0).toContain(CUT_PART_SIX);
      expect(part0).not.toContain(COMMIT_LINE);
    } finally {
      await cleanup(dir);
    }
  });

  test('violates: the short standard keeps its git section for a folder', async () => {
    const dir = await tempDir('pc-mixed-');
    try {
      const files = await renderFor(folderScan(dir), LIGHT_GIT_YES, null);

      expect(contentsAt(files, dir, 'docs', 'AGENT-PRACTICES.md')).not.toContain(IN_GIT);
    } finally {
      await cleanup(dir);
    }
  });

  test('passes: Part 6 still ships, and the cut hint is what says to remove it', async () => {
    const dir = await tempDir('pc-mixed-');
    try {
      const files = await renderFor(folderScan(dir), GIT_YES, null);
      const standard = contentsAt(files, dir, 'docs', 'AGENT-PRACTICES.md');

      expect(standard).toContain('# Part 6 — Parallel sessions');
      expect(standard).toContain('{{WORKTREE_SETUP}}');
      expect(contentsAt(files, dir, 'PART0-PROMPT.md')).toContain(CUT_PART_SIX);
    } finally {
      await cleanup(dir);
    }
  });

  test('passes: no ignore file is planned for a folder, git answer or not', async () => {
    const dir = await tempDir('pc-mixed-');
    try {
      const files = await renderFor(folderScan(dir), GIT_YES, null);
      const paths = files.map((f) => f.path);

      expect(paths).not.toContain(join(dir, '.gitignore'));
      expect(paths.filter((p) => p.includes('/.git/'))).toEqual([]);
    } finally {
      await cleanup(dir);
    }
  });
});

describe('a git target under `usesGit: no` still honours the answer given', () => {
  test('passes: no commit rule, no commit policy, no ignore file, and Part 0 is told to cut', async () => {
    const dir = await tempDir('pc-mixed-');
    try {
      const files = await renderFor(gitScan(dir), GIT_NO, 'me');
      const paths = files.map((f) => f.path);

      expect(contentsAt(files, dir, 'CLAUDE.md')).not.toContain(COMMIT_LINE);
      expect(contentsAt(files, dir, 'docs', 'AGENT-PRACTICES.md')).not.toContain(COMMIT_POLICY);
      expect(contentsAt(files, dir, 'PART0-PROMPT.md')).toContain(CUT_PART_SIX);
      expect(paths).not.toContain(join(dir, '.gitignore'));
    } finally {
      await cleanup(dir);
    }
  });

  test('passes: the short standard cuts its git section when the answer is no', async () => {
    const dir = await tempDir('pc-mixed-');
    try {
      const files = await renderFor(gitScan(dir), { ...GIT_NO, configWeight: 'light' }, 'me');

      expect(contentsAt(files, dir, 'docs', 'AGENT-PRACTICES.md')).not.toContain(IN_GIT);
    } finally {
      await cleanup(dir);
    }
  });
});

describe('a git target under `usesGit: yes` is unchanged', () => {
  test('passes: the repo still gets the commit rule, the policy and an ignore file', async () => {
    const dir = await tempDir('pc-mixed-');
    try {
      const files = await renderFor(gitScan(dir), GIT_YES, 'me');

      expect(contentsAt(files, dir, 'CLAUDE.md')).toContain(COMMIT_LINE);
      expect(contentsAt(files, dir, 'docs', 'AGENT-PRACTICES.md')).toContain(COMMIT_POLICY);
      expect(contentsAt(files, dir, 'PART0-PROMPT.md')).not.toContain(CUT_PART_SIX);
      expect(files.map((f) => f.path)).toContain(join(dir, '.gitignore'));
    } finally {
      await cleanup(dir);
    }
  });
});
