import { type Board, type BoardRow, cellAt, parseBoard } from './board.ts';
import { type ItemEntry, isItemFor, itemFileName } from './items.ts';
import { type LedgerStep, ledgerSteps, type StepForm, stepHeading } from './ledger.ts';
import { staleLogLines } from './log.ts';
import { headingBlock, proseLines } from './markdown.ts';
import { docStem } from './repo-config.ts';
import { isClosed, isFoldable } from './status.ts';

export const DEFAULT_KEEP = 20;

export type Folded = {
  id: string;
  heading: string;
  text: string;
  start: number;
  end: number;
  stub: string | null;
};

export type Fold = {
  folded: Folded[];
  trimmed: string;
  count?: number;
};

const EMPTY: Fold = { folded: [], trimmed: '' };

/**
 * The board half: a `COMMITTED` item's prompt, lifted whole.
 *
 * Not a `DONE` one (§2.3): its code is not in a commit yet, and the prompt is the only way to
 * rebuild the work if it is lost before the owner commits it. Once git has the commit, the row
 * says `COMMITTED` and the prompt is dead weight.
 *
 * Not the open words either, and that is not a preference — `doctor`'s own §2.3 rule reads the two
 * sections. `supersededProblem` looks in the item's section for what replaced it, and
 * `settledProblem` requires a dated paragraph there carrying the reason, because §2.1's whole
 * point for that status is that it is never re-proposed (`src/doctor/rules/board-status.ts`).
 * Folding either would make this tool's checker fire on the file this tool just wrote.
 *
 * `doneProblem` and `committedProblem`, next to them, read the status cell, the ledger and git,
 * and never the section.
 * That asymmetry is §2.1 restated in code: a prompt rots the moment it is executed, and the
 * ledger step is the truth.
 *
 * `git` is false only where no `.git` sits at or above the root. There `DONE` is final and folds
 * too (`isFoldable`). It defaults to true, the guess that never folds uncommitted work.
 */
export function boardFold(markdown: string, git = true): Fold {
  const board = parseBoard(markdown);
  if (board === null) return { ...EMPTY, trimmed: markdown };

  const folded = board.rows
    .filter((row) => isFoldable(row.status, git))
    .flatMap((row) => itemBlock(markdown, row));
  return { folded, trimmed: applyFold(markdown, folded) };
}

function itemBlock(markdown: string, row: BoardRow): Folded[] {
  const block = headingBlock(markdown, row.number);
  if (block === null || row.number.trim() === '') return [];
  return [
    {
      id: row.number,
      heading: block.heading,
      text: [block.heading, block.body].join('\n'),
      start: block.start,
      end: block.end,
      stub: null,
    },
  ];
}

export function ledgerFold(markdown: string, keep: number, date: string): Fold {
  const steps = ledgerSteps(markdown);
  if (steps.length === 0) return { ...EMPTY, trimmed: markdown };

  const newest = steps.reduce((high, step) => Math.max(high, step.number), 0);
  const lines = markdown.split('\n');
  const stops = blockStops(markdown, steps);
  const folded = steps
    .filter((step) => step.number <= newest - keep)
    .flatMap((step) => stepBlock(lines, step, stops, date));
  return { folded, trimmed: applyFold(markdown, folded) };
}

function stepBlock(lines: string[], step: LedgerStep, stops: number[], date: string): Folded[] {
  const end = (stops.find((line) => line > step.line) ?? lines.length + 1) - 1;
  if (end <= step.line) return [];

  const text = lines.slice(step.line - 1, end).join('\n');
  return [
    {
      id: String(step.number),
      heading: lines[step.line - 1] ?? '',
      text,
      start: step.line,
      end,
      stub: stubFor(step, text, date),
    },
  ];
}

/**
 * The line that stays. It has to keep three things working at once: `ledgerSteps` must still
 * see the number, or `handoff step` hands out a number the log has taken and `doctor`'s
 * contiguity check reports a gap that is not one; the board's `DONE — HANDOFF n` must still
 * resolve, which is the same read; and a person scanning the log must still learn what the
 * step was. So: the original bold heading, its own date, and where the body went.
 *
 * The heading is written in the log's own form. A list-form log is only read as one while no
 * bold step stands outside a list item, so a `**1. …**` stub at column 0 would flip the whole
 * file to the bold form, and every step the fold kept would vanish from the parser.
 */
function stubFor(step: LedgerStep, text: string, date: string): string {
  const done = text.match(/\b(\d{4}-\d{2}-\d{2})\b/)?.[1];
  const when = done === undefined ? '' : ` Done ${done}.`;
  const title = titleFrom(text, step.title, step.form);
  return `${stepHeading(step.form, step.number, title)}${when} Body folded ${date}.`;
}

const WRAPPED_TITLE: Record<StepForm, RegExp> = {
  bold: /^\s*(?:[-*+]\s+)?\*\*\d+\.\s+([\s\S]*?)\*\*/,
  list: /^ {0,3}\d+\.\s+\*\*([\s\S]*?)\*\*/,
};

function titleFrom(text: string, fallback: string, form: StepForm): string {
  const heading = text.split(/\n\s*\n/)[0] ?? '';
  const wrapped = heading.match(WRAPPED_TITLE[form])?.[1]?.replace(/\s+/g, ' ').trim();
  return wrapped === undefined || wrapped === '' ? fallback : wrapped;
}

function blockStops(markdown: string, steps: LedgerStep[]): number[] {
  const headings = proseLines(markdown)
    .filter(({ text }) => /^#{1,6}\s/.test(text))
    .map(({ line }) => line);
  return [...steps.map((step) => step.line), ...headings].sort((a, b) => a - b);
}

export function applyFold(markdown: string, folded: Folded[]): string {
  const { cut, stubs } = spliceOf(folded);
  const kept: string[] = [];
  let atSeam = false;

  for (const [index, text] of markdown.split('\n').entries()) {
    const stub = stubs.get(index + 1);
    if (stub !== undefined) kept.push(stub);
    if (cut.has(index + 1)) {
      atSeam = stub === undefined;
      continue;
    }
    if (atSeam && isSeamBlank(text, kept)) continue;
    atSeam = false;
    kept.push(text);
  }
  return kept.join('\n');
}

function spliceOf(folded: Folded[]): { cut: Set<number>; stubs: Map<number, string> } {
  const cut = new Set<number>();
  const stubs = new Map<number, string>();
  for (const block of folded) {
    for (let line = block.start; line <= block.end; line += 1) cut.add(line);
    if (block.stub !== null) stubs.set(block.start, block.stub);
  }
  return { cut, stubs };
}

function isSeamBlank(text: string, kept: string[]): boolean {
  return text.trim() === '' && (kept.at(-1) ?? 'x').trim() === '';
}

export type ItemMove = {
  number: string;
  task: string;
  closed: string | null;
  name: string;
  text: string;
  line: number;
};

export function itemFold(markdown: string, listing: ItemEntry[], git = true): ItemMove[] {
  const board = parseBoard(markdown);
  if (board === null) return [];
  const repeated = duplicates(board.rows.map((row) => row.number.trim()));
  return board.rows
    .filter((row) => isFoldable(row.status, git))
    .flatMap((row) => {
      const files = listing.filter((entry) => isItemFor(entry.name, row.number));
      const file = files[0];
      const number = row.number.trim();
      if (files.length !== 1 || file === undefined || number === '') return [];
      if (repeated.has(number)) return [];
      return [
        {
          number,
          task: cellAt(row.cells, board.columns.task),
          closed: row.status.match(/\b(\d{4}-\d{2}-\d{2})\b/)?.[1] ?? null,
          name: file.name,
          text: file.text,
          line: row.line,
        },
      ];
    });
}

function duplicates(values: string[]): Set<string> {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) repeated.add(value);
    else seen.add(value);
  }
  return repeated;
}

export function withoutRows(markdown: string, lines: number[]): string {
  const cut = new Set(lines);
  return markdown
    .split('\n')
    .filter((_, index) => !cut.has(index + 1))
    .join('\n');
}

export type RowFile = {
  number: string;
  task: string;
  status: string;
  name: string;
  text: string;
  row: string;
  line: number;
};

export type RowRecord = {
  ledger: string;
  frozenAt: number | null;
  closedName: string;
  closed: string;
};

const ITEM_NUMBER = /^\d+(?:\.\d+)?$/;

export function rowFold(
  markdown: string,
  live: ItemEntry[],
  archived: ItemEntry[],
  record: RowRecord,
): RowFile[] {
  const board = parseBoard(markdown);
  if (board === null) return [];
  const repeated = duplicates(board.rows.map((row) => row.number.trim()));
  return board.rows
    .filter((row) => isClosed(row.status))
    .flatMap((row) => {
      const number = row.number.trim();
      if (!ITEM_NUMBER.test(number) || repeated.has(number)) return [];
      if (live.some((entry) => isItemFor(entry.name, number))) return [];
      const file = rowFileOf(row, board, record);
      const there = archived.filter((entry) => isItemFor(entry.name, number));
      return there.every((entry) => entry.name === file.name && entry.text === file.text)
        ? [file]
        : [];
    });
}

function rowFileOf(row: BoardRow, board: Board, record: RowRecord): RowFile {
  const number = row.number.trim();
  const task = cellAt(row.cells, board.columns.task);
  const status = cellAt(row.cells, board.columns.status);
  const text = [
    `# ${number}. ${task}`.trimEnd(),
    '',
    'This row closed before the board kept one file per item, so it had no file of its own.',
    '`personal-config fold board` wrote this file when the row left the table.',
    '',
    '## The row, as it stood when it left the table',
    '',
    ...rowTable(row, board.header),
    '',
    '## Where its record is',
    '',
    ...recordPointers(number, status, record),
    '',
  ].join('\n');
  return {
    number,
    task,
    status,
    name: itemFileName(number, task),
    text,
    row: row.text,
    line: row.line,
  };
}

function rowTable(row: BoardRow, header: string[]): string[] {
  return [`| ${header.join(' | ')} |`, `|${header.map(() => '---').join('|')}|`, row.text];
}

function recordPointers(number: string, status: string, record: RowRecord): string[] {
  const steps = stepsNamed(status, docStem(record.ledger));
  const sections = closedSections(number, record.closed);
  const log = `the archive's \`${docStem(record.ledger)}-log.md\``;
  return [
    ...steps.map(
      (step) =>
        `- Ledger step ${step}: ${record.frozenAt !== null && step <= record.frozenAt ? log : `\`${record.ledger}\``}.`,
    ),
    ...(steps.length === 0 ? ['- Its status cell names no ledger step.'] : []),
    ...sections.map(
      (opening) =>
        `- The section that opens \`${opening}\` in the archive's \`${record.closedName}\`.`,
    ),
    ...(sections.length === 0
      ? [`- The archive's \`${record.closedName}\` has no section for it.`]
      : []),
  ];
}

function stepsNamed(status: string, stem: string): number[] {
  const escaped = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const cite = new RegExp(
    `\\b${escaped}\\s+(?:step\\s+)?(\\d+)((?:\\s*(?:\\+|and)\\s*\\d+)*)`,
    'g',
  );
  const found = [...status.matchAll(cite)].flatMap(
    (match) => `${match[1]} ${match[2] ?? ''}`.match(/\d+/g)?.map(Number) ?? [],
  );
  return [...new Set(found)];
}

function closedSections(number: string, closed: string): string[] {
  const value = Number(number);
  const openings = closed.split('\n').flatMap((text) => {
    const item = text.match(ITEM_HEADING);
    if (item?.[1] === number) return [item[0]];
    const range = text.match(RANGE_HEADING);
    const holds = range !== null && value >= Number(range[1]) && value <= Number(range[2]);
    return holds ? [range[0]] : [];
  });
  return [...new Set(openings)];
}

export function logFold(markdown: string, days: number, date: string): Fold {
  const folded = staleLogLines(markdown, date, days).map((line) => ({
    id: line.date,
    heading: line.text,
    text: line.text,
    start: line.line,
    end: line.line,
    stub: null,
  }));
  return { folded, trimmed: folded.length === 0 ? markdown : applyFold(markdown, folded) };
}

export function foldedLines(fold: Fold): number {
  return fold.folded.reduce((total, block) => total + (block.end - block.start + 1), 0);
}

export type ItemFile = {
  number: string;
  name: string;
  text: string;
};

export type Migration = {
  frozenAt: number;
  steps: number;
  log: Folded | null;
  closed: Folded[];
  shared: Folded[];
  items: ItemFile[];
  board: string;
  ledger: string;
  unrowed: string[];
  prose: string[];
  problems: string[];
};

const ITEM_HEADING = /^#{2,4}\s*(\d+(?:\.\d+)?)[.):]/;

const RANGE_HEADING = /^###\s*(\d+)\s*[–-]\s*(\d+)\./;

export function migrateFold(
  board: string,
  ledger: string,
  date: string,
  ledgerName: string,
  git = true,
): Migration {
  const boardPart = migrateBoard(board, git);
  const ledgerPart = migrateLedger(ledger, date, ledgerName);
  return {
    ...boardPart,
    ...ledgerPart,
    problems: [...boardPart.problems, ...ledgerPart.problems],
  };
}

type BoardPart = Pick<
  Migration,
  'closed' | 'shared' | 'items' | 'board' | 'unrowed' | 'prose' | 'problems'
>;

function migrateBoard(markdown: string, git: boolean): BoardPart {
  const parsed = parseBoard(markdown);
  const empty: BoardPart = {
    closed: [],
    shared: [],
    items: [],
    board: markdown,
    unrowed: [],
    prose: [],
    problems: [],
  };
  if (parsed === null) return empty;

  const numbers = sectionNumbers(markdown);
  const twice = [...duplicates(numbers)];
  const rowNumbers = parsed.rows.map((row) => row.number.trim()).filter((n) => n !== '');
  const unrowed = [...new Set(numbers.filter((n) => !rowNumbers.includes(n)))];
  const rowTwice = [...duplicates(rowNumbers)];

  const blocks = parsed.rows.flatMap((row) =>
    itemBlock(markdown, row)
      .filter((block) => block.heading.match(ITEM_HEADING)?.[1] === row.number.trim())
      .map((block) => ({ row, block })),
  );
  const ranges = rangeSections(markdown);
  const problems = [
    ...twice.map((n) => `the board has two sections for item ${n}`),
    ...rowTwice.map((n) => `the board has two rows for item ${n}`),
    ...rangeProblems(ranges, parsed.rows),
    ...overlaps([...blocks.map(({ block }) => block), ...ranges.map((range) => range.block)]),
  ];
  if (problems.length > 0) return { ...empty, problems };

  const closed = blocks
    .filter(({ row }) => isFoldable(row.status, git))
    .map(({ block }) => block);
  const items = parsed.rows
    .filter((row) => !isFoldable(row.status, git))
    .flatMap((row) => openItem(row, blocks, ranges, parsed));
  const cut = withoutTrailingRules(
    applyFold(markdown, [...blocks.map(({ block }) => block), ...ranges.map((r) => r.block)]),
  );
  const shared = ranges.map((range) => range.block);
  return { closed, shared, items, board: cut, unrowed, prose: proseBelow(cut), problems: [] };
}

function openItem(
  row: BoardRow,
  blocks: { row: BoardRow; block: Folded }[],
  ranges: RangeSection[],
  board: Board,
): ItemFile[] {
  const own = blocks.find((entry) => entry.row === row)?.block;
  const range = ranges.find((r) => inRange(row, r));
  const task = cellAt(row.cells, board.columns.task);
  if (own !== undefined) {
    const file = itemFileOf(row, own, task);
    return [range === undefined ? file : { ...file, text: `${file.text}\n${sharedOf(range)}` }];
  }
  if (range === undefined) return [];
  return [rangeItemOf(row, range, task, board.header)];
}

type RangeSection = { first: number; last: number; block: Folded };

function rangeSections(markdown: string): RangeSection[] {
  const lines = markdown.split('\n');
  return lines.flatMap((text, index) => {
    const match = text.match(RANGE_HEADING);
    if (match === null) return [];
    const after = lines.slice(index + 1);
    const next = after.findIndex((line) => /^#{1,3}\s/.test(line));
    const body = next === -1 ? after : after.slice(0, next);
    const [first, last] = [Number(match[1]), Number(match[2])];
    const block: Folded = {
      id: `${first}–${last}`,
      heading: text,
      text: [text, ...body].join('\n'),
      start: index + 1,
      end: index + 1 + body.length,
      stub: null,
    };
    return [{ first, last, block }];
  });
}

function inRange(row: BoardRow, range: RangeSection): boolean {
  const value = Number(row.number.trim());
  return row.number.trim() !== '' && value >= range.first && value <= range.last;
}

function rangeProblems(ranges: RangeSection[], rows: BoardRow[]): string[] {
  const backwards = ranges
    .filter((range) => range.first > range.last)
    .map((range) => `the range heading \`${range.block.heading}\` runs backwards`);
  const claimed = rows
    .filter((row) => ranges.filter((range) => inRange(row, range)).length > 1)
    .map((row) => `row ${row.number.trim()} sits in two range sections`);
  return [...backwards, ...claimed];
}

function sharedOf(range: RangeSection): string {
  const text = withoutTrailingRules(range.block.text);
  return `## Shared context (rows ${range.first} to ${range.last})\n\n${text}`;
}

function rangeItemOf(
  row: BoardRow,
  range: RangeSection,
  task: string,
  header: string[],
): ItemFile {
  const number = row.number.trim();
  const table = rowTable(row, header);
  return {
    number,
    name: itemFileName(number, task),
    text: `# ${number}. ${task}\n\n${sharedOf(range)}\n## The row, as it stood at migration\n\n${table.join('\n')}\n`,
  };
}

function proseBelow(board: string): string[] {
  const top = parseBoard(board)?.rows[0]?.line ?? 0;
  return proseLines(board)
    .filter(({ text, line }) => line > top && /^##\s/.test(text))
    .map(({ text }) => text);
}

function sectionNumbers(markdown: string): string[] {
  return markdown.split('\n').flatMap((text) => {
    const number = text.match(ITEM_HEADING)?.[1];
    return number === undefined ? [] : [number];
  });
}

function overlaps(blocks: Folded[]): string[] {
  return blocks.flatMap((a) =>
    blocks
      .filter((b) => a !== b && b.start > a.start && b.start <= a.end)
      .map((b) => `item ${b.id}'s section sits inside item ${a.id}'s`),
  );
}

function itemFileOf(row: BoardRow, block: Folded, task: string): ItemFile {
  const number = row.number.trim();
  const title = block.heading.replace(/^#{2,4}\s*/, '');
  const body = block.text.split('\n').slice(1).join('\n');
  return {
    number,
    name: itemFileName(number, task === '' ? title : task),
    text: `# ${title}\n${withoutTrailingRules(body)}`,
  };
}

function withoutTrailingRules(text: string): string {
  const lines = text.split('\n');
  while (lines.length > 0 && /^\s*(?:-{3,}\s*)?$/.test(lines.at(-1) ?? '')) lines.pop();
  return `${lines.join('\n')}\n`;
}

type LedgerPart = Pick<Migration, 'frozenAt' | 'steps' | 'log' | 'ledger' | 'problems'>;

function migrateLedger(markdown: string, date: string, ledgerName: string): LedgerPart {
  const steps = ledgerSteps(markdown);
  const lines = markdown.split('\n');
  const frozenAt = steps.reduce((high, step) => Math.max(high, step.number), 0);
  const logLine = `- ${date} · log frozen at step ${frozenAt} · ${docStem(ledgerName)}-log.md in the archive`;
  const fresh = ['## Log', '', logLine, ''];

  if (/^##\s+Log\s*$/m.test(markdown)) {
    return {
      frozenAt,
      steps: steps.length,
      log: null,
      ledger: markdown,
      problems: ['the ledger already has a `## Log`'],
    };
  }
  if (steps.length === 0)
    return {
      frozenAt,
      steps: 0,
      log: null,
      ledger: withLogSection(lines, fresh),
      problems: [],
    };

  const tops = proseLines(markdown)
    .filter(({ text }) => /^#{1,2}\s/.test(text))
    .map(({ text, line }) => ({ text, line, level: (text.match(/^#+/)?.[0] ?? '').length }));
  const first = Math.min(...steps.map((step) => step.line));
  const last = Math.max(...steps.map((step) => step.line));
  const opener = tops.filter((h) => h.line < first).at(-1);
  const start = opener !== undefined && opener.level === 2 ? opener.line : first;
  const split = tops.filter((h) => h.line > first && h.line < last);
  if (split.length > 0) {
    return {
      frozenAt,
      steps: steps.length,
      log: null,
      ledger: markdown,
      problems: split.map((h) => `the step log is split by \`${h.text}\` at line ${h.line}`),
    };
  }
  const next = proseLines(markdown).find(
    ({ text, line }) => line > last && /^#{1,6}\s/.test(text),
  );
  const end = (next?.line ?? lines.length + 1) - 1;
  const text = lines
    .slice(start - 1, end)
    .join('\n')
    .replace(/\n+$/, '');
  const log: Folded = {
    id: `1-${frozenAt}`,
    heading: lines[start - 1] ?? '',
    text,
    start,
    end,
    stub: null,
  };
  const after = lines.slice(end);
  const ledger = [
    ...lines.slice(0, start - 1),
    ...(after.length === 0 ? fresh.slice(0, 3) : fresh),
    ...after,
  ];
  return {
    frozenAt,
    steps: steps.length,
    log,
    ledger: endWithNewline(ledger.join('\n')),
    problems: [],
  };
}

function withLogSection(lines: string[], fresh: string[]): string {
  const style = lines.findIndex((text) => /^##\s+Style rules/.test(text));
  if (style !== -1)
    return [...lines.slice(0, style), ...fresh, ...lines.slice(style)].join('\n');
  const body = withoutTrailingRules(lines.join('\n'));
  return `${body}\n${fresh.slice(0, 3).join('\n')}\n`;
}

function endWithNewline(text: string): string {
  return text.endsWith('\n') ? text : `${text}\n`;
}
