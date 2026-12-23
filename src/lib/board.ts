import { proseLines } from './markdown.ts';

export type BoardColumns = {
  number: number;
  task: number;
  status: number;
  model: number;
  lane: number;
  waitsOn: number;
  files: number;
};

export type BoardRow = {
  cells: string[];
  text: string;
  line: number;
  number: string;
  status: string;
};

export type Board = { columns: BoardColumns; header: string[]; rows: BoardRow[] };

export function parseBoard(markdown: string): Board | null {
  const lines = proseLines(markdown);
  const index = lines.findIndex(({ text }) => isHeaderRow(text));
  const headerLine = lines[index];
  if (!headerLine) return null;

  const header = cellsOf(headerLine.text);
  const columns = headerColumns(header);
  const rows: BoardRow[] = [];
  let previous = headerLine.line;

  for (const line of lines.slice(index + 1)) {
    if (line.line !== previous + 1 || !line.text.trimStart().startsWith('|')) break;
    previous = line.line;
    const cells = cellsOf(line.text);
    if (!isSeparator(cells)) rows.push(rowOf(cells, line.text, line.line, columns));
  }
  return { columns, header, rows };
}

function rowOf(cells: string[], text: string, line: number, columns: BoardColumns): BoardRow {
  return {
    cells,
    text,
    line,
    number: cellAt(cells, columns.number),
    status: stripTypography(cellAt(cells, columns.status)),
  };
}

export function cellAt(cells: string[], column: number): string {
  return column >= 0 ? (cells[column] ?? '') : '';
}

export function cellsOf(text: string): string[] {
  return text
    .split('|')
    .slice(1, -1)
    .map((c) => c.trim());
}

function headerColumns(cells: string[]): BoardColumns {
  const names = cells.map((c) => c.toLowerCase());
  return {
    number: names.indexOf('#'),
    task: names.indexOf('task'),
    status: names.indexOf('status'),
    model: names.indexOf('model'),
    lane: names.indexOf('lane'),
    waitsOn: names.findIndex((n) => n.startsWith('waits')),
    files: names.findIndex((n) => n.startsWith('files')),
  };
}

function isHeaderRow(text: string): boolean {
  return /\|\s*#\s*\|/.test(text) && /status/i.test(text);
}

export function stripTypography(cell: string): string {
  return cell.replaceAll('`', '').trim();
}

function isSeparator(cells: string[]): boolean {
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell));
}

export function isEmptyCell(cell: string | undefined): boolean {
  const value = stripTypography(cell ?? '');
  return value === '' || /^[—-](\s*\(.*\))?$/s.test(value);
}

export function rowByNumber(board: Board, number: string): BoardRow | null {
  return board.rows.find((row) => row.number === number.trim()) ?? null;
}

export function withStatus(row: BoardRow, columns: BoardColumns, status: string): string {
  const parts = row.text.split('|');
  const target = columns.status + 1;
  const original = parts[target];
  if (original === undefined) return row.text;

  const [, leading = ' ', trailing = ' '] = original.match(/^(\s*).*?(\s*)$/s) ?? [];
  parts[target] = `${leading}${status}${trailing}`;
  return parts.join('|');
}

export function ownedFiles(cell: string): string[] {
  return ownedTokens(cell)
    .filter((token) => token.kind === 'path' || /[./]/.test(token.text))
    .map((token) => token.text);
}

export type OwnedToken = { text: string; kind: 'path' | 'glob' | 'prose' };

const SEGMENT = /^[A-Za-z0-9._()[\]@+-]+$/;

export function ownedTokens(cell: string): OwnedToken[] {
  if (isEmptyCell(cell) || /^nothing\b/i.test(stripTypography(cell))) return [];
  return splitOutside(cell)
    .map((part) => withoutNote(stripTypography(part)))
    .filter((text) => text !== '')
    .map((text) => ({ text, kind: tokenKind(text) }));
}

function splitOutside(cell: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let code = false;
  let start = 0;
  for (let i = 0; i < cell.length; i++) {
    const char = cell[i] ?? '';
    if (char === '`') code = !code;
    if (code) continue;
    depth = Math.max(0, depth + nesting(char));
    if (depth === 0 && (char === ',' || char === ';')) {
      parts.push(cell.slice(start, i));
      start = i + 1;
    }
  }
  return [...parts, cell.slice(start)];
}

function nesting(char: string): number {
  if (char === '(' || char === '{') return 1;
  return char === ')' || char === '}' ? -1 : 0;
}

function withoutNote(text: string): string {
  return text.replace(/\s+\([^()]*\)$/, '').trim();
}

function tokenKind(text: string): OwnedToken['kind'] {
  if (/\s/.test(text)) return 'prose';
  if (/[*?{}]/.test(text) || text.split('/').includes('...')) return 'glob';
  return isRepoPath(text) ? 'path' : 'prose';
}

function isRepoPath(text: string): boolean {
  const segments = (text.endsWith('/') ? text.slice(0, -1) : text).split('/');
  return segments.every((s) => s !== '.' && s !== '..' && SEGMENT.test(s));
}

export function sharedFiles(left: string, right: string): string[] {
  const theirs = ownedFiles(right);
  const shared = ownedFiles(left).flatMap((mine) =>
    theirs.flatMap((other) => {
      if (mine === other || (mine.endsWith('/') && other.startsWith(mine))) return [other];
      return other.endsWith('/') && mine.startsWith(other) ? [mine] : [];
    }),
  );
  return [...new Set(shared)];
}

export function inFlight(status: string): boolean {
  return status.startsWith('IN FLIGHT');
}
