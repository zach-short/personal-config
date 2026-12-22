import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { claudeDir, claudeSettingsFile } from '../src/lib/paths.ts';
import type { PlannedFile } from '../src/lib/types.ts';
import { declinedHookHelp, renderHooks } from '../src/render/hooks.ts';
import { DEFAULT_ANSWERS, testContext } from './helpers.ts';

const UNRELATED: PlannedFile = {
  path: join(claudeDir(), 'CLAUDE.md'),
  contents: '# rules\n',
  label: 'a global rule',
  strategy: 'overwrite',
};

function hooksPlan(choice: string): Promise<PlannedFile[]> {
  return renderHooks(testContext({ ...DEFAULT_ANSWERS, hooks: choice }));
}

describe('a declined run hands over the hook snippet it did not merge', () => {
  test('a plan with no hooks in it prints nothing extra', () => {
    expect(declinedHookHelp([UNRELATED])).toBeNull();
    expect(declinedHookHelp([])).toBeNull();
  });

  test('the commit guard alone yields the PreToolUse entry and not the other', async () => {
    const help = declinedHookHelp([...(await hooksPlan('commit-guard')), UNRELATED]);
    expect(help).toContain('PreToolUse');
    expect(help).toContain('commit-guard.sh');
    expect(help).not.toContain('SessionStart');
  });

  test('the banner alone yields the SessionStart entry and not the other', async () => {
    const help = declinedHookHelp([...(await hooksPlan('banner')), UNRELATED]);
    expect(help).toContain('SessionStart');
    expect(help).toContain('session-banner.sh');
    expect(help).not.toContain('PreToolUse');
  });

  test('both yield both, as one "hooks" object that could be pasted whole', async () => {
    const help = declinedHookHelp(await hooksPlan('both'));
    expect(help).toContain('PreToolUse');
    expect(help).toContain('SessionStart');
    expect(help).toContain('"hooks": {');
  });

  test('it names the file to paste into', async () => {
    const help = declinedHookHelp(await hooksPlan('commit-guard'));
    expect(help).toContain('settings.json');
    expect(help).not.toContain(claudeSettingsFile());
  });

  test('it does not claim anything was written', async () => {
    const help = declinedHookHelp(await hooksPlan('both')) ?? '';
    expect(help).toContain('untouched');
    expect(help).toContain('when you accept a run');
    expect(help).not.toMatch(
      /\bwas written\b|\bwere written\b|\bwrote\b|\bhas been written\b/i,
    );
  });
});

describe('the merge the renderer plans is the merge this reads', () => {
  test.each([
    ['commit-guard', 'PreToolUse'],
    ['banner', 'SessionStart'],
    ['both', 'PreToolUse'],
  ])('answering hooks=%s produces a plan this recognises', async (choice, expected) => {
    const help = declinedHookHelp(await hooksPlan(choice));
    expect(help).not.toBeNull();
    expect(help).toContain(expected as string);
  });

  test('answering hooks=none produces a plan with nothing to hand over', async () => {
    expect(declinedHookHelp(await hooksPlan('none'))).toBeNull();
  });
});
