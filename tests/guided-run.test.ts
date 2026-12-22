import { afterEach, describe, expect, test } from 'bun:test';
import { readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { runSetup } from '../src/commands/setup.ts';
import { parseCli } from '../src/lib/args.ts';
import { framePrompters } from '../src/lib/frame.ts';
import { setSink } from '../src/lib/ui.ts';
import { drive, KEY } from './frame-driver.ts';
import { cleanup, tempDir, withTty } from './helpers.ts';
import { makeFixtures } from './make-fixtures.ts';

const sandbox = process.env.HOME;

afterEach(() => {
  process.env.HOME = sandbox;
  setSink(null);
});

type Run = { home: string; projects: string };

async function freshRun(): Promise<Run> {
  const root = await tempDir('pc-guided-');
  expect(root.startsWith(tmpdir())).toBe(true);
  const home = join(root, 'home');
  const projects = await makeFixtures(join(root, 'projects'));
  process.env.HOME = home;
  return { home, projects };
}

async function tree(run: Run): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const [label, base] of [
    ['home', run.home],
    ['projects', run.projects],
  ] as const) {
    for (const path of await walk(base)) {
      files[scrub(run, `${label}/${relative(base, path)}`)] = scrub(
        run,
        await readFile(path, 'utf8'),
      );
    }
  }
  return files;
}

function scrub(run: Run, text: string): string {
  return text
    .replaceAll(run.home, '<home>')
    .replaceAll(run.projects, '<projects>')
    .replaceAll(run.projects.replaceAll('/', '_'), '<projects>')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}[-:]\d{2}[-:]\d{2}([-.:]\d{3})?Z?/g, '<when>');
}

async function walk(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true }).catch(() => []);
  return entries
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
    .filter((path) => !path.includes('/.git/') || path.endsWith('/.git/info/exclude'))
    .filter((path) => !path.includes('/.local/state/gh/'))
    .sort();
}

describe('a guided run through the frame', () => {
  test('writes the same files as --yes with the same answers', async () => {
    const yes = await freshRun();
    try {
      const said: string[] = [];
      setSink((line) => said.push(line));
      const cli = parseCli(['setup', '--yes', '--projects-dir', yes.projects]);
      expect(await withTty(false, () => runSetup(cli))).toBe(0);
      setSink(null);
      expect(said.join('\n')).toContain('Wrote ');
    } finally {
      process.env.HOME = sandbox;
    }

    const guided = await freshRun();
    const { io, screens, written } = drive((screen) =>
      screen.includes('Which repos should be set up?') ? `a${KEY.enter}` : KEY.enter,
    );
    try {
      const frame = framePrompters(io);
      const cli = parseCli(['setup', '--projects-dir', guided.projects]);
      const code = await withTty(true, () => frame.run(() => runSetup(cli, frame)));
      expect(code).toBe(0);
      expect(written()).toContain('Setup is done');
      expect(screens.some((s) => s.includes('Show the per-file diff first?'))).toBe(true);
    } finally {
      process.env.HOME = sandbox;
    }

    try {
      const [mine, theirs] = [await tree(guided), await tree(yes)];
      expect(Object.keys(mine).length).toBeGreaterThan(10);
      expect(Object.keys(mine)).toEqual(Object.keys(theirs));
      expect(mine).toEqual(theirs);
    } finally {
      await cleanup(join(yes.home, '..'));
      await cleanup(join(guided.home, '..'));
    }
  });
});
