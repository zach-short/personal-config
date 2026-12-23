import { type Dirent, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readdir, readText } from './disk.ts';
import { insideGit } from './git.ts';
import { numberedSection } from './markdown.ts';
import { expandHome } from './paths.ts';
import { readArchiveHome, readLedgerFrozenAt } from './repo-config.ts';

export type ItemEntry = { name: string; text: string };

export type ItemText =
  | { from: 'file'; name: string; text: string }
  | { from: 'section'; text: string };

export const SLUG_MAX = 48;

const EMPTY_SLUG = 'item';

export function slugOf(title: string): string {
  const full = title
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '');
  if (full === '') return EMPTY_SLUG;
  return cutAtHyphen(full, SLUG_MAX);
}

function cutAtHyphen(slug: string, max: number): string {
  if (slug.length <= max) return slug;
  if (slug[max] === '-') return slug.slice(0, max);
  const lastHyphen = slug.lastIndexOf('-', max);
  return lastHyphen > 0 ? slug.slice(0, lastHyphen) : slug.slice(0, max);
}

export function itemFileName(number: string, title: string): string {
  return `${number.trim()}-${slugOf(title)}.md`;
}

export function isItemFor(name: string, number: string): boolean {
  return name.startsWith(`${number.trim()}-`) && name.endsWith('.md');
}

export function findItem(listing: ItemEntry[], number: string): ItemEntry | null {
  const sorted = [...listing].sort((a, b) => a.name.localeCompare(b.name));
  return sorted.find((entry) => isItemFor(entry.name, number)) ?? null;
}

export function itemText(listing: ItemEntry[], board: string, number: string): ItemText | null {
  const file = findItem(listing, number);
  if (file) return { from: 'file', name: file.name, text: file.text };
  const section = numberedSection(board, number);
  if (!section) return null;
  return { from: 'section', text: `${section.heading}\n${section.body}` };
}

export function itemBody(item: ItemText): string {
  const lines = item.text.split('\n');
  return /^#{1,4}\s/.test(lines[0] ?? '') ? lines.slice(1).join('\n') : item.text;
}

const ITEM_NAME = /^(\d+(?:\.\d+)?)-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;

export function isItemName(name: string): boolean {
  return ITEM_NAME.test(name);
}

export function itemNumberOf(name: string): string | null {
  return name.match(/^(\d+(?:\.\d+)?)-/)?.[1] ?? null;
}

export function headingNumberOf(text: string): string | null {
  return text.match(/^#\s+(\d+(?:\.\d+)?)[.):]/)?.[1] ?? null;
}

export function nextFreeItem(rows: string[], live: ItemEntry[], archived: ItemEntry[]): number {
  const taken = [
    ...rows,
    ...[...live, ...archived].map((entry) => itemNumberOf(entry.name) ?? ''),
  ].map((number) => Math.floor(Number.parseFloat(number)));
  return Math.max(0, ...taken.filter(Number.isFinite)) + 1;
}

export function hasItemsFolder(dir: string): boolean {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function markdownFileNames(entries: readonly Dirent[]): string[] {
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => entry.name)
    .sort();
}

export function listItemsSync(dir: string): ItemEntry[] {
  let names: string[];
  try {
    names = markdownFileNames(readdirSync(dir, { withFileTypes: true }));
  } catch {
    return [];
  }
  return names.map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8') }));
}

export async function listItems(dir: string): Promise<ItemEntry[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const names = markdownFileNames(entries);
  return Promise.all(
    names.map(async (name) => ({ name, text: await readText(join(dir, name)) })),
  );
}

export type ItemContext = {
  archived: ItemEntry[] | null;
  ledgerFrozenAt: number | null;
  git: boolean;
};

export const UNMIGRATED: ItemContext = { archived: null, ledgerFrozenAt: null, git: true };

export async function loadItemContext(root: string, itemsName: string): Promise<ItemContext> {
  const ledgerFrozenAt = await readLedgerFrozenAt(root);
  const git = await insideGit(root);
  const home = await readArchiveHome(root);
  if (home === null || !hasItemsFolder(expandHome(home)))
    return { archived: null, ledgerFrozenAt, git };
  return { archived: await listItems(join(expandHome(home), itemsName)), ledgerFrozenAt, git };
}
