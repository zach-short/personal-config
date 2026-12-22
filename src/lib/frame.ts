import type { Readable, Writable } from 'node:stream';
import {
  ConfirmPrompt,
  isCancel,
  MultiSelectPrompt,
  Prompt,
  SelectPrompt,
  TextPrompt,
} from '@clack/core';
import * as p from '@clack/prompts';
import {
  BACK,
  cancelRun,
  choiceOptions,
  clackPrompter,
  type Prompter,
  READ_MORE,
  readMore,
} from './ask.ts';
import {
  choices,
  frame,
  type Hint,
  heading,
  PANEL_MIN,
  type Paint,
  painter,
  panelInner,
  showsRail,
  sizeOf,
  toneFor,
  type View,
  wrap,
} from './screens.ts';
import type { AnswerValue, Question, RepoScan } from './types.ts';
import { clearScreen, drawScreen, setSink, short } from './ui.ts';

export const SETUP_STEPS = [
  'About you',
  'Where your repos are',
  'Pick repos',
  'Each repo',
  'Practices',
  'Review',
  'Write',
  'Done',
];

const STEP = { you: 0, where: 1, pick: 2, repo: 3, practices: 4, review: 5, write: 6, done: 7 };

export type Flow = {
  view: View;
  steps: string[];
  stepOf: (question: Question) => number;
  repo: number | null;
  pick: number;
  review: number;
  write: number;
  done: number;
  doneTitle: string;
  next: Array<[command: string, does: string]>;
};

export const SETUP_FLOW: Flow = {
  view: 'setup',
  steps: SETUP_STEPS,
  stepOf: (question) => {
    if (question.id === 'projects-dir') return STEP.where;
    if (question.phase === 'you') return STEP.you;
    if (question.phase === 'practices') return STEP.practices;
    return STEP.repo;
  },
  repo: STEP.repo,
  pick: STEP.pick,
  review: STEP.review,
  write: STEP.write,
  done: STEP.done,
  doneTitle: 'Setup is done',
  next: [
    ['personal-config profile', 'save these answers as a profile for more folders'],
    ['personal-config doctor', 'check what was written'],
    ['personal-config undo', 'put back what this run changed'],
  ],
};

export type MenuItem = { value: string; label: string; hint?: string };

export type FrameMenu = {
  choose: (ask: string, items: MenuItem[], initial?: string) => Promise<string>;
  text: (
    ask: string,
    options?: {
      placeholder?: string;
      initial?: string;
      validate?: (v: string) => string | null;
    },
  ) => Promise<string>;
  many: (ask: string, items: MenuItem[], ticked: string[]) => Promise<string[]>;
  at: (step: number) => void;
};

export type FrameIo = {
  input: Readable;
  output: Writable;
  size: () => { columns: number; rows: number };
  where: string;
  paint: Paint;
};

export type SetupFrame = {
  menu: FrameMenu;
  ask: Prompter;
  confirm: Prompter;
  run: (setup: () => Promise<number>) => Promise<number>;
};

/**
 * Which repo the per-repo questions are for (BD-7). `pick()` gives the names in the order
 * `setup` plans them, and a repo starts when its first question comes round again, unless that
 * is `← back` landing on it.
 */
type RepoCount = { names: string[]; index: number; firstId: string | null; afterBack: boolean };

type State = {
  io: FrameIo;
  flow: Flow;
  notes: string[];
  step: number;
  repo: RepoCount;
  confirms: number;
  wrote: boolean;
};

export function terminalIo(): FrameIo {
  return {
    input: process.stdin,
    output: process.stdout,
    size: () => sizeOf(process.stdout.columns, process.stdout.rows),
    where: short(process.cwd()),
    paint: painter(toneFor(process.env)),
  };
}

export function framePrompters(
  io: FrameIo = terminalIo(),
  flow: Flow = SETUP_FLOW,
): SetupFrame {
  const state: State = {
    io,
    flow,
    notes: [],
    step: 0,
    repo: { names: [], index: 0, firstId: null, afterBack: false },
    confirms: 0,
    wrote: false,
  };
  const ask = questionPrompter(state);
  return {
    ask,
    confirm: { ...ask, confirm: (m, f) => review(state, m, f) },
    menu: frameMenu(state),
    run: (s) => run(state, s),
  };
}

/**
 * `cancelRun()` leaves through `process.exit`, which skips every `finally`, so the cursor that a
 * prompt hid is shown again by an exit handler (BD-8).
 */
async function run(state: State, setup: () => Promise<number>): Promise<number> {
  const showCursor = () => state.io.output.write('\x1b[?25h');
  process.once('exit', showCursor);
  setSink((line) => state.notes.push(...line.split('\n')));
  try {
    const code = await setup();
    drawScreen(state.wrote ? doneScreen(state) : endScreen(state), state.io.output);
    return code;
  } finally {
    setSink(null);
    process.removeListener('exit', showCursor);
  }
}

function questionPrompter(state: State): Prompter {
  return {
    async ask(question, fallback, canGoBack = false) {
      if (narrow(state))
        return flushed(state, () => clackPrompter().ask(question, fallback, canGoBack));
      const value = await askQuestion(state, question, fallback, canGoBack);
      state.repo.afterBack = value === BACK;
      return value;
    },
    async confirm(message, fallback) {
      if (narrow(state))
        return flushed(state, () => clackPrompter().confirm(message, fallback));
      return askConfirm(state, message, fallback, state.step);
    },
    async pick(scans) {
      if (narrow(state)) return flushed(state, () => clackPrompter().pick(scans));
      const picked = await askPick(state, scans);
      state.repo = {
        names: picked.map((s) => s.name),
        index: 0,
        firstId: null,
        afterBack: false,
      };
      return picked;
    },
  };
}

function frameMenu(state: State): FrameMenu {
  return {
    async choose(ask, items, initial) {
      if (narrow(state)) {
        return flushed(state, async () => {
          const value = await p.select({
            message: ask,
            options: items.map((i) => ({ value: i.value, label: i.label, hint: i.hint })),
            initialValue: initial,
          });
          return p.isCancel(value) ? leave() : String(value);
        });
      }
      const prompt: SelectPrompt<{ value: string }> = new SelectPrompt({
        ...streams(state),
        options: items.map((i) => ({ value: i.value })),
        initialValue: initial ?? items[0]?.value,
        render: () =>
          screen(state, {
            ask,
            list: items.map((i) => i.label),
            cursor: prompt.cursor,
            tail: hintOf(items[prompt.cursor]?.hint),
            hints: CHOICE_HINTS,
          }),
      });
      return shown(state, prompt);
    },
    async text(ask, options = {}) {
      const { placeholder = '', initial = '', validate } = options;
      if (narrow(state)) {
        return flushed(state, async () => {
          const value = await p.text({
            message: ask,
            placeholder,
            initialValue: initial,
            validate: validate ? (v) => validate(v ?? '') ?? undefined : undefined,
          });
          return p.isCancel(value) ? leave() : String(value);
        });
      }
      const prompt: TextPrompt = new TextPrompt({
        ...streams(state),
        placeholder,
        initialValue: initial,
        validate: validate ? (v) => validate(v ?? '') ?? undefined : undefined,
        render: () =>
          screen(state, {
            ask,
            list: [`› ${prompt.userInput === '' ? placeholder : prompt.userInputWithCursor}`],
            cursor: -1,
            tail: prompt.state === 'error' ? [prompt.error] : [],
            hints: TEXT_HINTS,
          }),
      });
      return shown(state, prompt);
    },
    async many(ask, items, start) {
      if (narrow(state)) {
        return flushed(state, async () => {
          const value = await p.multiselect({
            message: ask,
            options: items.map((i) => ({ value: i.value, label: i.label, hint: i.hint })),
            initialValues: start,
            required: false,
          });
          return p.isCancel(value) ? leave() : value.map(String);
        });
      }
      const prompt: MultiSelectPrompt<{ value: string }> = new MultiSelectPrompt({
        ...streams(state),
        options: items.map((i) => ({ value: i.value })),
        initialValues: start,
        required: false,
        render: () =>
          screen(state, {
            ask,
            list: items.map((i) => `${ticked(prompt.value, i.value)} ${i.label}`),
            cursor: prompt.cursor,
            tail: hintOf(items[prompt.cursor]?.hint),
            hints: MULTI_HINTS,
          }),
      });
      return shown(state, prompt);
    },
    at(step) {
      state.step = step;
      state.confirms = 0;
    },
  };
}

function narrow(state: State): boolean {
  return state.io.size().columns < PANEL_MIN + 4;
}

async function flushed<T>(state: State, ask: () => Promise<T>): Promise<T> {
  if (state.notes.length > 0) state.io.output.write(`${state.notes.join('\n')}\n`);
  state.notes = [];
  return ask();
}

function stepOf(state: State, question: Question): number {
  const step = state.flow.stepOf(question);
  if (step === state.flow.repo) countRepo(state.repo, question.id);
  return step;
}

function countRepo(repo: RepoCount, id: string): void {
  if (repo.firstId === null) {
    repo.firstId = id;
    repo.index = 1;
  } else if (id === repo.firstId && !repo.afterBack) {
    repo.index = Math.min(repo.index + 1, Math.max(repo.names.length, 1));
  }
}

async function askQuestion(
  state: State,
  question: Question,
  fallback: AnswerValue,
  canGoBack: boolean,
): Promise<AnswerValue> {
  state.step = stepOf(state, question);
  if (question.kind === 'text') return askText(state, question, fallback);
  if (question.kind === 'confirm')
    return askConfirm(state, question.ask, fallback === true, state.step);
  for (;;) {
    const answer = await askChoice(state, question, fallback, canGoBack);
    if (answer === BACK || (Array.isArray(answer) && answer.includes(BACK))) return BACK;
    if (!(answer === READ_MORE || (Array.isArray(answer) && answer.includes(READ_MORE)))) {
      return answer;
    }
    await scroll(state, `More on: ${question.ask}`, await readMore(question.readMore));
  }
}

const CHOICE_HINTS: readonly Hint[] = [
  ['↑/↓', 'choose'],
  ['enter', 'next'],
  ['ctrl+c', 'quit'],
];
const MULTI_HINTS: readonly Hint[] = [
  ['↑/↓', 'move'],
  ['space', 'toggle'],
  ['enter', 'next'],
  ['ctrl+c', 'quit'],
];
const TEXT_HINTS: readonly Hint[] = [
  ['enter', 'next'],
  ['ctrl+c', 'quit'],
];
const REVIEW_HINTS: readonly Hint[] = [
  ['↑/↓', 'scroll'],
  ['←/→', 'yes or no'],
  ['enter', 'choose'],
  ['ctrl+c', 'quit'],
];
const READ_HINTS: readonly Hint[] = [
  ['↑/↓', 'scroll'],
  ['enter', 'back to the question'],
];

async function askChoice(
  state: State,
  question: Question,
  fallback: AnswerValue,
  canGoBack: boolean,
): Promise<AnswerValue> {
  const options = choiceOptions(question, canGoBack);
  const labels = options.map((o) => o.label);
  if (question.kind === 'multiselect') {
    const prompt: MultiSelectPrompt<{ value: string }> = new MultiSelectPrompt({
      ...streams(state),
      options,
      initialValues: Array.isArray(fallback) ? fallback : [],
      render: () =>
        screen(state, {
          ask: question.ask,
          list: labels.map((l, i) => `${ticked(prompt.value, options[i]?.value)} ${l}`),
          cursor: prompt.cursor,
          tail: hintOf(options[prompt.cursor]?.hint),
          hints: MULTI_HINTS,
        }),
    });
    return shown(state, prompt);
  }
  const prompt: SelectPrompt<{ value: string }> = new SelectPrompt({
    ...streams(state),
    options,
    initialValue: typeof fallback === 'string' ? fallback : options[0]?.value,
    render: () =>
      screen(state, {
        ask: question.ask,
        list: labels,
        cursor: prompt.cursor,
        tail: hintOf(options[prompt.cursor]?.hint),
        hints: CHOICE_HINTS,
      }),
  });
  return shown(state, prompt);
}

function ticked(values: string[] | undefined, value: string | undefined): string {
  return value !== undefined && (values ?? []).includes(value) ? '◼' : '◻';
}

function hintOf(hint: string | undefined): string[] {
  return hint === undefined || hint === '' ? [] : [hint];
}

async function askText(
  state: State,
  question: Question,
  fallback: AnswerValue,
): Promise<string> {
  const prompt: TextPrompt = new TextPrompt({
    ...streams(state),
    placeholder: question.placeholder ?? '',
    initialValue: typeof fallback === 'string' ? fallback : '',
    render: () =>
      screen(state, {
        ask: question.ask,
        list: [
          `› ${prompt.userInput === '' ? (question.placeholder ?? '') : prompt.userInputWithCursor}`,
        ],
        cursor: -1,
        tail: [],
        hints: TEXT_HINTS,
      }),
  });
  return shown(state, prompt);
}

async function askConfirm(
  state: State,
  message: string,
  fallback: boolean,
  step: number,
): Promise<boolean> {
  state.step = step;
  const prompt: ConfirmPrompt = new ConfirmPrompt({
    ...streams(state),
    active: 'Yes',
    inactive: 'No',
    initialValue: fallback,
    render: () =>
      screen(state, {
        ask: message,
        list: ['Yes', 'No'],
        cursor: prompt.cursor,
        tail: [],
        hints: CHOICE_HINTS,
      }),
  });
  return shown(state, prompt);
}

async function askPick(state: State, scans: RepoScan[]): Promise<RepoScan[]> {
  state.step = state.flow.pick;
  const options = scans.map((s) => ({
    value: s.path,
    label: s.name,
    hint: [...(s.kind === 'folder' ? ['folder'] : []), ...s.languages].join(', '),
  }));
  const prompt: MultiSelectPrompt<{ value: string }> = new MultiSelectPrompt({
    ...streams(state),
    options,
    required: false,
    render: () =>
      screen(state, {
        ask: 'Which repos should be set up?',
        list: options.map((o) => `${ticked(prompt.value, o.value)} ${o.label}`),
        cursor: prompt.cursor,
        tail: hintOf(options[prompt.cursor]?.hint),
        hints: MULTI_HINTS,
      }),
  });
  const chosen = await shown(state, prompt);
  return scans.filter((s) => chosen.includes(s.path));
}

function streams(state: State): { input: Readable; output: Writable } {
  return { input: state.io.input, output: state.io.output };
}

async function shown<T>(state: State, prompt: Prompt<T>): Promise<T> {
  clearScreen(state.io.output);
  const value = await prompt.prompt();
  if (isCancel(value)) leave();
  state.notes = [];
  return value as T;
}

function leave(): never {
  setSink(null);
  return cancelRun();
}

class ScrollPrompt extends Prompt<boolean> {
  offset = 0;

  constructor(
    io: { input: Readable; output: Writable },
    render: (self: ScrollPrompt) => string,
    maxOffset: () => number,
    answers: boolean | null,
  ) {
    super({ ...io, render: () => render(this) }, false);
    this.value = answers ?? undefined;
    this.on('cursor', (key) => {
      if (key === 'up') this.offset = Math.max(this.offset - 1, 0);
      if (key === 'down') this.offset = Math.min(this.offset + 1, maxOffset());
      if (answers !== null && (key === 'left' || key === 'right')) this.value = !this.value;
    });
    this.on('confirm', (yes) => {
      if (answers === null) return;
      this.value = yes;
      this.state = 'submit';
    });
  }
}

async function scroll(state: State, title: string, text: string): Promise<void> {
  const lines = (inner: number) =>
    text.split('\n').flatMap((l) => (l.trim() === '' ? [''] : wrap(l, inner)));
  const room = () => bodyRoom(state) - 2;
  const prompt = new ScrollPrompt(
    streams(state),
    (self) =>
      draw(
        state,
        state.step,
        [
          state.io.paint.bold(title),
          '',
          ...lines(inner(state)).slice(self.offset, self.offset + room()),
        ],
        READ_HINTS,
      ),
    () => Math.max(lines(inner(state)).length - room(), 0),
    null,
  );
  const notes = state.notes;
  await shown(state, prompt);
  state.notes = notes;
}

async function review(state: State, message: string, fallback: boolean): Promise<boolean> {
  if (narrow(state)) return flushed(state, () => clackPrompter().confirm(message, fallback));
  state.step = state.flow.review;
  const log = trimmed(state.notes);
  const room = () => bodyRoom(state) - 6;
  const prompt = new ScrollPrompt(
    streams(state),
    (self) =>
      reviewScreen(
        state,
        message,
        log.slice(self.offset, self.offset + room()),
        self.value === true,
      ),
    () => Math.max(log.length - room(), 0),
    fallback,
  );
  clearScreen(state.io.output);
  const value = await prompt.prompt();
  if (isCancel(value)) leave();
  state.confirms += 1;
  if (value === true && state.confirms >= 2) startWrite(state, message);
  return value === true;
}

function reviewScreen(state: State, message: string, window: string[], yes: boolean): string {
  const { paint } = state.io;
  const { flow } = state;
  return draw(
    state,
    flow.review,
    [
      heading(
        paint,
        flow.steps[flow.review] ?? '',
        flow.review + 1,
        flow.steps.length,
        inner(state),
      ),
      '',
      ...window,
      '',
      paint.bold(message),
      ...choices(paint, ['Yes', 'No'], yes ? 0 : 1),
    ],
    REVIEW_HINTS,
  );
}

function startWrite(state: State, message: string): void {
  state.wrote = true;
  state.notes = [];
  const { paint } = state.io;
  const { flow } = state;
  const body = [
    heading(
      paint,
      flow.steps[flow.write] ?? '',
      flow.write + 1,
      flow.steps.length,
      inner(state),
    ),
    '',
    paint.muted(message),
  ];
  drawScreen(draw(state, flow.write, body, []), state.io.output);
}

function doneScreen(state: State): string {
  const { paint } = state.io;
  const { flow } = state;
  return draw(
    state,
    flow.done,
    [
      heading(paint, flow.doneTitle, flow.done + 1, flow.steps.length, inner(state)),
      '',
      ...trimmed(state.notes)
        .filter((l) => l.trim() !== '')
        .slice(-6),
      '',
      paint.bold('Next'),
      ...flow.next.flatMap(([command, does]) => [paint.ink(command), paint.muted(`  ${does}`)]),
    ],
    [],
  );
}

function endScreen(state: State): string {
  const { paint } = state.io;
  const said = trimmed(state.notes);
  const title = state.flow.steps[state.step] ?? '';
  return draw(
    state,
    state.step,
    [
      heading(paint, title, state.step + 1, state.flow.steps.length, inner(state)),
      '',
      ...said.slice(-(bodyRoom(state) - 2)),
    ],
    [],
  );
}

function trimmed(lines: string[]): string[] {
  const start = lines.findIndex((l) => l.trim() !== '');
  return start === -1 ? [] : lines.slice(start);
}

type Ask = {
  ask: string;
  list: string[];
  cursor: number;
  tail: string[];
  hints: readonly Hint[];
};

function screen(state: State, spec: Ask): string {
  const { paint } = state.io;
  const width = inner(state);
  const list = spec.cursor < 0 ? spec.list : choices(paint, spec.list, spec.cursor);
  const top = [
    heading(paint, stepTitle(state), state.step + 1, state.flow.steps.length, width),
    '',
  ];
  const ask = wrap(spec.ask, width).map((l) => paint.bold(l));
  const hint = spec.tail.flatMap((t) => wrap(t, width)).map((l) => paint.muted(l));
  const tail = hint.length > 0 ? ['', ...hint] : [];
  return draw(
    state,
    state.step,
    fitted(state, top, trimmed(state.notes), ask, list, spec.cursor, tail),
    spec.hints,
  );
}

function stepTitle(state: State): string {
  const title = state.flow.steps[state.step] ?? '';
  if (state.step !== state.flow.repo) return title;
  const name = state.repo.names[state.repo.index - 1];
  return name === undefined ? title : `${title} · ${name}`;
}

function fitted(
  state: State,
  top: string[],
  notes: string[],
  ask: string[],
  list: string[],
  cursor: number,
  tail: string[],
): string[] {
  const max = bodyRoom(state);
  const fixed = top.length + ask.length + tail.length + 1;
  const listRoom = Math.max(max - fixed, 1);
  const shownList =
    list.length <= listRoom ? list : around(list, Math.max(cursor, 0), listRoom);
  const notesRoom = max - fixed - shownList.length - 1;
  const shownNotes =
    notesRoom > 0 ? notes.slice(-notesRoom).map((n) => state.io.paint.muted(n)) : [];
  return [
    ...top,
    ...shownNotes,
    ...(shownNotes.length > 0 ? [''] : []),
    ...ask,
    '',
    ...shownList,
    ...tail,
  ];
}

function around(list: string[], cursor: number, room: number): string[] {
  const start = Math.min(Math.max(cursor - Math.floor(room / 2), 0), list.length - room);
  return list.slice(start, start + room);
}

function bodyRoom(state: State): number {
  return Math.max(state.io.size().rows - 9, 6);
}

function inner(state: State): number {
  const { columns, rows } = state.io.size();
  return panelInner(columns, showsRail(columns, rows));
}

function draw(state: State, current: number, body: string[], hints: readonly Hint[]): string {
  const { columns, rows } = state.io.size();
  const labels = [...state.flow.steps];
  const { repo } = state.flow;
  if (repo !== null && state.repo.names.length > 0) {
    labels[repo] =
      `${labels[repo] ?? ''} (${Math.max(state.repo.index, 1)} of ${state.repo.names.length})`;
  }
  return frame(state.io.paint, {
    view: state.flow.view,
    where: state.io.where,
    columns,
    rows,
    body,
    edge: 'ink',
    hints,
    steps: { labels, current },
  });
}
