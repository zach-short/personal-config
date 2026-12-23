const SEPARATOR = String.raw`\s*[,—-]\s*`;

const HASH = '([0-9a-f]{7,40})(?![0-9a-z])';

const DONE = new RegExp(`^DONE${SEPARATOR}(.+)$`);

const COMMITTED = new RegExp(`^COMMITTED${SEPARATOR}(.+?)\\s*,\\s*${HASH}\\s*(.*)$`);

export function isDone(status: string): boolean {
  return status.startsWith('DONE');
}

export function isCommitted(status: string): boolean {
  return status.startsWith('COMMITTED');
}

export function isClosed(status: string): boolean {
  return isDone(status) || isCommitted(status);
}

export function doneRecord(status: string): string | null {
  return status.match(DONE)?.[1]?.trim() ?? null;
}

export type CommittedCell = { record: string; hash: string; rest: string };

export function committedCell(status: string): CommittedCell | null {
  const match = status.match(COMMITTED);
  if (!match) return null;
  const [, record = '', hash = '', rest = ''] = match;
  return { record: record.trim(), hash, rest: rest.trim() };
}

/**
 * Whether a closed row may leave the live board, the one answer `fold` and `unfolded` must share.
 *
 * Where git holds the work, only `COMMITTED`: a `DONE` item's file is the only way to rebuild it
 * until the owner's commit exists. Where no `.git` sits at or above the root, no commit will ever
 * exist, so `DONE` is final and that reason is gone (standard 2.2.0). Without this a folder's
 * rows stop at `DONE` and its board grows without limit, which is the cost §2.1 exists to stop.
 */
export function isFoldable(status: string, git: boolean): boolean {
  return isCommitted(status) || (!git && isDone(status));
}
