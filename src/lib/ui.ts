import type { Writable } from 'node:stream';
import * as p from '@clack/prompts';
import { diffLines } from './diff.ts';
import { contractHome } from './paths.ts';
import type { RepoScan } from './types.ts';
import type { PlannedChange } from './write-plan.ts';

export type Sink = (line: string) => void;

function toConsole(line: string): void {
  console.log(line);
}

let sink: Sink = toConsole;

export function setSink(next: Sink | null): void {
  sink = next ?? toConsole;
}

export function say(line = ''): void {
  sink(line);
}

export function sayError(line: string): void {
  console.error(line);
}

export function note(body: string, title: string): void {
  if (sink === toConsole) {
    p.note(body, title);
    return;
  }
  sink(title);
  sink(body);
}

export function clearScreen(out: Writable = process.stdout): void {
  out.write('\x1b[2J\x1b[H');
}

export function drawScreen(text: string, out: Writable = process.stdout): void {
  clearScreen(out);
  out.write(`${text}\n`);
}

export function short(path: string): string {
  return contractHome(path);
}

const FOLDER_LIST_MAX = 12;

export function targetList(scans: RepoScan[], where: string, max = FOLDER_LIST_MAX): string {
  const repos = scans.filter((s) => s.kind === 'git');
  const folders = scans.filter((s) => s.kind === 'folder');
  const sections = [
    ...(repos.length > 0 ? [scanTable('repo', repos)] : []),
    ...(folders.length > 0 ? [folderSection(folders, max)] : []),
  ];
  return [`\n${foundLine(repos.length, folders.length, where)}\n`, sections.join('\n\n')].join(
    '\n',
  );
}

function foundLine(repos: number, folders: number, where: string): string {
  const counted = [
    ...(repos > 0 || folders === 0 ? [`${repos} repo(s)`] : []),
    ...(folders > 0 ? [`${folders} folder(s)`] : []),
  ];
  return `Found ${counted.join(' and ')} under ${where}:`;
}

function folderSection(folders: RepoScan[], max: number): string {
  const shown = folders.slice(0, max);
  const rest = folders.length - shown.length;
  const table = scanTable('folder', shown);
  return rest > 0 ? `${table}\n  … and ${rest} more` : table;
}

function scanTable(heading: string, scans: RepoScan[]): string {
  const rows = scans.map((s) => {
    const langs = s.languages.join('+') || '—';
    const docs = s.existingDocs.length > 0 ? s.existingDocs.join(',') : '—';
    return `  ${s.name.padEnd(22)} ${langs.padEnd(18)} ${(s.packageManager ?? '—').padEnd(6)} ${
      s.hasCi ? 'CI' : '  '
    }  ${docs}`;
  });
  return [
    `  ${heading.padEnd(22)} ${'languages'.padEnd(18)} ${'pm'.padEnd(6)}      existing`,
    ...rows,
  ].join('\n');
}

export function previewTree(changes: PlannedChange[]): string {
  const groups = new Map<string, PlannedChange[]>();
  for (const change of changes) {
    const key = groupOf(change.file.path);
    groups.set(key, [...(groups.get(key) ?? []), change]);
  }

  const lines: string[] = [];
  for (const [group, items] of groups) {
    lines.push(group);
    for (const item of items) {
      lines.push(`  ${leafOf(item.file.path)}  — ${item.file.label}  [${markOf(item)}]`);
    }
  }
  return lines.join('\n');
}

function markOf(change: PlannedChange): string {
  const refusal = refusalMark(change);
  if (refusal !== null) return refusal;
  if (change.before.length === 0) return 'new';
  if (change.before === change.after) return modeMark(change);
  return change.summary;
}

function refusalMark(change: PlannedChange): string | null {
  if (change.guard === 'no-stamp') return 'no stamp — left alone';
  if (change.guard === 'kept') return 'kept — your record, written once';
  if (change.guard === 'edited') return 'edited since written — left alone';
  return null;
}

function modeMark(change: PlannedChange): string {
  return change.chmod === undefined ? change.summary : `mode → ${change.chmod.toString(8)}`;
}

function groupOf(path: string): string {
  const shortened = short(path);
  const cut = shortened.lastIndexOf('/');
  return cut === -1 ? '.' : shortened.slice(0, cut);
}

function leafOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

export function renderDiff(change: PlannedChange, maxLines = 40): string {
  const refusal = refusalMark(change);
  if (refusal !== null) return `${short(change.file.path)}: ${refusal}`;
  if (change.before === change.after)
    return `${short(change.file.path)}: ${unchangedNote(change)}`;
  const lines = diffLines(change.before, change.after);
  const shown = lines.slice(0, maxLines).map((l) => `${l.kind} ${l.text}`);
  const rest = lines.length - shown.length;
  const tail = rest > 0 ? [`… ${rest} more lines`] : [];
  return [`--- ${short(change.file.path)}`, ...shown, ...tail].join('\n');
}

function unchangedNote(change: PlannedChange): string {
  if (change.chmod === undefined) return 'unchanged';
  return `contents unchanged; mode → ${change.chmod.toString(8)}`;
}
