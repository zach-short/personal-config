import { describe, expect, test } from 'bun:test';
import { parseCli } from '../src/lib/args.ts';
import { BACK, choiceOptions, type Prompter, READ_MORE } from '../src/lib/ask.ts';
import { loadConfig } from '../src/lib/config.ts';
import type { Answers, AnswerValue, Question } from '../src/lib/types.ts';
import { matchesWhen } from '../src/lib/when.ts';
import { askPhase } from '../src/phases/run.ts';
import { questionsFor } from '../src/questions/index.ts';
import { pickAll } from './helpers.ts';

function scripted(script: AnswerValue[]): Prompter & {
  asked: Array<{ id: string; canGoBack: boolean }>;
} {
  const asked: Array<{ id: string; canGoBack: boolean }> = [];
  return {
    asked,
    async ask(question, fallback, canGoBack = false) {
      asked.push({ id: question.id, canGoBack });
      return script[asked.length - 1] ?? fallback;
    },
    async confirm(_message, fallback) {
      return fallback;
    },
    pick: pickAll,
  };
}

function ids(prompter: { asked: Array<{ id: string }> }): string[] {
  return prompter.asked.map((a) => a.id);
}

const TRACK: AnswerValue[] = ['code', 'full', 'yes'];

async function runYou(prompter: Prompter): Promise<Answers> {
  const config = await loadConfig(parseCli(['setup']), null);
  const answers: Answers = { ...config.answers };
  await askPhase('you', prompter, answers, config);
  return answers;
}

const YOU = questionsFor('you').map((q) => q.id);

function youId(index: number): string {
  const id = YOU[index];
  if (id === undefined) throw new Error(`the you phase has no question ${index}`);
  return id;
}

function youKey(index: number): string {
  const question = questionsFor('you')[index];
  if (!question) throw new Error(`the you phase has no question ${index}`);
  return question.configKey;
}

function aChoice(): Question {
  const question = questionsFor('you').find((q) => q.kind === 'select');
  if (!question) throw new Error('the you phase has no select question');
  return question;
}

describe('which questions offer a way back', () => {
  test('the first question of a phase does not, because there is nothing behind it', async () => {
    const prompter = scripted([]);
    await runYou(prompter);

    expect(prompter.asked[0]?.canGoBack).toBe(false);
    expect(prompter.asked.slice(1).every((a) => a.canGoBack)).toBe(true);
  });

  test('a question returned to still offers it — back is not a one-way ticket', async () => {
    const prompter = scripted([...TRACK.slice(0, 2), BACK]);
    await runYou(prompter);

    const secondVisit = prompter.asked.findIndex((a, i) => i > 2 && a.id === youId(1));
    expect(secondVisit).toBeGreaterThan(-1);
    expect(prompter.asked[secondVisit]?.canGoBack).toBe(true);
  });

  test('`askPhase` reports the trail, and the prompter decides whether to draw it', () => {
    const question = aChoice();

    expect(choiceOptions(question, false).map((o) => o.value)).not.toContain(BACK);
    const withBack = choiceOptions(question, true);
    expect(withBack.at(-1)?.value).toBe(BACK);
    expect(withBack.at(-1)?.label).toBe('← back');
    expect(withBack.at(-2)?.value).toBe(READ_MORE);
  });
});

describe('walking backwards', () => {
  test('picking it re-asks the previous question, and keeps the corrected answer', async () => {
    const prompter = scripted(['code', 'full', BACK, 'light']);
    const answers = await runYou(prompter);

    expect(ids(prompter).slice(0, 5)).toEqual([...YOU.slice(0, 3), ...YOU.slice(1, 3)]);
    expect(answers[youKey(1)]).toBe('light');
  });

  test('the answer to the question stepped back from is not kept', async () => {
    const prompter = scripted(['code', 'full', BACK, 'full', 'no']);
    const answers = await runYou(prompter);

    expect(answers[youKey(2)]).toBe('no');
  });

  test('two backs in a row walk two questions, not one', async () => {
    const prompter = scripted([...TRACK, BACK, BACK]);
    await runYou(prompter);

    expect(ids(prompter).slice(0, 6)).toEqual([...YOU.slice(0, 4), youId(2), youId(1)]);
  });

  test('every question is answered by the end, however much walking happened', async () => {
    const prompter = scripted([...TRACK, 'x', BACK, 'x2']);
    const answers = await runYou(prompter);

    for (const question of questionsFor('you')) {
      if (!matchesWhen(question.when, answers)) continue;
      expect(answers[question.configKey]).toBeDefined();
    }
  });
});

describe('changing a track answer on the way back', () => {
  test('answering non-code at the top drops attribution and the docs rule, but re-asks the commit question', async () => {
    const prompter = scripted([...TRACK, 'print-blocks', BACK, BACK, BACK, BACK, 'non-code']);
    const answers = await runYou(prompter);

    const secondPass = ids(prompter).slice(ids(prompter).lastIndexOf(youId(0)));
    expect(secondPass).toContain('commit-policy');
    expect(secondPass).not.toContain('attribution');
    expect(secondPass).not.toContain('docs-mcp');
    expect(answers.commitPolicy).toBe('print-blocks');
    expect(answers.workKind).toBe('non-code');
  });

  test('answering light at the top drops the two tiers and the routing rule', async () => {
    const prompter = scripted(['code', 'full', BACK, 'light']);
    await runYou(prompter);

    const secondPass = ids(prompter).slice(ids(prompter).lastIndexOf(youId(1)));
    expect(secondPass).not.toContain('model-deep');
    expect(secondPass).not.toContain('model-fast');
    expect(secondPass).not.toContain('model-routing');
    expect(secondPass).toContain('model-default');
  });
});

describe('a question its `when` skipped', () => {
  async function runDiscover(
    prompter: Prompter,
    owned: boolean,
    track: Answers = { workKind: 'code', configWeight: 'full' },
  ): Promise<Answers> {
    const config = await loadConfig(parseCli(['setup']), null);
    const answers: Answers = {
      ...config.answers,
      owned,
      usesGit: 'yes',
      ...track,
    };
    await askPhase('discover', prompter, answers, config, undefined, ['projects-dir']);
    return answers;
  }

  test('is stepped over going backwards, not stepped onto', async () => {
    const prompter = scripted(['ledger', BACK]);
    await runDiscover(prompter, false);

    expect(ids(prompter).slice(0, 3)).toEqual(['work-profile', 'proof-line', 'work-profile']);
  });

  test('is still asked when it applies, so the trail is not simply shorter', async () => {
    const prompter = scripted([]);
    await runDiscover(prompter, true);

    expect(ids(prompter)).toContain('track-mode');
  });

  test('a short track stops before D26’s two and steps back onto what it came from', async () => {
    const prompter = scripted(['tracked', BACK]);
    const answers = await runDiscover(prompter, true, {
      workKind: 'non-code',
      configWeight: 'light',
    });

    expect(ids(prompter)).toEqual([
      'track-mode',
      'proof-line',
      'track-mode',
      'proof-line',
      'off-limits',
    ]);
    expect(ids(prompter)).not.toContain('archive-home');
    expect(ids(prompter)).not.toContain('mode');
    expect(answers.archiveHome).toBeUndefined();
    expect(answers.mode).toBe('solo');
    expect(ids(prompter)).not.toContain('tracker');
  });

  test('the new text question appears only when work-kind says non-code', async () => {
    const code = scripted([]);
    await runDiscover(code, true, { workKind: 'code', configWeight: 'light' });
    expect(ids(code)).not.toContain('off-limits');

    const nonCode = scripted([]);
    await runDiscover(nonCode, true, { workKind: 'non-code', configWeight: 'light' });
    expect(ids(nonCode)).toContain('off-limits');
  });

  test('and once it appears it is stepped back from and resumed, not skipped past', async () => {
    const LINE = 'the totals agree with the source table';
    const prompter = scripted(['tracked', LINE, BACK]);
    const answers = await runDiscover(prompter, true, {
      workKind: 'non-code',
      configWeight: 'light',
    });

    expect(ids(prompter)).toEqual([
      'track-mode',
      'proof-line',
      'off-limits',
      'proof-line',
      'off-limits',
    ]);
    expect(prompter.asked[2]?.canGoBack).toBe(true);
    expect(answers.proofLine).toBe(LINE);
  });
});
