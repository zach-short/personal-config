import { basename, join } from 'node:path';
import { confirmWrite } from '../lib/ask.ts';
import {
  type Board,
  type BoardRow,
  cellAt,
  inFlight,
  isEmptyCell,
  ownedFiles,
  parseBoard,
  rowByNumber,
  sharedFiles,
  stripTypography,
  withStatus,
} from '../lib/board.ts';
import { today } from '../lib/date.ts';
import { exists, readText } from '../lib/disk.ts';
import { type DocRoots, docRoots } from '../lib/doc-roots.ts';
import {
  hasItemsFolder,
  type ItemEntry,
  itemText,
  listItems,
  loadItemContext,
  nextFreeItem,
} from '../lib/items.ts';
import { withLock } from '../lib/lock.ts';
import { numberedSection } from '../lib/markdown.ts';
import { readDocNames } from '../lib/repo-config.ts';
import type { Cli } from '../lib/types.ts';
import { say, sayError, short } from '../lib/ui.ts';
import { commitPlan, resolvePlan, willWrite } from '../lib/write-plan.ts';
import { edit } from '../render/context.ts';

const USAGE = [
  'usage: personal-config passoff next [--json]',
  '       personal-config passoff show <n> [--json]',
  '       personal-config passoff claim <n>',
].join('\n');

/**
 * The shape `--json` prints, as a version a reader checks before it reads a field. Any change to
 * a field's name, type or meaning bumps it, and the `passoff` section of REFERENCE.md says what changed.
 * 1: the first shape (row 123, 2026-10-17).
 */
export const PASSOFF_JSON_SCHEMA = 1;

const CLAIM_MARK = 'Claimed `IN FLIGHT`';

const CLAIM_LOCK = '.personal-config.claim.lock';

type Loaded = {
  config: string;
  path: string;
  text: string;
  board: Board;
  itemsDir: string;
  items: ItemEntry[];
};

export async function runPassoff(cli: Cli): Promise<number> {
  const [sub, argument] = cli.paths;
  if (sub !== 'next' && sub !== 'show' && sub !== 'claim') return refuse(USAGE, cli.json);
  if (sub === 'claim' && cli.json)
    return refuse(`--json is for next and show.\n${USAGE}`, true);

  // From a linked worktree the board is the main checkout's, unless the repo commits its board
  // and the worktree carries its own copy: a claim marks the board this checkout's sessions read.
  // `--json` reads the same board, so the banner and wk see the rows `claim` writes.
  const roots = await docRoots(process.cwd());
  if (sub !== 'claim') {
    const loaded = await loadBoard(roots);
    if (typeof loaded === 'string') return refuse(loaded, cli.json);
    return sub === 'next' ? printNext(loaded, cli.json) : printShow(loaded, argument, cli.json);
  }
  return withLock(join(roots.docs, CLAIM_LOCK), async () => {
    const loaded = await loadBoard(roots);
    return typeof loaded === 'string' ? refuse(loaded) : claim(cli, loaded, argument);
  });
}

async function loadBoard({ config, docs }: DocRoots): Promise<Loaded | string> {
  const { board: name, items: itemsName } = await readDocNames(config);
  const path = join(docs, name);
  if (!(await exists(path))) {
    return `${short(path)} is not there — this repo keeps no board, or \`personal-config setup\` has not run here.`;
  }

  const text = await readText(path);
  const board = parseBoard(text);
  if (!board || board.rows.length === 0) {
    return `${short(path)} has no board table — §2.1 opens it with a \`| # | Task | Status | … |\` header.`;
  }
  const itemsDir = join(docs, itemsName);
  return { config, path, text, board, itemsDir, items: await listItems(itemsDir) };
}

async function printNext(loaded: Loaded, json: boolean): Promise<number> {
  const { path, board } = loaded;
  const open = board.rows.filter((row) => row.status === 'OPEN');
  const first = open[0];
  if (json) return printNextJson(loaded, first, open.slice(1));
  if (!first) return nothingOpen(board, path);

  printRow(loaded, first);
  if (open.length > 1) {
    say(
      `Also open: ${open
        .slice(1)
        .map((row) => row.number)
        .join(', ')}.`,
    );
  }
  const free = await nextFree(loaded);
  if (free) say(freeLine(loaded, free));
  return 0;
}

function printRow(loaded: Loaded, row: BoardRow): void {
  say(summary(loaded.board, row));
  for (const line of warnings(loaded.board, row)) say(line);
  say(`\n${prompt(loaded, row)}`);
  if (row.status === 'OPEN')
    say(`\nTo take it: \`personal-config passoff claim ${row.number}\``);
}

function printShow(loaded: Loaded, number: string | undefined, json: boolean): number {
  if (number === undefined) return refuse(USAGE, json);
  const row = rowByNumber(loaded.board, number);
  if (!row) return refuse(noSuchRow(loaded.board, number), json);
  if (json)
    say(JSON.stringify({ schema: PASSOFF_JSON_SCHEMA, ...rowJson(loaded, row) }, null, 2));
  else printRow(loaded, row);
  return 0;
}

function noSuchRow(board: Board, number: string): string {
  return `No item ${number} on the board. It has: ${board.rows.map((r) => r.number).join(', ')}.`;
}

type Free = { next: number; archiveRead: boolean };

async function nextFree({ config, board, itemsDir, items }: Loaded): Promise<Free | null> {
  if (!hasItemsFolder(itemsDir)) return null;
  const { archived } = await loadItemContext(config, basename(itemsDir));
  const rows = board.rows.map((row) => row.number);
  return { next: nextFreeItem(rows, items, archived ?? []), archiveRead: archived !== null };
}

function freeLine({ itemsDir }: Loaded, { next, archiveRead }: Free): string {
  const unread = archiveRead
    ? ''
    : ' The archive could not be read, so check it before taking it.';
  return `A new item takes number ${next}: the highest of the board, ${basename(itemsDir)}/ and the archive's.${unread}`;
}

/**
 * One row as `--json` prints it. Each field is what the text output prints for that row, so a
 * reader and a person see the same board: `number` is the `#` cell as written, a label and not
 * an integer (`1.5` is a row), and an empty cell is `""` where the text prints `—`.
 */
type RowJson = {
  number: string;
  task: string;
  status: string;
  model: string;
  lane: string;
  waitsOn: string;
  files: string[];
  itemFile: string | null;
  prompt: string | null;
};

function rowJson(loaded: Loaded, row: BoardRow): RowJson {
  const { columns } = loaded.board;
  const at = (column: number) => stripTypography(cellAt(row.cells, column));
  const found = promptOf(loaded, row);
  return {
    number: row.number,
    task: cellAt(row.cells, columns.task),
    status: row.status,
    model: at(columns.model),
    lane: at(columns.lane),
    waitsOn: at(columns.waitsOn),
    files: ownedFiles(cellAt(row.cells, columns.files)),
    itemFile: found?.file ?? null,
    prompt: found?.text ?? null,
  };
}

/**
 * The next `OPEN` row's object with what `next` prints after it. With nothing open every row
 * field is `null` (and `files` empty), so the shape a reader parses is the same either way.
 * `nextFree` is `null` on a 1.x repo, and when the archive could not be read: a number this tool
 * cannot vouch for would be used without the warning the text output carries.
 */
async function printNextJson(
  loaded: Loaded,
  row: BoardRow | undefined,
  rest: BoardRow[],
): Promise<number> {
  const free = await nextFree(loaded);
  if (free && !free.archiveRead) sayError(freeLine(loaded, free));
  say(
    JSON.stringify(
      {
        schema: PASSOFF_JSON_SCHEMA,
        ...(row ? rowJson(loaded, row) : NO_ROW),
        alsoOpen: rest.map((other) => other.number),
        nextFree: free?.archiveRead ? free.next : null,
        collisions: row ? collidingRows(loaded.board, row) : [],
      },
      null,
      2,
    ),
  );
  return 0;
}

const NO_ROW = {
  number: null,
  task: null,
  status: null,
  model: null,
  lane: null,
  waitsOn: null,
  files: [],
  itemFile: null,
  prompt: null,
} as const;

function nothingOpen(board: Board, path: string): number {
  const flight = board.rows.filter((row) => inFlight(row.status));
  say(`No \`OPEN\` item on ${short(path)}.`);
  if (flight.length > 0) {
    say(`In flight: ${flight.map((row) => `${row.number} (${task(board, row)})`).join(', ')}.`);
  }
  return 0;
}

function summary(board: Board, row: BoardRow): string {
  const at = (column: number) => stripTypography(cellAt(row.cells, column)) || '—';
  return [
    `item ${row.number} — ${task(board, row)}`,
    `  Model: ${at(board.columns.model)} · Lane: ${at(board.columns.lane)} · Waits on: ${at(board.columns.waitsOn)}`,
    `  Files it owns: ${at(board.columns.files)}`,
  ].join('\n');
}

function task(board: Board, row: BoardRow): string {
  return cellAt(row.cells, board.columns.task) || '(untitled)';
}

function warnings(board: Board, row: BoardRow): string[] {
  const waits = cellAt(row.cells, board.columns.waitsOn);
  const held = isEmptyCell(waits)
    ? []
    : [
        `\nThis item waits on: ${waits}. Check that before starting it — the board says so, not this tool.`,
      ];
  return [...held, ...collisions(board, row)];
}

function collisions(board: Board, row: BoardRow): string[] {
  return collidingRows(board, row).map(
    ({ number, files }) =>
      `\nCollision: item ${number} is IN FLIGHT and owns ${files.join(', ')} too.`,
  );
}

type Collision = { number: string; files: string[] };

function collidingRows(board: Board, row: BoardRow): Collision[] {
  const mine = cellAt(row.cells, board.columns.files);
  return board.rows
    .filter((other) => inFlight(other.status))
    .flatMap((other) => {
      const files = sharedFiles(mine, cellAt(other.cells, board.columns.files));
      return files.length === 0 ? [] : [{ number: other.number, files }];
    });
}

function prompt(loaded: Loaded, row: BoardRow): string {
  const found = promptOf(loaded, row);
  if (!found) {
    return `This item has no prompt section below the board. §2.1 asks for one — a row alone is not enough to start from.`;
  }
  return found.file === null
    ? found.text
    : [`From ${short(found.file)}:`, '', found.text].join('\n');
}

function promptOf(
  { text, items, itemsDir }: Loaded,
  row: BoardRow,
): { file: string | null; text: string } | null {
  const item = itemText(items, text, row.number);
  if (!item) return null;
  if (item.from === 'file') {
    return { file: join(itemsDir, item.name), text: item.text.replace(/\n+$/, '') };
  }
  return { file: null, text: item.text.replace(/\s*\n-{3,}\s*$/, '').replace(/\n+$/, '') };
}

async function claim(cli: Cli, loaded: Loaded, number: string | undefined): Promise<number> {
  if (number === undefined) return refuse(USAGE);
  const row = claimable(loaded.board, number, cli.force);
  if (typeof row === 'string') return refuse(row);

  const targets = claimed(loaded, row);
  const changes = await resolvePlan(
    targets.map((target) => ({
      ...edit(target.path, `${target.label} — item ${number} claimed`, target.after),
      inPlace: true as const,
    })),
  );
  if (changes.length === 0) return refuse('nothing to write.');
  const kept = targets.find((target, index) => {
    const change = changes[index];
    return target.edits.length > 0 && change !== undefined && !willWrite(change);
  });
  if (kept)
    return refuse(`${short(kept.path)} would not be written (${guardOf(changes, kept)}).`);
  // The lock in `runPassoff` keeps two claims from this tool apart. An editor or another tool
  // can still write between the parse and this re-read; comparing the two turns that from a
  // silent lost update into a refusal. Both files are guarded, because a claim note lost from
  // either is the same bug.
  const moved = targets.find((target, index) => changes[index]?.before !== target.before);
  if (moved)
    return refuse(`${short(moved.path)} changed while this was reading it. Run it again.`);

  say(targets.map((target) => preview(target.path, target.edits)).join('\n'));
  if (cli.dryRun) {
    say('\n--dry-run: nothing was written.');
    return 0;
  }
  if (!(await confirmWrite(`Mark item ${number} IN FLIGHT?`, cli.force))) {
    say('Nothing was written.');
    return 0;
  }
  const result = await commitPlan(changes);
  say(`\nClaimed item ${number}. Wrote ${result.written.length} file(s).`);
  if (result.manifest) say('`personal-config undo` restores what this changed.');
  return 0;
}

function claimable(board: Board, number: string, force: boolean): BoardRow | string {
  const row = rowByNumber(board, number);
  if (!row) return noSuchRow(board, number);
  if (row.status !== 'OPEN') {
    return `Item ${number} is \`${row.status}\`. Only an \`OPEN\` item can be claimed (§2.3).`;
  }
  const clash = collisions(board, row);
  return clash.length > 0 && !force
    ? `${clash.join('\n').trim()}\nClaim it anyway with --force.`
    : row;
}

type Edit = { line: number; before: string | null; after: string };

function preview(path: string, edits: Edit[]): string {
  return [
    `--- ${short(path)}`,
    ...edits.flatMap((change) => [
      `  line ${change.line}${change.before === null ? ' (new)' : ''}`,
      ...(change.before === null ? [] : [`    - ${change.before}`]),
      `    + ${change.after}`,
    ]),
  ].join('\n');
}

type Target = { path: string; label: string; before: string; after: string; edits: Edit[] };

function claimed(loaded: Loaded, row: BoardRow): Target[] {
  const { path, text, board, items, itemsDir } = loaded;
  const lines = text.split('\n');
  const backticked = cellAt(row.cells, board.columns.status).includes('`');
  const updated = withStatus(row, board.columns, backticked ? '`IN FLIGHT`' : 'IN FLIGHT');
  lines[row.line - 1] = updated;
  const status: Edit = { line: row.line, before: row.text, after: updated };

  const item = itemText(items, text, row.number);
  if (item?.from !== 'file') return [noteInSection(path, text, lines, row, status)];
  const boardOnly = {
    path,
    label: 'board',
    before: text,
    after: lines.join('\n'),
    edits: [status],
  };
  return [boardOnly, noteInFile(join(itemsDir, item.name), item.text)];
}

function noteInSection(
  path: string,
  before: string,
  lines: string[],
  row: BoardRow,
  status: Edit,
): Target {
  const section = numberedSection(lines.join('\n'), row.number);
  const note =
    section && !section.body.includes(CLAIM_MARK)
      ? claimNote(lines, section.start)
      : { lines, edits: [] };
  return {
    path,
    label: 'board',
    before,
    after: note.lines.join('\n'),
    edits: [status, ...note.edits],
  };
}

function noteInFile(path: string, before: string): Target {
  const lines = before.split('\n');
  const note = before.includes(CLAIM_MARK) ? { lines, edits: [] } : claimNote(lines, 1);
  return { path, label: 'item file', before, after: note.lines.join('\n'), edits: note.edits };
}

function claimNote(lines: string[], heading: number): { lines: string[]; edits: Edit[] } {
  const note = `> **${CLAIM_MARK} ${today()}.**`;
  return {
    lines: [...lines.slice(0, heading), '', note, ...lines.slice(heading)],
    edits: [{ line: heading + 2, before: null, after: note }],
  };
}

function guardOf(changes: Awaited<ReturnType<typeof resolvePlan>>, target: Target): string {
  return changes.find((change) => change.file.path === target.path)?.guard ?? 'unchanged';
}

function refuse(message: string, json = false): number {
  if (json) sayError(message);
  else say(message);
  return 1;
}
