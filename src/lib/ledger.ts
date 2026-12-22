import { type Line, proseLines } from './markdown.ts';

const BOLD_STEP = /^\s*(?:[-*+]\s+)?\*\*(\d+)\.(?:\*\*)?\s/;

const LIST_STEP = /^ {0,3}(\d+)\.\s+\*\*/;

const BOLD_TITLE = /^\s*(?:[-*+]\s+)?\*\*(?:\d+)\.\s+(.*?)\*\*/;

const PLAIN_TITLE = /^\s*(?:[-*+]\s+)?\*\*(?:\d+)\.\*\*\s+([^.]*\.?)/;

const LIST_TITLE = /^ {0,3}\d+\.\s+\*\*(.*?)\*\*/;

export type StepForm = 'bold' | 'list';

export type LedgerStep = { number: number; line: number; title: string; form: StepForm };

export function ledgerSteps(markdown: string): LedgerStep[] {
  const lines = proseLines(markdown);
  const nested = insideListItems(lines);
  const form = stepForm(lines, nested);
  const pattern = form === 'list' ? LIST_STEP : BOLD_STEP;
  return lines
    .filter(({ line }) => !nested.has(line))
    .map(({ text, line }) => ({
      line,
      number: Number(text.match(pattern)?.[1] ?? Number.NaN),
      title: titleOf(text, form),
      form,
    }))
    .filter((step) => Number.isFinite(step.number));
}

function stepForm(lines: Line[], nested: Set<number>): StepForm {
  const bold = lines.some(({ text, line }) => BOLD_STEP.test(text) && !nested.has(line));
  const list = lines.some(({ text }) => LIST_STEP.test(text));
  return list && !bold ? 'list' : 'bold';
}

function insideListItems(lines: Line[]): Set<number> {
  const inside = new Set<number>();
  let open = false;
  for (const { text, line } of lines) {
    if (LIST_STEP.test(text)) {
      open = true;
      continue;
    }
    if (text.trim() !== '' && !/^\s/.test(text)) open = false;
    if (open) inside.add(line);
  }
  return inside;
}

function titleOf(text: string, form: StepForm): string {
  const title =
    form === 'list'
      ? text.match(LIST_TITLE)?.[1]
      : (text.match(BOLD_TITLE)?.[1] ?? text.match(PLAIN_TITLE)?.[1]);
  return (title ?? '').trim();
}

export function stepHeading(form: StepForm, number: number, title: string): string {
  return form === 'list' ? `${number}. **${title}**` : `**${number}. ${title}**`;
}

export function nextFreeStep(steps: LedgerStep[]): number {
  return steps.reduce((highest, step) => Math.max(highest, step.number), 0) + 1;
}

export function missingSteps(steps: LedgerStep[]): number[] {
  const taken = new Set(steps.map((step) => step.number));
  const highest = steps.reduce((max, step) => Math.max(max, step.number), 0);
  const missing: number[] = [];
  for (let number = 1; number < highest; number += 1) {
    if (!taken.has(number)) missing.push(number);
  }
  return missing;
}

export function duplicateSteps(steps: LedgerStep[]): number[] {
  const seen = new Set<number>();
  const twice = new Set<number>();
  for (const step of steps) {
    if (seen.has(step.number)) twice.add(step.number);
    seen.add(step.number);
  }
  return [...twice];
}
