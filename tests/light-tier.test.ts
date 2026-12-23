import { describe, expect, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exists } from '../src/lib/disk.ts';
import { repoRoot } from '../src/lib/paths.ts';
import { cleanup, tempDir } from './helpers.ts';

const CLI = join(repoRoot(), 'src', 'cli.ts');

async function profileLight(): Promise<string> {
  const raw = await readFile(join(repoRoot(), 'profiles', 'zach.json'), 'utf8');
  return JSON.parse(raw).models.light;
}

async function zachWithRouting(dir: string): Promise<string> {
  const profile = JSON.parse(await readFile(join(repoRoot(), 'profiles', 'zach.json'), 'utf8'));
  profile.answers.modelRouting = 'delegate-or-stop';
  const path = join(dir, 'profile.json');
  await writeFile(path, JSON.stringify(profile));
  return path;
}

async function setup(home: string, projects: string, source: string[]) {
  const args = ['setup', ...source, '--yes', '--force', '--projects-dir', projects];
  const proc = Bun.spawn(['bun', 'run', CLI, ...args], {
    cwd: repoRoot(),
    env: { ...process.env, HOME: home },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const stderr = await new Response(proc.stderr).text();
  return { code: await proc.exited, stderr };
}

describe('the zach profile under --yes', () => {
  test('writes nothing into ~/.claude, because those files are written by hand', async () => {
    const home = await tempDir('pc-home-');
    const projects = await tempDir('pc-projects-');
    try {
      const result = await setup(home, projects, ['--profile', 'zach']);
      expect(result.stderr).toBe('');
      expect(result.code).toBe(0);
      expect(await exists(join(home, '.claude'))).toBe(false);
    } finally {
      await cleanup(home);
      await cleanup(projects);
    }
  });

  test('with routing on, names the profile Light model in the tier table and the saved config', async () => {
    const light = await profileLight();
    expect(light).not.toBe('');
    const home = await tempDir('pc-home-');
    const projects = await tempDir('pc-projects-');
    try {
      const result = await setup(home, projects, ['--from', await zachWithRouting(home)]);
      expect(result.stderr).toBe('');
      expect(result.code).toBe(0);

      const routing = await readFile(
        join(home, '.claude', 'rules', 'model-routing.md'),
        'utf8',
      );
      expect(routing).toContain(`| Light | ${light} |`);

      const saved = join(home, '.config', 'personal-config', 'config.json');
      const config = JSON.parse(await readFile(saved, 'utf8'));
      expect(config.models.light).toBe(light);
    } finally {
      await cleanup(home);
      await cleanup(projects);
    }
  });
});
