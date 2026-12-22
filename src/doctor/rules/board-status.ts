import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  type Board,
  type BoardRow,
  cellAt,
  isEmptyCell,
  parseBoard,
  stripTypography,
} from '../../lib/board.ts';
import { commitsAmong } from '../../lib/git.ts';
import {
  findItem,
  hasItemsFolder,
  type ItemContext,
  type ItemEntry,
  itemBody,
  itemText,
  listItemsSync,
  UNMIGRATED,
} from '../../lib/items.ts';
import { ledgerSteps } from '../../lib/ledger.ts';
import { escaped } from '../../lib/markdown.ts';
import { committedCell, doneRecord, isCommitted, isDone } from '../../lib/status.ts';
import type { Finding } from '../../lib/types.ts';
import type { Doc } from '../scan.ts';

/**
 * The `COMMITTED` hashes git found for a board, gathered before the rules run by `boardCommits`,
 * or null where git cannot say. The default answers null for every board: "cannot verify".
 */
export type CommitLookup = (doc: Doc) => Set<string> | null;

const UNVERIFIED: CommitLookup = () => null;

export async function boardCommits(docs: Doc[]): Promise<CommitLookup> {
  const boards = docs.filter((doc) => doc.kind === 'board');
  const found = new Map(
    await Promise.all(
      boards.map(async (doc) => {
        const board = parseBoard(doc.text);
        const hashes = board === null ? [] : committedHashes(board);
        return [doc.path, await commitsAmong(dirname(doc.path), hashes)] as const;
      }),
    ),
  );
  return (doc) => found.get(doc.path) ?? null;
}

export function boardStatusRule(context: ItemContext, commits: CommitLookup = UNVERIFIED) {
  return {
    id: 'board-status',
    standardId: '§2.3',
    appliesTo: (doc: Doc) => doc.kind === 'board',
    check(doc: Doc): Finding[] {
      const board = parseBoard(doc.text);
      if (!board) return [];
      const view = boardView(doc, context, commits(doc));
      return board.rows.flatMap((row) => checkRow(view, board, row));
    },
  };
}

export const boardStatus = boardStatusRule(UNMIGRATED);

type BoardView = {
  doc: Doc;
  migrated: boolean;
  live: ItemEntry[];
  archived: ItemEntry[] | null;
  frozenAt: number | null;
  steps: Set<number> | null;
  /** The `COMMITTED` rows' hashes that name a commit here, or null where git cannot say. */
  commits: Set<string> | null;
};

function boardView(doc: Doc, context: ItemContext, commits: Set<string> | null): BoardView {
  const migrated = doc.itemsDir !== undefined && hasItemsFolder(doc.itemsDir);
  return {
    doc,
    migrated,
    live: migrated && doc.itemsDir !== undefined ? listItemsSync(doc.itemsDir) : [],
    archived: context.archived,
    frozenAt: context.ledgerFrozenAt,
    steps: context.ledgerFrozenAt === null ? ledgerNumbers(doc) : null,
    commits,
  };
}

function committedHashes(board: Board): string[] {
  return board.rows.flatMap((row) => {
    const cell = committedCell(row.status);
    return cell === null ? [] : [cell.hash];
  });
}

const STANDALONE = new Set(['OPEN', 'IN FLIGHT', 'HELD', 'SETTLED AS NO', 'SUPERSEDED']);

function checkRow(view: BoardView, board: Board, row: BoardRow): Finding[] {
  const problem = rowProblem(view, board, row);
  return problem === null ? [] : [finding(view.doc, row.line, problem)];
}

function rowProblem(view: BoardView, board: Board, row: BoardRow): string | null {
  const status = row.status;
  if (isDone(status)) return doneProblem(view, row);
  if (isCommitted(status)) return committedProblem(view, row);
  if (!STANDALONE.has(status)) return unknownMessage(status, view.migrated);
  if (status === 'HELD') return heldProblem(board, row);
  if (status === 'SUPERSEDED') return supersededProblem(view, board, row);
  if (status === 'SETTLED AS NO') return settledProblem(view, row);
  return null;
}

function unknownMessage(status: string, migrated: boolean): string {
  const seen =
    status === '' ? 'this row carries no status' : `\`${status}\` is not a status word`;
  const record = migrated ? '<date>' : '<ledger step>';
  return `${seen} — §2.3 allows OPEN, IN FLIGHT, DONE, ${record}, COMMITTED, ${record}, <hash>, HELD, SETTLED AS NO, SUPERSEDED, and no others`;
}

function doneProblem(view: BoardView, row: BoardRow): string | null {
  const problem = recordProblem(view, row, 'DONE', doneRecord(row.status) ?? row.status);
  if (problem !== 'missing') return problem;
  return view.migrated
    ? '`DONE` must point at the record — write `DONE, <date>`, the day the item closed'
    : `\`DONE\` must point at the ledger step — write \`DONE, ${view.doc.ledgerStem} <n>\``;
}

function committedProblem(view: BoardView, row: BoardRow): string | null {
  const cell = committedCell(row.status);
  if (cell === null) return committedShape(view);
  const problem = recordProblem(view, row, 'COMMITTED', cell.record);
  if (problem === 'missing') return committedShape(view);
  if (problem !== null) return problem;
  if (view.commits === null || view.commits.has(cell.hash)) return null;
  return `\`${cell.hash}\` is not a commit in this repo — \`COMMITTED\` carries the short hash of the commit that holds the item's code`;
}

function committedShape(view: BoardView): string {
  const record = view.migrated ? '<date>' : `${view.doc.ledgerStem} <n>`;
  return `\`COMMITTED\` must carry the record and the commit — write \`COMMITTED, ${record}, <short hash>\``;
}

function recordProblem(
  view: BoardView,
  row: BoardRow,
  word: string,
  record: string,
): string | null | 'missing' {
  const cited = citedStep(record, view.doc.ledgerStem);
  if (cited !== null) return stepProblem(view, word, cited);
  const date = closedOn(record);
  if (date !== null && view.migrated) return dateProblem(view, row, word, date);
  return 'missing';
}

function stepProblem(view: BoardView, word: string, cited: Citation): string | null {
  const { doc, frozenAt, steps } = view;
  if (!cited.ours) return null;
  if (frozenAt !== null) {
    return cited.step <= frozenAt
      ? null
      : `\`${word}, ${doc.ledgerStem} ${cited.step}\` cites a step after the log froze at ${frozenAt} — a closed item now reads \`${word}, <date>\``;
  }
  if (steps === null || steps.size === 0 || steps.has(cited.step)) return null;
  const highest = Math.max(...steps);
  return `\`${word}, ${doc.ledgerStem} ${cited.step}\` cites a step the ledger does not have — its log ends at ${highest}`;
}

function closedOn(record: string): string | null {
  return record.match(/^(\d{4}-\d{2}-\d{2})$/)?.[1] ?? null;
}

function dateProblem(
  view: BoardView,
  row: BoardRow,
  word: string,
  date: string,
): string | null {
  if (!isIsoDate(date))
    return `\`${word}, ${date}\` is not a date — write the day the item closed`;
  if (findItem(view.live, row.number) !== null) return null;
  if (view.archived === null || findItem(view.archived, row.number) !== null) return null;
  return `\`${word}, ${date}\` points at item ${row.number}'s file, and there is none, live or in the archive`;
}

function isIsoDate(date: string): boolean {
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(date);
}

type Citation = { step: number; ours: boolean };

function citedStep(status: string, stem: string): Citation | null {
  const cited = status.match(new RegExp(`(\\w+\\s+)?${escaped(stem)}\\s+(\\d+)`, 'i'));
  if (!cited) return null;
  return { step: Number(cited[2]), ours: cited[1] === undefined };
}

const NAMES_SOMETHING = /\d|\/|\.\w/;

function heldProblem(board: Board, row: BoardRow): string | null {
  const cell = stripTypography(cellAt(row.cells, board.columns.waitsOn));
  if (!isEmptyCell(cell) && NAMES_SOMETHING.test(cell)) return null;
  return '`HELD` must name what it waits on in the "Waits on" column — a row number, or the artifact an external dependency turns on';
}

function supersededProblem(view: BoardView, board: Board, row: BoardRow): string | null {
  const elsewhere = row.cells.filter(
    (_, index) => index !== board.columns.status && index !== board.columns.task,
  );
  const named = [...elsewhere, itemProse(view, row.number)].join(' ');
  return /supersed|replac/i.test(named) ? null : '`SUPERSEDED` must name what replaced it';
}

function settledProblem(view: BoardView, row: BoardRow): string | null {
  if (row.number.trim() === '') return null;
  const body = itemProse(view, row.number);
  if (!/\d{4}-\d{2}-\d{2}/.test(body)) {
    return '`SETTLED AS NO` must carry its reason in a dated paragraph below the board, so it is not re-proposed';
  }
  if (explains(body)) return null;
  return "`SETTLED AS NO`'s paragraph must say why the answer was no — a date and an item number is a stamp, not a reason";
}

const REASON_WORDS = 6;

function explains(body: string): boolean {
  const prose = body
    .replaceAll(/`[^`]*`/g, ' ')
    .replaceAll(/\d{4}-\d{2}-\d{2}/g, ' ')
    .replaceAll(
      /\b(SETTLED AS NO|SUPERSEDED|IN FLIGHT|OPEN|HELD|DONE|COMMITTED|item|row)\b/gi,
      ' ',
    )
    .replaceAll(/[^A-Za-z]+/g, ' ');
  return prose.split(' ').filter((word) => word.length > 2).length >= REASON_WORDS;
}

function itemProse(view: BoardView, item: string): string {
  if (item.trim() === '') return '';
  const found = itemText(view.live, view.doc.text, item);
  return found === null ? '' : itemBody(found);
}

function ledgerNumbers(doc: Doc): Set<number> | null {
  const text = readLedger(join(dirname(doc.path), `${doc.ledgerStem}.md`));
  return text === null ? null : new Set(ledgerSteps(text).map((step) => step.number));
}

function readLedger(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function finding(doc: Doc, line: number, message: string): Finding {
  return {
    rule: 'board-status',
    standardId: '§2.3',
    file: doc.path,
    line,
    message,
    fixable: false,
  };
}
