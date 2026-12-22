import { describe, expect, test } from 'bun:test';
import { parseCli } from '../src/lib/args.ts';
import { defaultsPrompter } from '../src/lib/ask.ts';
import { loadConfig } from '../src/lib/config.ts';
import { STORED_PROFILE_DEFAULTS } from '../src/lib/stored-profile-defaults.ts';
import type { Answers, Question } from '../src/lib/types.ts';
import { targetList } from '../src/lib/ui.ts';
import { defaultFor } from '../src/phases/run.ts';
import { questionsFor } from '../src/questions/index.ts';
import { renderAll } from '../src/render/index.ts';
import {
  cleanup,
  DEFAULT_ANSWERS,
  tempDir,
  testConfig,
  testContext,
  testScan,
} from './helpers.ts';

const ADDED_KEYS = ['workKind', 'configWeight', 'usesGit', 'outputStyle'] as const;

function youQuestion(id: string): Question {
  const question = questionsFor('you').find((q) => q.id === id);
  if (!question) throw new Error(`the you phase has no question "${id}"`);
  return question;
}

describe('DIAL-7 — a stored profile that predates the track questions', () => {
  test('reads as the behaviour at 0.2.6: code, full, git, check first', async () => {
    const config = await loadConfig(parseCli(['setup']), null);
    for (const key of ADDED_KEYS) expect(config.answers[key]).toBeUndefined();

    const answers: Answers = { ...config.answers };
    const prompter = defaultsPrompter();
    for (const key of ADDED_KEYS) {
      const question = questionsFor('you').find((q) => q.configKey === key);
      if (!question) throw new Error(`no question writes ${key}`);
      answers[key] = await prompter.ask(question, defaultFor(question, answers, config));
    }

    expect(answers).toMatchObject({
      workKind: 'code',
      configWeight: 'full',
      usesGit: 'yes',
      outputStyle: 'check-first',
    });
  });

  test('the explicit reading beats the question’s own recommended option', async () => {
    const config = testConfig();
    const workKind = youQuestion('work-kind');
    const flipped: Question = {
      ...workKind,
      options: (workKind.options ?? []).map((option) => ({
        ...option,
        recommended: option.value !== 'code',
      })),
    };

    expect(flipped.options?.find((o) => o.recommended)?.value).toBe('non-code');
    expect(defaultFor(flipped, {}, config)).toBe('code');
    expect(defaultFor(flipped, { workKind: 'non-code' }, config)).toBe('non-code');
  });

  test('every key the track work added names its reading, and no other key is claimed', () => {
    expect(Object.keys(STORED_PROFILE_DEFAULTS).sort()).toEqual([...ADDED_KEYS].sort());
    expect(STORED_PROFILE_DEFAULTS.proofLine).toBeUndefined();
  });
});

describe('the no-change promise', () => {
  test('the five new answers change no rendered byte but the answers record', async () => {
    const dir = await tempDir();
    try {
      const before = await renderAll(testContext({ ...DEFAULT_ANSWERS }));
      const after = await renderAll(
        testContext({
          ...DEFAULT_ANSWERS,
          workKind: 'code',
          configWeight: 'full',
          usesGit: 'yes',
          outputStyle: 'check-first',
          proofLine: '',
        }),
      );

      expect(after.map((f) => f.path)).toEqual(before.map((f) => f.path));
      expect(before.length).toBeGreaterThan(1);

      const differing: string[] = [];
      for (const [index, file] of before.entries()) {
        if (after[index]?.contents !== file.contents) differing.push(file.path);
      }
      expect(differing.map((path) => path.split('/').at(-1))).toEqual([
        '.personal-config.json',
        'config.json',
      ]);
      const saved = before.findIndex((f) => f.path.endsWith('/config.json'));
      const { globalAnswers: _was, ...savedBefore } = JSON.parse(
        before[saved]?.contents ?? '{}',
      );
      const { globalAnswers: _is, ...savedAfter } = JSON.parse(after[saved]?.contents ?? '{}');
      expect(savedAfter).toEqual(savedBefore);

      const record = before.findIndex((f) => f.path.endsWith('.personal-config.json'));
      const was = JSON.parse(before[record]?.contents ?? '{}') as { answers: Answers };
      const is = JSON.parse(after[record]?.contents ?? '{}') as { answers: Answers };
      expect(
        Object.keys(is.answers)
          .filter((k) => !(k in was.answers))
          .sort(),
      ).toEqual(['configWeight', 'outputStyle', 'proofLine', 'usesGit', 'workKind']);
      for (const [key, value] of Object.entries(was.answers)) {
        expect(is.answers[key], `${key} changed`).toEqual(value);
      }
    } finally {
      await cleanup(dir);
    }
  });

  test('a git-only scan lists exactly what it listed at 0.2.6', () => {
    const scans = [
      testScan({ name: 'bun-monorepo', languages: ['typescript'], packageManager: 'bun' }),
      testScan({
        name: 'go-module',
        languages: ['go'],
        packageManager: null,
        hasCi: false,
        existingDocs: ['CLAUDE.md'],
      }),
    ];

    expect(targetList(scans, '~/Projects')).toBe(
      [
        '',
        'Found 2 repo(s) under ~/Projects:',
        '',
        '  repo                   languages          pm          existing',
        '  bun-monorepo           typescript         bun    CI  —',
        '  go-module              go                 —          CLAUDE.md',
      ].join('\n'),
    );
  });

  test('DIAL-10 does not reach a git-only scan, however many repos it finds', () => {
    const fifty = Array.from({ length: 50 }, (_, i) => testScan({ name: `repo-${i}` }));
    const rows = targetList(fifty, '~/Projects')
      .split('\n')
      .filter((line) => line.startsWith('  repo-'));
    expect(rows.length).toBe(50);
    expect(targetList(fifty, '~/Projects')).not.toContain('… and');
  });

  test('a non-code answer is what changes the question set, and only that', () => {
    const code = questionsFor('practices').filter(
      (q) => q.when === undefined || JSON.stringify(q.when).includes('"code"'),
    );
    expect(code.length).toBeGreaterThan(0);
    for (const id of ['work-kind', 'config-weight', 'uses-git', 'output-style']) {
      expect(youQuestion(id).when).toBeUndefined();
    }
    const proofLine = questionsFor('discover').find((q) => q.id === 'proof-line');
    expect(proofLine?.when).toBeUndefined();
    expect(proofLine?.kind).toBe('text');
  });
});
