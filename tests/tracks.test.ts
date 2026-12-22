import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { planRepo } from '../src/commands/setup.ts';
import { runDoctorOn } from '../src/doctor/index.ts';
import { defaultsPrompter } from '../src/lib/ask.ts';
import { scanRepo } from '../src/lib/discover.ts';
import { readText } from '../src/lib/disk.ts';
import { contractHome, home, repoRoot } from '../src/lib/paths.ts';
import { readStamp } from '../src/lib/stamp.ts';
import { leftoverTokens } from '../src/lib/template.ts';
import type { Answers, PlannedFile, RepoPlan } from '../src/lib/types.ts';
import { commitPlan, resolvePlan } from '../src/lib/write-plan.ts';
import { targetAnswers } from '../src/render/context.ts';
import { renderAll } from '../src/render/index.ts';
import { standardVersion } from '../src/render/standard.ts';
import {
  cleanup,
  DEFAULT_ANSWERS,
  tempDir,
  testConfig,
  testContext,
  testRepoPlan,
  testScan,
} from './helpers.ts';

const EVERYTHING: Answers = {
  ...DEFAULT_ANSWERS,
  hooks: 'both',
  skills: 'all',
  docsMcp: 'Context7 MCP',
  modelRouting: 'delegate-or-stop',
  outputStyle: 'check-first',
  proofLine: '',
};

type Shape = {
  workKind: 'code' | 'non-code';
  configWeight: 'full' | 'light';
  usesGit: 'yes' | 'no';
};

const CODE_FULL_GIT: Shape = { workKind: 'code', configWeight: 'full', usesGit: 'yes' };
const CODE_FULL_NO_GIT: Shape = { workKind: 'code', configWeight: 'full', usesGit: 'no' };
const CODE_LIGHT: Shape = { workKind: 'code', configWeight: 'light', usesGit: 'yes' };
const NON_CODE_FULL: Shape = { workKind: 'non-code', configWeight: 'full', usesGit: 'yes' };
const NON_CODE_LIGHT: Shape = { workKind: 'non-code', configWeight: 'light', usesGit: 'no' };

function answersFor(shape: Shape, extra: Answers = {}): Answers {
  return { ...EVERYTHING, ...shape, ...extra };
}

function folderPlan(overrides: Partial<RepoPlan> = {}): RepoPlan {
  return testRepoPlan({
    scan: testScan({
      kind: 'folder',
      name: 'accounts',
      path: '/tmp/accounts',
      remoteOwner: null,
      languages: [],
      packageManager: null,
      hasCi: false,
    }),
    trackMode: 'n/a',
    ...overrides,
  });
}

async function render(
  shape: Shape,
  plan: RepoPlan,
  extra: Answers = {},
): Promise<PlannedFile[]> {
  return renderAll(testContext(answersFor(shape, extra), plan));
}

function names(files: PlannedFile[]): string[] {
  return files.map((f) => contractHome(f.path));
}

function text(files: PlannedFile[], suffix: string): string {
  return files.find((f) => f.path.endsWith(suffix))?.contents ?? '';
}

const LONG_STANDARD_MARK = '# Part 0 — Adapt protocol';
const SHORT_STANDARD_MARK = '# Working standard — short form';
const COMMIT_PARAGRAPH = '**Commits are the owner’s.**';

describe('§3.1 row 1 — code + full + git is the 0.3.0 output, byte for byte bar one skill', () => {
  const FULL = answersFor(CODE_FULL_GIT);
  const VARIANTS: Record<string, { answers: Answers; plan: RepoPlan }> = {
    tracked: { answers: FULL, plan: testRepoPlan({ archiveHome: '~/archive/example' }) },
    untracked: {
      answers: FULL,
      plan: testRepoPlan({
        trackMode: 'untracked',
        owned: false,
        scan: testScan({ remoteOwner: 'someone-else' }),
      }),
    },
    team: {
      answers: { ...FULL, mode: 'team', tracker: 'GitHub Issues' },
      plan: testRepoPlan({ scan: testScan({ languages: ['typescript', 'go'], hasCi: false }) }),
    },
  };

  function normalize(contents: string): string {
    return contents
      .replaceAll(home(), '~')
      .replace(/\*\*Standard version: \S+\*\*/, '**Standard version: ·**');
  }

  async function golden(): Promise<Record<string, string>> {
    const path = join(repoRoot(), 'tests', 'golden', 'full-track.json');
    return JSON.parse(await readText(path)) as Record<string, string>;
  }

  test('the snapshot is not empty', async () => {
    expect(Object.keys(await golden()).length).toBe(83);
  });

  for (const [variant, { answers, plan }] of Object.entries(VARIANTS)) {
    test(`the ${variant} variant renders the snapshot's files with the snapshot's bytes`, async () => {
      const expected = Object.fromEntries(
        Object.entries(await golden()).filter(([key]) => key.startsWith(`${variant} `)),
      );
      const files = await renderAll(testContext(answers, plan));
      const actual = Object.fromEntries(
        files.map((f) => [
          `${variant} ${contractHome(f.path)}`,
          createHash('sha256').update(normalize(f.contents)).digest('hex'),
        ]),
      );
      expect(actual).toEqual(expected);
    });
  }
});

describe('DIAL-5, DIAL-9, D10 — the short standard as a document', () => {
  test('DIAL-5: the source is at most 200 lines', async () => {
    const source = await readText(join(repoRoot(), 'standard', 'AGENT-PRACTICES.short.md'));
    expect(source.trimEnd().split('\n').length).toBeLessThanOrEqual(200);
  });

  test('both documents carry the version standard/VERSION declares', async () => {
    const declared = await standardVersion();
    for (const name of ['AGENT-PRACTICES.boilerplate.md', 'AGENT-PRACTICES.short.md']) {
      const doc = await readText(join(repoRoot(), 'standard', name));
      expect(doc.match(/\*\*Standard version: (\S+)\*\*/)?.[1], name).toBe(declared);
    }
  });

  test('rendered, it has no Part 0 and no token left for one', async () => {
    const files = await render(NON_CODE_FULL, testRepoPlan());
    const standard = text(files, 'docs/AGENT-PRACTICES.md');
    expect(standard).toContain(SHORT_STANDARD_MARK);
    expect(standard).not.toContain(LONG_STANDARD_MARK);
    expect(standard).not.toContain('Appendix A');
    expect(leftoverTokens(standard)).toEqual([]);
  });

  test('the twelve rules survive under their own numbers, each with a test', async () => {
    const standard = text(
      await render(NON_CODE_LIGHT, folderPlan()),
      'docs/AGENT-PRACTICES.md',
    );
    for (let n = 1; n <= 12; n += 1) expect(standard).toContain(`**R${n} — `);
    expect(standard.match(/\*Test:\*/g)?.length).toBe(12);
  });

  test('a light file and a full file stamp the same standard version', async () => {
    const version = await standardVersion();
    const light = testContext(answersFor(CODE_LIGHT), testRepoPlan());
    const full = testContext(answersFor(CODE_FULL_GIT), testRepoPlan());
    light.stamp = { ...light.stamp, standardVersion: version };
    full.stamp = { ...full.stamp, standardVersion: version };

    const lightStamp = readStamp(text(await renderAll(light), 'docs/AGENT-PRACTICES.md'));
    const fullStamp = readStamp(text(await renderAll(full), 'docs/AGENT-PRACTICES.md'));
    expect(lightStamp?.standardVersion).toBe(version);
    expect(fullStamp?.standardVersion).toBe(version);
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe('§3.1 row 2 — code + full + no git', () => {
  test('the 0.3.0 output minus the commit rules, on a folder', async () => {
    const scripts = testScan({
      kind: 'folder',
      name: 'scripts',
      path: '/tmp/scripts',
      remoteOwner: null,
    });
    const files = await render(CODE_FULL_NO_GIT, folderPlan({ scan: scripts }));
    const paths = names(files);

    expect(text(files, 'docs/AGENT-PRACTICES.md')).toContain(LONG_STANDARD_MARK);
    expect(paths).toContain('/tmp/scripts/CLAUDE.md');
    expect(paths).toContain('/tmp/scripts/PASSOFF.md');
    expect(paths).toContain('/tmp/scripts/PART0-PROMPT.md');
    expect(paths).toContain('~/.claude/rules/model-routing.md');
    expect(paths).toContain('~/.claude/rules/docs-lookup.md');
    expect(paths.filter((p) => p.includes('/skills/'))).toHaveLength(5);

    expect(paths).not.toContain('~/.claude/rules/commits.md');
    expect(text(files, 'CLAUDE.md')).not.toContain('Never run `git');
    expect(text(files, 'docs/AGENT-PRACTICES.md')).not.toContain(COMMIT_PARAGRAPH);
    expect(text(files, 'PART0-PROMPT.md')).toContain('Part 6');
    expect(text(files, 'PART0-PROMPT.md')).not.toContain('Never run `git');

    expect(paths.filter((p) => p.includes('/.git'))).toEqual([]);
    expect(files.find((f) => f.path.endsWith('CLAUDE.md'))?.label).toBe('router');
  });

  test('a git repo the person says they do not use as one still gets no ignore entries', async () => {
    const files = await render(CODE_FULL_NO_GIT, testRepoPlan());
    expect(names(files)).not.toContain('/tmp/example/.gitignore');
    expect(names(files)).not.toContain('~/.claude/rules/commits.md');
  });
});

describe('§3.1 row 3 — code + light: D6 minus what D16 gave back', () => {
  test('violates the full track: no model-routing.md, two skills, the gate alone, no board, no Part 0', async () => {
    const files = await render(CODE_LIGHT, testRepoPlan());
    const paths = names(files);

    expect(paths).not.toContain('~/.claude/rules/model-routing.md');
    expect(paths.filter((p) => p.includes('/skills/')).sort()).toEqual([
      '/tmp/example/.claude/skills/close-out/SKILL.md',
      '/tmp/example/.claude/skills/handoff/SKILL.md',
    ]);
    expect(paths.filter((p) => p.includes('/hooks/'))).toEqual([
      '~/.claude/hooks/personal-config/completion-gate.sh',
    ]);
    const settings = JSON.parse(text(files, 'settings.json')) as {
      hooks: Record<string, unknown>;
    };
    expect(Object.keys(settings.hooks)).toEqual(['Stop']);
    expect(paths).not.toContain('/tmp/example/PASSOFF.md');
    expect(paths).not.toContain('/tmp/example/PART0-PROMPT.md');
    expect(text(files, 'docs/AGENT-PRACTICES.md')).toContain(SHORT_STANDARD_MARK);
    expect(text(files, 'docs/AGENT-PRACTICES.md')).not.toContain('## What is next');
  });

  test('passes: what a light code repo keeps — its git rule, its docs rule, its code standard', async () => {
    const files = await render(CODE_LIGHT, testRepoPlan());
    const paths = names(files);

    expect(paths).toContain('~/.claude/rules/commits.md');
    expect(paths).toContain('~/.claude/rules/docs-lookup.md');
    expect(paths).toContain('/tmp/example/docs/conventions-typescript.md');
    expect(text(files, 'CLAUDE.md')).toContain(
      '`docs/conventions-typescript.md` for typescript',
    );
    expect(text(files, 'CLAUDE.md')).toContain('## What proves work here is sound');
    expect(text(files, 'HANDOFF.md')).toContain('What proves work here is sound');
    expect(text(files, 'docs/AGENT-PRACTICES.md')).toContain('## If this work is in git');
    expect(text(files, 'docs/AGENT-PRACTICES.md')).toContain(COMMIT_PARAGRAPH);
  });

  test('the record says there is no board, so the banner and doctor do not look for one', async () => {
    const files = await render(CODE_LIGHT, testRepoPlan());
    const config = JSON.parse(text(files, '.personal-config.json')) as Record<string, string>;
    expect(config.boardFile).toBe('');
    expect(config.ledgerFile).toBe('HANDOFF.md');
    expect(config.workProfile).toBe('ledger');
    expect(text(files, '.gitignore')).toBe(
      '/.personal-config.json\n/.claude/skills/close-out/\n/.claude/skills/handoff/\n',
    );
  });

  test('untracked and light, the exclude file names no board either', async () => {
    const files = await render(
      CODE_LIGHT,
      testRepoPlan({
        trackMode: 'untracked',
        owned: false,
        scan: testScan({ remoteOwner: 'x' }),
      }),
    );
    const lines = text(files, join('.git', 'info', 'exclude'))
      .split('\n')
      .filter(Boolean);
    expect(lines).toEqual([
      '/.personal-config.json',
      '/.claude/skills/close-out/',
      '/.claude/skills/handoff/',
      '/HANDOFF.md',
      '/CLAUDE.local.md',
      '/AGENT-PRACTICES.local.md',
    ]);
    expect(text(files, 'CLAUDE.local.md')).toContain('## Precedence');
  });
});

describe('§3.1 row 4 — non-code, whatever the weight and whatever git says', () => {
  const REPO_WITH_MARKERS = testRepoPlan({ scan: testScan({ languages: ['typescript'] }) });

  test('violates the full track: no commits.md, no docs-lookup.md, no code standard, no code note', async () => {
    const files = await render(NON_CODE_FULL, REPO_WITH_MARKERS);
    const paths = names(files);

    expect(paths).not.toContain('~/.claude/rules/commits.md');
    expect(paths).not.toContain('~/.claude/rules/docs-lookup.md');
    expect(paths.filter((p) => p.includes('conventions-'))).toEqual([]);
    expect(text(files, 'CLAUDE.md')).not.toContain('code standard');
    expect(text(files, 'CLAUDE.md')).not.toContain('Detected');
    expect(text(files, 'docs/AGENT-PRACTICES.md')).toContain(SHORT_STANDARD_MARK);
  });

  test('passes: non-code + full is served — the board, four skills, model routing, the git section', async () => {
    const files = await render(NON_CODE_FULL, REPO_WITH_MARKERS);
    const paths = names(files);

    expect(paths).toContain('/tmp/example/PASSOFF.md');
    const skills = paths.filter((p) => p.includes('/skills/'));
    expect(skills.filter((p) => !p.includes('/skills/write-doc/'))).toHaveLength(4);
    expect(skills.filter((p) => p.includes('/skills/write-doc/'))).toHaveLength(3);
    expect(paths).toContain('~/.claude/rules/model-routing.md');
    const standard = text(files, 'docs/AGENT-PRACTICES.md');
    expect(standard).toContain('## What is next — `PASSOFF.md`');
    expect(standard).toContain('## If this work is in git');
    expect(standard).toContain(COMMIT_PARAGRAPH);
    expect(text(files, 'HANDOFF.md')).toContain('`PASSOFF.md` (what is next), then your item');
    expect(paths).toContain('/tmp/example/passoff/1-first-task.md');
  });

  test('non-code + light on a folder: the smallest setup there is', async () => {
    const files = await render(NON_CODE_LIGHT, folderPlan());
    const paths = names(files);

    expect(paths.sort()).toEqual(
      [
        '/tmp/accounts/.claude/skills/close-out/SKILL.md',
        '/tmp/accounts/.claude/skills/handoff/SKILL.md',
        '/tmp/accounts/.personal-config.json',
        '/tmp/accounts/CLAUDE.md',
        '/tmp/accounts/HANDOFF.md',
        '/tmp/accounts/docs/AGENT-PRACTICES.md',
        '~/.claude/hooks/personal-config/completion-gate.sh',
        '~/.claude/hooks/personal-config/delete-guard.sh',
        '~/.claude/rules/language-style.md',
        '~/.claude/settings.json',
        '~/.claude/skills/write-doc/SKILL.md',
        '~/.claude/skills/write-doc/check.sh',
        '~/.claude/skills/write-doc/style.md',
        '~/.config/personal-config/config.json',
      ].sort(),
    );

    const standard = text(files, 'docs/AGENT-PRACTICES.md');
    expect(standard).not.toContain('## What is next');
    expect(standard).not.toContain('## If this work is in git');
    expect(standard).not.toContain('`git');
    expect(standard).toContain('## Preferences');
    expect(standard).toContain('never pick silently');
    expect(standard).toContain('**No drive-by fixes.**');
    expect(standard).toContain('**The owner is interactive.**');
    expect(standard).toContain('`Default Model`');
  });

  test('a folders answer renders as a ledger on the short track, and the record says so', async () => {
    const files = await render(NON_CODE_LIGHT, folderPlan({ workProfile: 'folders' }));
    const paths = names(files);
    expect(paths).toContain('/tmp/accounts/HANDOFF.md');
    expect(paths.filter((p) => p.includes('incomplete'))).toEqual([]);
    const config = JSON.parse(text(files, '.personal-config.json')) as Record<string, string>;
    expect(config.workProfile).toBe('ledger');
    expect(config.ledgerFile).toBe('HANDOFF.md');
  });

  test('the same folders answer still renders Profile P on the full track', async () => {
    const files = await render(CODE_FULL_GIT, testRepoPlan({ workProfile: 'folders' }));
    expect(names(files)).toContain('/tmp/example/docs/incomplete/README.md');
    expect(names(files)).not.toContain('/tmp/example/HANDOFF.md');
  });
});

describe('D7 — the proof line reaches the plan, the record and every document', () => {
  const LINE = 'the reconciliation balances to the bank statement';

  test('planRepo carries what the discover phase was told', async () => {
    const scan = testScan({
      kind: 'folder',
      name: 'accounts',
      path: '/tmp/accounts',
      remoteOwner: null,
    });
    const answers: Answers = { ...DEFAULT_ANSWERS, usesGit: 'no' };
    const prompter = defaultsPrompter({ 'proof-line': `  ${LINE} ` });
    const plan = await planRepo(scan, null, answers, testConfig(), prompter);
    expect(plan.proofLine).toBe(LINE);
    expect(answers.proofLine).toBeUndefined();
  });

  test('targetAnswers lays the plan’s line over the shared answers, and nothing over no plan', () => {
    const shared: Answers = { commitPolicy: 'print-blocks' };
    expect(targetAnswers(shared, folderPlan({ proofLine: LINE }))).toEqual({
      ...shared,
      proofLine: LINE,
      offLimits: '',
    });
    expect(targetAnswers(shared, null)).toBe(shared);
  });

  test('written, it is in the standard, the router, the ledger and the saved answers', async () => {
    const files = await render(NON_CODE_LIGHT, folderPlan(), { proofLine: LINE });
    expect(text(files, 'docs/AGENT-PRACTICES.md')).toContain(`> ${LINE}`);
    expect(text(files, 'CLAUDE.md')).toContain(`> ${LINE}`);
    expect(text(files, 'HANDOFF.md')).toContain(`| What proves work here is sound | ${LINE} |`);
    const config = JSON.parse(text(files, '.personal-config.json')) as { answers: Answers };
    expect(config.answers.proofLine).toBe(LINE);
  });

  test('empty, every document says it is not yet written rather than leaving a hole', async () => {
    const files = await render(NON_CODE_LIGHT, folderPlan(), { proofLine: '' });
    expect(text(files, 'docs/AGENT-PRACTICES.md')).toContain('not yet written');
    expect(text(files, 'CLAUDE.md')).toContain('Not yet written');
    expect(text(files, 'HANDOFF.md')).toContain('not yet written');
    expect(leftoverTokens(text(files, 'CLAUDE.md'))).toEqual([]);
    expect(leftoverTokens(text(files, 'HANDOFF.md'))).toEqual([]);
  });

  test('on the full track it rides into the Part 0 prompt beside the gates, and only when written', async () => {
    const written = await render(CODE_FULL_GIT, testRepoPlan(), { proofLine: LINE });
    expect(text(written, 'PART0-PROMPT.md')).toContain(`"${LINE}"`);
    const empty = await render(CODE_FULL_GIT, testRepoPlan(), { proofLine: '' });
    expect(text(empty, 'PART0-PROMPT.md')).not.toContain('proof line');
  });
});

describe('doctor against a generated light target', () => {
  async function generate(dir: string) {
    const scan = await scanRepo(dir, 'folder');
    const answers = answersFor(NON_CODE_LIGHT, {
      proofLine: 'the totals agree with the source table',
    });
    const ctx = testContext(answers, folderPlan({ scan }));
    ctx.stamp = { ...ctx.stamp, standardVersion: await standardVersion() };
    const files = (await renderAll(ctx)).filter((f) => f.path.startsWith(dir));
    await commitPlan(await resolvePlan(files));
    return ctx;
  }

  test('passes: no findings, and the standard on disk carries standard/VERSION', async () => {
    const dir = await tempDir('pc-light-');
    try {
      const ctx = await generate(dir);
      const report = await runDoctorOn(dir, {
        standardVersion: ctx.stamp.standardVersion,
        config: ctx.config,
      });
      const described = report.findings.map(
        (f) => `${f.file}:${f.line} ${f.rule} — ${f.message}`,
      );
      expect(described).toEqual([]);
      expect(report.checked).toBe(5);

      const onDisk = readStamp(await readText(join(dir, 'docs', 'AGENT-PRACTICES.md')));
      expect(onDisk?.standardVersion).toBe(await standardVersion());
    } finally {
      await cleanup(dir);
    }
  });

  test('violates: a standard version behind, or an answer that moves a byte, is drift on every stamped light file', async () => {
    const dir = await tempDir('pc-light-');
    try {
      const ctx = await generate(dir);
      const documents = [
        join(dir, 'CLAUDE.md'),
        join(dir, 'HANDOFF.md'),
        join(dir, 'docs', 'AGENT-PRACTICES.md'),
      ];
      const skills = ['close-out', 'handoff'].map((name) =>
        join(dir, '.claude', 'skills', name, 'SKILL.md'),
      );
      const every = [...documents, ...skills].sort();
      const drift = (findings: { rule: string; file: string; message: string }[]) =>
        findings.filter((f) => f.rule === 'stamp-drift');

      const behind = drift(
        (await runDoctorOn(dir, { standardVersion: '9.9.9', config: ctx.config })).findings,
      );
      expect(behind.map((f) => f.file).sort()).toEqual(every);
      for (const f of behind) expect(f.message).toContain('behind v9.9.9');

      const moved = drift(
        (
          await runDoctorOn(dir, {
            standardVersion: ctx.stamp.standardVersion,
            config: {
              ...ctx.config,
              answers: { ...ctx.config.answers, proofLine: 'the ledger balances' },
            },
          })
        ).findings,
      );
      const compared = documents.filter((path) => !path.endsWith('HANDOFF.md'));
      expect(moved.map((f) => f.file).sort()).toEqual(compared.sort());
      for (const f of moved) expect(f.message).toContain('so a re-run leaves it alone');
    } finally {
      await cleanup(dir);
    }
  });

  test('passes: a config hash moved by a package default the repo never saved is not drift', async () => {
    const dir = await tempDir('pc-light-');
    try {
      const ctx = await generate(dir);
      const config = {
        ...ctx.config,
        models: { ...ctx.config.models, light: 'Another Model' },
      };
      const report = await runDoctorOn(dir, {
        standardVersion: ctx.stamp.standardVersion,
        config,
      });
      expect(report.findings.filter((f) => f.rule === 'stamp-drift')).toEqual([]);
    } finally {
      await cleanup(dir);
    }
  });
});
