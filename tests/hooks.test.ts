import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmod, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { exists, readText, writeText } from '../src/lib/disk.ts';
import { claudeHooksDir, claudeSettingsFile } from '../src/lib/paths.ts';
import type { Answers } from '../src/lib/types.ts';
import { commitPlan, resolvePlan, willWrite } from '../src/lib/write-plan.ts';
import { renderHooks } from '../src/render/hooks.ts';
import { cleanup, DEFAULT_ANSWERS, tempDir, testContext } from './helpers.ts';

const HOOKS = join(import.meta.dir, '..', 'templates', 'hooks');

async function guard(toolInput: Record<string, unknown>): Promise<number> {
  const proc = Bun.spawn(['bash', join(HOOKS, 'commit-guard.sh')], {
    stdin: new TextEncoder().encode(
      JSON.stringify({ tool_name: 'Bash', tool_input: toolInput }),
    ),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return proc.exited;
}

const MERGE_DIGEST = 'ebd3bb83a2acd6fcb35784caed6de9032b62957705f9ca9850301db4f5e4cfaa';

const BLOCKED = 2;
const ALLOWED = 0;

describe('the commit guard blocks what it claims to', () => {
  const blocked: Array<[string, string]> = [
    ['a bare commit', 'git commit -m x'],
    ['a push', 'git push origin main'],
    ['a commit behind a global option that takes an argument', 'git -C . commit -m x'],
    ['a commit behind -c', 'git -c user.name=x commit -m y'],
    ['staging everything', 'git add -A'],
    ['staging everything, in a flag cluster', 'git add -Av'],
    ['staging everything by long flag', 'git add --all'],
    ['staging the whole directory', 'git add .'],
    ['a commit after another command', 'ls && git commit -m x'],
    ['a commit on a second line', 'echo hi\ngit push'],
    ['a commit inside a shell wrapper', 'sh -c "git commit -m x"'],
    ['a commit with the binary spelled out', '/usr/bin/git commit -m x'],
  ];

  for (const [what, command] of blocked) {
    test(`violates: ${what}`, async () => {
      expect(await guard({ command })).toBe(BLOCKED);
    });
  }
});

describe('the commit guard lets through what writes nothing', () => {
  const allowed: Array<[string, Record<string, unknown>]> = [
    [
      'a command whose description mentions a commit',
      { command: 'ls -la', description: 'look before we git commit' },
    ],
    ['a search for the phrase', { command: 'grep "git commit" PASSOFF.md' }],
    ['printing the phrase', { command: 'echo "git commit"' }],
    ['the status call the ritual starts with', { command: 'git status --short' }],
    ['staging named files', { command: 'git add src/x.ts tests/x.test.ts' }],
    ['reading the log', { command: 'git log --oneline -5' }],
    ['a tool call with no command at all', { file_path: '/tmp/x' }],
  ];

  for (const [what, toolInput] of allowed) {
    test(`passes: ${what}`, async () => {
      expect(await guard(toolInput)).toBe(ALLOWED);
    });
  }
});

async function banner(board: string | null): Promise<string> {
  const dir = await tempDir();
  try {
    await Bun.write(
      join(dir, '.personal-config.json'),
      `${JSON.stringify({ ledgerFile: 'HANDOFF.md', boardFile: 'PASSOFF.md' })}\n`,
    );
    await Bun.write(join(dir, 'HANDOFF.md'), '# H\n');
    if (board !== null) await Bun.write(join(dir, 'PASSOFF.md'), board);

    const proc = Bun.spawn(['bash', join(HOOKS, 'session-banner.sh')], {
      cwd: dir,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const out = await new Response(proc.stdout).text();
    await proc.exited;
    return out;
  } finally {
    await cleanup(dir);
  }
}

const HEADER = [
  '| # | Task | Status | Model | Lane | Waits on | Files it owns |',
  '|---|------|--------|-------|------|----------|---------------|',
].join('\n');

const VOCABULARY =
  'Status vocabulary, and no other words: `OPEN` · `IN FLIGHT` · `DONE — HANDOFF n` · `HELD`.';

describe('the session banner announces a board row', () => {
  test('violates the old behaviour: the vocabulary sentence is never the open item', async () => {
    const out = await banner(
      `${VOCABULARY}\n\n${HEADER}\n| 1 | Ship it | \`OPEN\` | D | A | — | — |\n`,
    );
    expect(out).not.toContain('Status vocabulary');
    expect(out).toContain('Next open: 1 · Ship it');
  });

  test('passes: a board whose first row is DONE announces the first OPEN one', async () => {
    const rows = [
      '| 1 | Done thing | `DONE — HANDOFF 2` | D | A | — | — |',
      '| 2 | Open thing | `OPEN` | D | A | — | — |',
    ].join('\n');
    const out = await banner(`${VOCABULARY}\n\n${HEADER}\n${rows}\n`);
    expect(out).toContain('Next open: 2 · Open thing');
    expect(out).not.toContain('Done thing');
  });

  test('passes: a board with no open rows says so', async () => {
    const out = await banner(
      `${VOCABULARY}\n\n${HEADER}\n| 1 | Done thing | \`DONE — HANDOFF 2\` | D | A | — | — |\n`,
    );
    expect(out).toContain('Next open: none');
  });

  test('passes: a repo with no board file at all prints only the ledger line', async () => {
    const out = await banner(null);
    expect(out).toContain('HANDOFF.md: what is true here');
    expect(out).not.toContain('PASSOFF.md');
    expect(out).not.toContain('Next open');
  });

  test('violates the old behaviour: no line orders a full read', async () => {
    const out = await banner(
      `${HEADER}\n| 1 | Ship it | \`OPEN\` | D | A | — | \`a/b.ts\` |\n`,
    );
    expect(out.toLowerCase()).not.toContain('in full');
    expect(out.toLowerCase()).not.toContain('read first');
    expect(out).not.toContain('a/b.ts');
  });

  test('passes: the banner prints at most three lines', async () => {
    const out = await banner(`${HEADER}\n| 1 | Ship it | \`OPEN\` | D | A | — | — |\n`);
    expect(out.trimEnd().split('\n').length).toBeLessThanOrEqual(3);
  });
});

/**
 * Everything above spawns `['bash', <template>]`, which is why the suite was green for a year
 * while no installed hook had ever fired: `bash <path>` never reads the executable bit, and
 * `settings.json` invokes two of the three by **bare path**, which does. These drive the real
 * pipeline — `renderHooks` → `resolvePlan` → `commitPlan` — and then run what it wrote the way
 * the harness runs it.
 *
 * This is the one file in the suite that writes into the sandbox `$HOME`, and it puts back what
 * it found: `tests/decline-seam.test.ts` asserts these exact paths are absent after a decline,
 * and would fail on leftovers from here whenever the runner ordered it second.
 */
const INSTALLED = join(claudeHooksDir(), 'commit-guard.sh');

async function modeOf(path: string): Promise<number> {
  return (await stat(path)).mode & 0o777;
}

async function installScripts(): Promise<string[]> {
  const files = await renderHooks(testContext({ ...DEFAULT_ANSWERS, hooks: 'both' }));
  const scripts = files.filter((f) => f.path.endsWith('.sh'));
  await commitPlan(await resolvePlan(scripts));
  return scripts.map((f) => f.path);
}

async function runByBarePath(path: string, payload: unknown): Promise<number> {
  const proc = Bun.spawn([path], {
    stdin: new TextEncoder().encode(JSON.stringify(payload)),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return proc.exited;
}

async function clearInstalled(): Promise<void> {
  await rm(claudeHooksDir(), { recursive: true, force: true });
}

describe('a hook a run installs actually runs', () => {
  /**
   * The test that would have caught the bug. Before the fix the scripts landed 0644 and this
   * threw `EACCES` from `posix_spawn` rather than returning an exit code at all — measured
   * 2026-09-18, alongside exit 126 for the same file run through a shell.
   */
  test('violates the old behaviour: the written commit guard blocks by bare path', async () => {
    try {
      const paths = await installScripts();
      expect(paths).toContain(INSTALLED);
      for (const path of paths) expect(await modeOf(path)).toBe(0o755);

      const blocked = await runByBarePath(INSTALLED, {
        tool_name: 'Bash',
        tool_input: { command: 'git commit -m x' },
      });
      expect(blocked).toBe(BLOCKED);

      const allowed = await runByBarePath(INSTALLED, {
        tool_name: 'Bash',
        tool_input: { command: 'git status --short' },
      });
      expect(allowed).toBe(ALLOWED);
    } finally {
      await clearInstalled();
    }
  });

  test('violates the old behaviour: a re-run repairs a hook installed 0644', async () => {
    try {
      await installScripts();
      await chmod(INSTALLED, 0o644);
      await expect(
        runByBarePath(INSTALLED, { tool_name: 'Bash', tool_input: { command: 'git push' } }),
      ).rejects.toThrow();

      const files = await renderHooks(testContext({ ...DEFAULT_ANSWERS, hooks: 'both' }));
      const changes = await resolvePlan(files.filter((f) => f.path.endsWith('.sh')));
      const guard = changes.find((c) => c.file.path === INSTALLED);
      expect(guard?.before).toBe(guard?.after ?? '');
      expect(guard && willWrite(guard)).toBe(true);

      expect((await commitPlan(changes)).written).toContain(INSTALLED);
      expect(await modeOf(INSTALLED)).toBe(0o755);
      expect(
        await runByBarePath(INSTALLED, {
          tool_name: 'Bash',
          tool_input: { command: 'git push' },
        }),
      ).toBe(BLOCKED);
    } finally {
      await clearInstalled();
    }
  });

  test('passes: a second run over a good install writes nothing at all', async () => {
    try {
      await installScripts();
      const files = await renderHooks(testContext({ ...DEFAULT_ANSWERS, hooks: 'both' }));
      const changes = await resolvePlan(files.filter((f) => f.path.endsWith('.sh')));

      expect(changes.filter(willWrite)).toEqual([]);
      expect((await commitPlan(changes)).written).toEqual([]);
    } finally {
      await clearInstalled();
    }
  });
});

async function plannedScripts(answers: Answers): Promise<string[]> {
  const files = await renderHooks(testContext(answers));
  return files.filter((f) => f.path.endsWith('.sh')).map((f) => basename(f.path));
}

async function mergedEvents(answers: Answers): Promise<string[]> {
  const files = await renderHooks(testContext(answers));
  const merge = files.find((f) => f.strategy === 'merge-json');
  const body = JSON.parse(merge?.contents ?? '{}') as { hooks?: Record<string, unknown> };
  return Object.keys(body.hooks ?? {}).sort();
}

describe('a run that keeps nothing in git installs no commit guard', () => {
  test('violates the old behaviour: usesGit no drops the guard and keeps the gate', async () => {
    const scripts = await plannedScripts({
      ...DEFAULT_ANSWERS,
      hooks: 'commit-guard',
      usesGit: 'no',
    });
    expect(scripts).not.toContain('commit-guard.sh');
    expect(scripts).toContain('completion-gate.sh');
  });

  test('violates the old behaviour: `both` under usesGit no keeps the banner', async () => {
    const scripts = await plannedScripts({ ...DEFAULT_ANSWERS, hooks: 'both', usesGit: 'no' });
    expect(scripts.sort()).toEqual(['completion-gate.sh', 'session-banner.sh']);
  });

  test('violates the old behaviour: the settings merge gets no PreToolUse entry', async () => {
    const events = await mergedEvents({
      ...DEFAULT_ANSWERS,
      hooks: 'commit-guard',
      usesGit: 'no',
    });
    expect(events).toEqual(['Stop']);
  });

  test('passes: hooks none is still none on a no-git run', async () => {
    const files = await renderHooks(
      testContext({ ...DEFAULT_ANSWERS, hooks: 'none', usesGit: 'no' }),
    );
    expect(files).toEqual([]);
  });

  test('passes: usesGit yes still plans the commit guard', async () => {
    const scripts = await plannedScripts({
      ...DEFAULT_ANSWERS,
      hooks: 'commit-guard',
      usesGit: 'yes',
    });
    expect(scripts.sort()).toEqual(['commit-guard.sh', 'completion-gate.sh']);
    expect(
      await mergedEvents({ ...DEFAULT_ANSWERS, hooks: 'commit-guard', usesGit: 'yes' }),
    ).toEqual(['PreToolUse', 'Stop']);
  });

  test('passes: a profile with no usesGit answer at all still plans the guard', async () => {
    const scripts = await plannedScripts({ ...DEFAULT_ANSWERS, hooks: 'commit-guard' });
    expect(scripts.sort()).toEqual(['commit-guard.sh', 'completion-gate.sh']);
  });
});

describe('non-code work gets a delete guard where a repo gets the commit guard', () => {
  test('violates the old behaviour: non-code plans the delete guard and the gate', async () => {
    const answers: Answers = {
      ...DEFAULT_ANSWERS,
      hooks: 'commit-guard',
      workKind: 'non-code',
      usesGit: 'no',
    };
    expect((await plannedScripts(answers)).sort()).toEqual([
      'completion-gate.sh',
      'delete-guard.sh',
    ]);
    expect(await mergedEvents(answers)).toEqual(['PreToolUse', 'Stop']);
  });

  test('violates the old behaviour: the lighter setup gets it too', async () => {
    const scripts = await plannedScripts({
      ...DEFAULT_ANSWERS,
      hooks: 'commit-guard',
      workKind: 'non-code',
      usesGit: 'no',
      configWeight: 'light',
    });
    expect(scripts.sort()).toEqual(['completion-gate.sh', 'delete-guard.sh']);
  });

  test('violates the old behaviour: a non-coder who also keeps repos gets both', async () => {
    const scripts = await plannedScripts({
      ...DEFAULT_ANSWERS,
      hooks: 'both',
      workKind: 'non-code',
      usesGit: 'yes',
    });
    expect(scripts.sort()).toEqual([
      'commit-guard.sh',
      'completion-gate.sh',
      'delete-guard.sh',
      'session-banner.sh',
    ]);
  });

  test('passes: code work gets no delete guard, on either weight', async () => {
    const full = await plannedScripts({ ...DEFAULT_ANSWERS, hooks: 'both' });
    expect(full).not.toContain('delete-guard.sh');
    const light = await plannedScripts({
      ...DEFAULT_ANSWERS,
      hooks: 'both',
      configWeight: 'light',
    });
    expect(light).not.toContain('delete-guard.sh');
  });

  test('passes: hooks none is still none for non-code work', async () => {
    const files = await renderHooks(
      testContext({ ...DEFAULT_ANSWERS, hooks: 'none', workKind: 'non-code', usesGit: 'no' }),
    );
    expect(files).toEqual([]);
  });

  test('passes: the banner alone installs no guard of either kind', async () => {
    const scripts = await plannedScripts({
      ...DEFAULT_ANSWERS,
      hooks: 'banner',
      workKind: 'non-code',
      usesGit: 'no',
    });
    expect(scripts.sort()).toEqual(['completion-gate.sh', 'session-banner.sh']);
  });
});

/**
 * Why `gateCommand()` still returns `bash "<path>"` now that the bit is guaranteed. The entry
 * is merged into `settings.json`, and `mergeArrays` de-duplicates by exact JSON — so changing
 * the command string would not replace the installed entry, it would sit beside it and the gate
 * would fire twice for everyone who already ran `setup`. What this pins is the property, not
 * the spelling: whatever the renderer emits has to re-merge into itself as a no-op.
 */
describe('the settings merge is idempotent against what a previous run wrote', () => {
  test('passes: re-merging the planned hooks adds no second entry', async () => {
    const previous = (await exists(claudeSettingsFile()))
      ? await readText(claudeSettingsFile())
      : null;
    try {
      const [merge] = (
        await renderHooks(testContext({ ...DEFAULT_ANSWERS, hooks: 'both' }))
      ).filter((f) => f.strategy === 'merge-json');
      expect(merge).toBeDefined();

      await writeText(claudeSettingsFile(), (merge as NonNullable<typeof merge>).contents);
      const [change] = await resolvePlan([merge as NonNullable<typeof merge>]);
      const after = JSON.parse(change?.after ?? '{}') as {
        hooks: Record<string, unknown[]>;
      };

      for (const [event, entries] of Object.entries(after.hooks)) {
        expect([event, entries.length]).toEqual([event, 1]);
      }
      expect(change?.before).toBe(change?.after ?? '');
    } finally {
      if (previous === null) await rm(claudeSettingsFile(), { force: true });
      else await writeText(claudeSettingsFile(), previous);
    }
  });

  test('passes: two Bash guards re-merge into themselves, adding no third entry', async () => {
    const previous = (await exists(claudeSettingsFile()))
      ? await readText(claudeSettingsFile())
      : null;
    try {
      const [merge] = (
        await renderHooks(
          testContext({ ...DEFAULT_ANSWERS, hooks: 'both', workKind: 'non-code' }),
        )
      ).filter((f) => f.strategy === 'merge-json');
      expect(merge).toBeDefined();

      await writeText(claudeSettingsFile(), (merge as NonNullable<typeof merge>).contents);
      const [change] = await resolvePlan([merge as NonNullable<typeof merge>]);
      const after = JSON.parse(change?.after ?? '{}') as { hooks: Record<string, unknown[]> };

      expect(after.hooks.PreToolUse?.length).toBe(2);
      expect(change?.before).toBe(change?.after ?? '');
    } finally {
      if (previous === null) await rm(claudeSettingsFile(), { force: true });
      else await writeText(claudeSettingsFile(), previous);
    }
  });
});

describe('the catalog left the merged entries unchanged (BD-2)', () => {
  test('passes: every combination merges the bytes it merged before the catalog', async () => {
    const lines: string[] = [];
    for (const combination of combinations()) {
      const answers: Answers = {
        ...DEFAULT_ANSWERS,
        ...combination,
        writeDoc: 'yes',
        skills: 'all',
      };
      const merge = (await renderHooks(testContext(answers))).find(
        (f) => f.strategy === 'merge-json',
      );
      lines.push(merge?.contents ?? '-');
    }
    const home = dirname(dirname(dirname(claudeHooksDir())));
    const body = lines.join('\0').replaceAll(home, '<HOME>');
    const digest = createHash('sha256').update(body).digest('hex');
    expect(digest).toBe(MERGE_DIGEST);
  });
});

function combinations(): Answers[] {
  const axes: [string, string[]][] = [
    ['hooks', ['none', 'commit-guard', 'banner', 'both']],
    ['workKind', ['code', 'non-code']],
    ['usesGit', ['yes', 'no']],
    ['configWeight', ['full', 'light']],
    ['outputStyle', ['check-first', 'proactive']],
    ['writeDocCheck', ['skill', 'every']],
  ];
  return axes.reduce<Answers[]>(
    (sets, [key, values]) =>
      sets.flatMap((set) => values.map((value) => ({ ...set, [key]: value }))),
    [{}],
  );
}
