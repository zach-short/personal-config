import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { runUndo } from '../src/commands/undo.ts';
import { backupFiles, timestampDir } from '../src/lib/backup.ts';
import type { PlannedFile } from '../src/lib/types.ts';
import { commitPlan, resolvePlan } from '../src/lib/write-plan.ts';
import { cleanup, recordingPrompter, tempDir, withTty } from './helpers.ts';

function file(path: string, contents: string): PlannedFile {
  return { path, contents, label: 'test', strategy: 'overwrite' };
}

async function captured(run: () => Promise<number>): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => {
    lines.push(args.map(String).join(' '));
  };
  try {
    return { code: await run(), out: lines.join('\n') };
  } finally {
    console.log = original;
  }
}

async function withEmptyHome<T>(run: () => Promise<T>): Promise<T> {
  const original = process.env.HOME;
  const dir = await tempDir('pc-undo-home-');
  process.env.HOME = dir;
  try {
    return await run();
  } finally {
    process.env.HOME = original;
    await cleanup(dir);
  }
}

async function aRunToUndo(dir: string, before = 'original\n'): Promise<string> {
  const target = join(dir, 'doc.md');
  await Bun.write(target, before);
  await commitPlan(await resolvePlan([file(target, 'generated\n')]));
  return target;
}

describe('undo is one-shot, and honest about it', () => {
  test('it asks before restoring, and a no restores nothing', async () => {
    const dir = await tempDir('pc-undo-');
    try {
      const target = await aRunToUndo(dir);
      const { prompter, asked } = recordingPrompter([false]);

      const { code, out } = await captured(() =>
        withTty(true, () => runUndo(prompter, { root: dir })),
      );

      expect(asked).toHaveLength(1);
      expect(asked[0]?.message).toContain('Restore');
      expect(await Bun.file(target).text()).toBe('generated\n');
      expect(out).toContain('Nothing was restored');
      expect(code).toBe(0);
    } finally {
      await cleanup(dir);
    }
  });

  test('it names what it would overwrite, and that the restore is one-way', async () => {
    const dir = await tempDir('pc-undo-');
    try {
      await aRunToUndo(dir);
      const { prompter } = recordingPrompter([false]);

      const { out } = await captured(() =>
        withTty(true, () => runUndo(prompter, { root: dir })),
      );

      expect(out).toContain('doc.md');
      expect(out).toContain('one-way');
    } finally {
      await cleanup(dir);
    }
  });

  test('a second undo of the same backup is refused, not reapplied', async () => {
    const dir = await tempDir('pc-undo-');
    try {
      const target = await aRunToUndo(dir);

      const first = await captured(() =>
        withTty(false, () => runUndo(undefined, { root: dir, yes: true })),
      );
      expect(first.code).toBe(0);
      expect(await Bun.file(target).text()).toBe('original\n');

      await Bun.write(target, 'hand-edited after the undo\n');
      const second = await captured(() =>
        withTty(false, () => runUndo(undefined, { root: dir, yes: true })),
      );

      expect(second.code).toBe(1);
      expect(second.out).toContain('already been restored');
      expect(await Bun.file(target).text()).toBe('hand-edited after the undo\n');
    } finally {
      await cleanup(dir);
    }
  });

  test('with no terminal it refuses unless --yes answers for the person', async () => {
    const dir = await tempDir('pc-undo-');
    try {
      const target = await aRunToUndo(dir);
      const { prompter, asked } = recordingPrompter([]);

      const refused = await captured(() =>
        withTty(false, () => runUndo(prompter, { root: dir })),
      );
      expect(asked).toEqual([]);
      expect(refused.code).toBe(1);
      expect(refused.out).toContain('--yes');
      expect(await Bun.file(target).text()).toBe('generated\n');

      const { code } = await captured(() =>
        withTty(false, () => runUndo(prompter, { root: dir, yes: true })),
      );
      expect(code).toBe(0);
      expect(await Bun.file(target).text()).toBe('original\n');
    } finally {
      await cleanup(dir);
    }
  });

  test('it restores the last run that touched this directory, not the newest on the machine', async () => {
    const here = await tempDir('pc-undo-here-');
    const elsewhere = await tempDir('pc-undo-elsewhere-');
    try {
      const mine = await aRunToUndo(here);
      const theirs = await aRunToUndo(elsewhere, 'theirs\n');

      const { code } = await captured(() =>
        withTty(false, () => runUndo(undefined, { root: here, yes: true })),
      );

      expect(code).toBe(0);
      expect(await Bun.file(mine).text()).toBe('original\n');
      expect(await Bun.file(theirs).text()).toBe('generated\n');
    } finally {
      await cleanup(here);
      await cleanup(elsewhere);
    }
  });

  test('a run started here that wrote only outside this directory is still undone from here', async () => {
    const here = await tempDir('pc-undo-here-');
    const elsewhere = await tempDir('pc-undo-elsewhere-');
    try {
      const target = join(elsewhere, 'global.json');
      await Bun.write(target, 'before\n');
      await backupFiles([target], timestampDir(), here);
      await Bun.write(target, 'after\n');

      const { code } = await captured(() =>
        withTty(false, () => runUndo(undefined, { root: here, yes: true })),
      );

      expect(code).toBe(0);
      expect(await Bun.file(target).text()).toBe('before\n');
    } finally {
      await cleanup(here);
      await cleanup(elsewhere);
    }
  });

  test('with no backup at all it says so and asks nothing', async () => {
    const { prompter, asked } = recordingPrompter([]);
    const { code, out } = await withEmptyHome(() =>
      captured(() => withTty(true, () => runUndo(prompter))),
    );

    expect(asked).toEqual([]);
    expect(out).toContain('No backup');
    expect(code).toBe(0);
  });
});
