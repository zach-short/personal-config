import { join } from 'node:path';
import * as p from '@clack/prompts';
import { exists, readText } from './disk.ts';
import { repoRoot } from './paths.ts';
import { answerTape, hasCheckpoint, type ResumeEntry } from './resume.ts';
import type { AnswerValue, Question, RepoScan } from './types.ts';

export const READ_MORE = '__read_more__';

export const BACK = '__back__';

export type Prompter = {
  ask(question: Question, fallback: AnswerValue, canGoBack?: boolean): Promise<AnswerValue>;
  confirm(message: string, fallback: boolean): Promise<boolean>;
  pick(scans: RepoScan[]): Promise<RepoScan[]>;
  mark?(id: string, value: string): Promise<void>;
};

export function defaultsPrompter(scripted: Record<string, AnswerValue> = {}): Prompter {
  return {
    async ask(question, fallback) {
      return scripted[question.id] ?? fallback;
    },
    async confirm(_message, fallback) {
      return fallback;
    },
    async pick(scans) {
      return scans;
    },
  };
}

export function clackPrompter(): Prompter {
  return {
    async ask(question, fallback, canGoBack = false) {
      return askInteractively(question, fallback, canGoBack);
    },
    async confirm(message, fallback) {
      return unwrap<boolean>(await p.confirm({ message, initialValue: fallback }));
    },
    async pick(scans) {
      return pickInteractively(scans);
    },
  };
}

async function pickInteractively(scans: RepoScan[]): Promise<RepoScan[]> {
  const chosen = await p.multiselect({
    message: 'Which repos should be set up?',
    options: scans.map((s) => ({
      value: s.path,
      label: s.name,
      hint: [...(s.kind === 'folder' ? ['folder'] : []), ...s.languages].join(', '),
    })),
    required: false,
  });
  if (p.isCancel(chosen)) cancelRun();
  return scans.filter((s) => (chosen as string[]).includes(s.path));
}

export function checkpointing(inner: Prompter, replay: ResumeEntry[] = []): Prompter {
  const tape = answerTape(replay);

  return {
    async ask(question, fallback, canGoBack) {
      const replayed = tape.replayed(question.id);
      if (replayed !== null) return replayed.value;
      const value = await inner.ask(question, fallback, canGoBack);
      if (value === BACK) {
        await tape.rewind();
        return BACK;
      }
      await tape.record({ id: question.id, value });
      return value;
    },
    async confirm(message, fallback) {
      return inner.confirm(message, fallback);
    },
    async pick(scans) {
      return inner.pick(scans);
    },
    async mark(id, value) {
      if (tape.replayed(id, value) !== null) return;
      await tape.record({ id, value });
    },
  };
}

async function askInteractively(
  question: Question,
  fallback: AnswerValue,
  canGoBack: boolean,
): Promise<AnswerValue> {
  if (question.kind === 'text') return askText(question, fallback);
  if (question.kind === 'confirm') {
    return unwrap<boolean>(
      await p.confirm({ message: question.ask, initialValue: fallback === true }),
    );
  }
  return askChoice(question, fallback, canGoBack);
}

async function askText(question: Question, fallback: AnswerValue): Promise<AnswerValue> {
  const answer = unwrap<string>(
    await p.text({
      message: question.ask,
      placeholder: question.placeholder ?? '',
      initialValue: typeof fallback === 'string' ? fallback : '',
    }),
  );
  return answer as string;
}

async function askChoice(
  question: Question,
  fallback: AnswerValue,
  canGoBack: boolean,
): Promise<AnswerValue> {
  const options = choiceOptions(question, canGoBack);

  for (;;) {
    const answer =
      question.kind === 'multiselect'
        ? unwrap(await p.multiselect({ message: question.ask, options, required: false }))
        : unwrap(
            await p.select({
              message: question.ask,
              options,
              initialValue: typeof fallback === 'string' ? fallback : options[0]?.value,
            }),
          );

    if (wantsBack(answer)) return BACK;
    if (!wantsMore(answer)) return answer as AnswerValue;
    p.note(await readMore(question.readMore), `More on: ${question.ask}`);
  }
}

/** Exported for the test that checks which questions offer the way out, and which cannot. */
export function choiceOptions(
  question: Question,
  canGoBack: boolean,
): Array<{ value: string; label: string; hint: string }> {
  return [
    ...(question.options ?? []).map((o) => ({
      value: o.value,
      label: o.recommended ? `${o.label}  (recommended)` : o.label,
      hint: o.example,
    })),
    {
      value: READ_MORE,
      label: 'Read more…',
      hint: 'what each option means, and how to undo it',
    },
    ...(canGoBack
      ? [{ value: BACK, label: '← back', hint: 'change the answer before this one' }]
      : []),
  ];
}

function wantsMore(answer: unknown): boolean {
  return answer === READ_MORE || (Array.isArray(answer) && answer.includes(READ_MORE));
}

function wantsBack(answer: unknown): boolean {
  return answer === BACK || (Array.isArray(answer) && answer.includes(BACK));
}

export async function readMore(id: string): Promise<string> {
  const path = join(repoRoot(), 'docs', 'choices', `${id}.md`);
  if (!(await exists(path))) return `No long form written yet for "${id}".`;
  return (await readText(path)).trim();
}

function unwrap<T>(value: T | symbol): T {
  if (p.isCancel(value)) cancelRun();
  return value as T;
}

export function cancelRun(): never {
  p.cancel(cancelMessage());
  process.exit(0);
}

export function cancelMessage(): string {
  if (!hasCheckpoint()) return 'Nothing was written.';
  return [
    'Nothing was written. Your answers so far are saved —',
    'run `personal-config setup` again to pick up where you left off.',
  ].join(' ');
}

export async function confirmWrite(message: string, force: boolean): Promise<boolean> {
  if (force || process.stdin.isTTY !== true) return true;
  return clackPrompter().confirm(message, true);
}
