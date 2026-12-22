import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { finish } from '../src/commands/setup.ts';
import { parseCli } from '../src/lib/args.ts';
import { cancelMessage } from '../src/lib/ask.ts';
import { claudeHooksDir, claudeSettingsFile } from '../src/lib/paths.ts';
import type { RunOutcome } from '../src/lib/resume.ts';
import type { PlannedChange } from '../src/lib/write-plan.ts';
import { declinedHookHelp } from '../src/render/hooks.ts';
import { cleanup, recordingPrompter, tempDir, withTty } from './helpers.ts';

const HOOKS_DIR = claudeHooksDir();
const GUARD = join(HOOKS_DIR, 'commit-guard.sh');
const SETTINGS = claudeSettingsFile();

function newFile(path: string, contents: string): PlannedChange {
  return {
    file: { path, contents, label: 'a planned file', strategy: 'overwrite' },
    before: '',
    after: contents,
    summary: '+1 -0',
    guard: 'none',
  };
}

function guardMerge(): PlannedChange {
  const entry = { matcher: 'Bash', hooks: [{ type: 'command', command: GUARD }] };
  const contents = `${JSON.stringify({ hooks: { PreToolUse: [entry] } }, null, 2)}\n`;
  return {
    file: { path: SETTINGS, contents, label: 'settings.json', strategy: 'merge-json' },
    before: '',
    after: contents,
    summary: '+1 -0',
    guard: 'none',
  };
}

async function settingsNow(): Promise<string | null> {
  return existsSync(SETTINGS) ? readFile(SETTINGS, 'utf8') : null;
}

async function captured(
  run: () => Promise<RunOutcome>,
): Promise<{ ended: RunOutcome; out: string }> {
  const lines: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => {
    lines.push(args.map(String).join(' '));
  };
  try {
    return { ended: await run(), out: lines.join('\n') };
  } finally {
    console.log = original;
  }
}

/**
 * The real decline path, driven end to end through `finish` rather than stood in for. The plan
 * holds one file in a throwaway directory, one hook script and the merge that registers it,
 * because the decline owes the person two things: nothing written, and the hook snippet it did
 * not merge.
 *
 * The paths are the real `~/.claude` ones — under `tests/preload.ts`'s sandbox `$HOME` — since
 * `declinedHookHelp` finds the merge by exactly that spelling. Nothing else in the suite plans a
 * hook (`DEFAULT_ANSWERS` answers `hooks: 'none'`), so the `rm` in each `finally` clears up only
 * what these tests could have caused: on a green run there is nothing there to remove. Other
 * suites do write the sandbox's `settings.json`, so it is restored to its bytes rather than
 * removed.
 */
describe('the decline path, through the seam that makes it drivable', () => {
  test('a no at the confirm writes nothing, and says what it did not write', async () => {
    const dir = await tempDir('pc-decline-seam-');
    const doc = join(dir, 'AGENTS.md');
    const plan = [newFile(doc, 'generated\n'), newFile(GUARD, '#!/bin/sh\n'), guardMerge()];
    const settings = await settingsNow();
    try {
      const { prompter, asked } = recordingPrompter([false, false]);
      const { ended, out } = await captured(() =>
        withTty(true, () => finish(parseCli(['setup']), plan, prompter)),
      );
      const help = declinedHookHelp(plan.map((c) => c.file)) ?? '';

      expect(ended).toBe('declined');
      expect(asked.map((a) => a.message)).toEqual([
        'Show the per-file diff first?',
        'Write these 3 file(s)?',
      ]);
      expect(out).toContain('This run would write:');
      expect(out).toContain(cancelMessage());
      expect(help).not.toBe('');
      expect(out).toContain(help);
      expect(existsSync(doc)).toBe(false);
      expect(existsSync(GUARD)).toBe(false);
      expect(await settingsNow()).toBe(settings);
    } finally {
      await cleanup(dir);
      await rm(HOOKS_DIR, { recursive: true, force: true });
      if (settings === null) await rm(SETTINGS, { force: true });
      else await writeFile(SETTINGS, settings);
    }
  });

  test('yes at the same confirm writes both — so the decline is a refusal, not an empty plan', async () => {
    const dir = await tempDir('pc-decline-seam-');
    const doc = join(dir, 'AGENTS.md');
    const plan = [newFile(doc, 'generated\n'), newFile(GUARD, '#!/bin/sh\n')];
    try {
      const { prompter } = recordingPrompter([false, true]);
      const { ended, out } = await captured(() =>
        withTty(true, () => finish(parseCli(['setup']), plan, prompter)),
      );

      expect(ended).toBe('written');
      expect(out).toContain('Wrote 2 file(s).');
      expect(out).not.toContain(cancelMessage());
      expect(existsSync(doc)).toBe(true);
      expect(existsSync(GUARD)).toBe(true);
    } finally {
      await cleanup(dir);
      await rm(HOOKS_DIR, { recursive: true, force: true });
    }
  });

  test('--yes reaches the confirm, so a no there still declines and still writes nothing', async () => {
    const dir = await tempDir('pc-decline-seam-');
    const doc = join(dir, 'AGENTS.md');
    const plan = [newFile(doc, 'generated\n')];
    try {
      const { prompter, asked } = recordingPrompter([false, false]);
      const { ended, out } = await captured(() =>
        withTty(true, () => finish(parseCli(['setup', '--yes']), plan, prompter)),
      );

      expect(ended).toBe('declined');
      expect(asked).toHaveLength(2);
      expect(out).toContain(cancelMessage());
      expect(out).not.toContain('Wrote 1 file(s).');
      expect(existsSync(doc)).toBe(false);
    } finally {
      await cleanup(dir);
    }
  });
});
