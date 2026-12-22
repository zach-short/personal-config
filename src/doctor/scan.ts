import { basename, dirname, join } from 'node:path';
import { readdir, readText } from '../lib/disk.ts';
import { type Line, eachLine as linesOf, proseLines as proseOf } from '../lib/markdown.ts';
import { DEFAULT_DOC_NAMES, type DocNames, docStem, readDocNames } from '../lib/repo-config.ts';

export type DocKind =
  | 'ledger'
  | 'board'
  | 'standard'
  | 'conventions'
  | 'archive-index'
  | 'project'
  | 'docs-index'
  | 'item'
  | 'other';

export type Doc = {
  path: string;
  kind: DocKind;
  text: string;
  lines: string[];
  isTemplate: boolean;
  ledgerStem: string;
  itemsDir?: string;
};

export function isTemplateSource(path: string): boolean {
  const normalized = path.replaceAll('\\', '/');
  return (
    normalized.startsWith('templates/') ||
    normalized.includes('/templates/') ||
    normalized.startsWith('standard/') ||
    normalized.includes('/standard/') ||
    normalized.includes('.boilerplate.')
  );
}

export function eachLine(doc: Doc): Line[] {
  return linesOf(doc.text);
}

export function proseLines(doc: Doc): Line[] {
  return proseOf(doc.text);
}

const NAMES: Array<[RegExp, DocKind]> = [
  [/^HANDOFF\.md$/, 'ledger'],
  [/^PASSOFF\.md$/, 'board'],
  [/^AGENT-PRACTICES(\.local|\.boilerplate|\.short)?\.md$/, 'standard'],
  [/^agent-practices.*\.md$/, 'standard'],
  [/^conventions-.*\.md$/, 'conventions'],
  [/^INDEX\.md$/, 'archive-index'],
  [/^(SCOPE|DESIGN|PLAN|RUNTIME-PASS)\.md$/, 'project'],
];

const IN_PROGRESS = /(^|\/)incomplete\/.+\.md$/;

const DOCS_INDEX = /(^|\/)docs\/README\.md$/i;

export function kindOf(
  path: string,
  names: DocNames = DEFAULT_DOC_NAMES,
  itemsDir?: string,
): DocKind {
  if (itemsDir !== undefined && dirname(path) === itemsDir) return 'item';
  const name = basename(path);
  if (name === names.ledger) return 'ledger';
  if (name === names.board) return 'board';

  // Path before name: a Profile P repo keeps whatever it likes inside an effort's folder, and
  // all of it is a doc the prose rules apply to. Before 2026-09-15 they all landed in `other`,
  // which every rule skips, so a Profile P repo was walked and nothing applied to anything.
  const normalized = path.replaceAll('\\', '/');
  if (IN_PROGRESS.test(normalized)) return 'project';
  if (DOCS_INDEX.test(normalized)) return 'docs-index';

  return NAMES.find(([pattern]) => pattern.test(name))?.[1] ?? 'other';
}

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  'vendor',
  'worktrees',
]);

export async function collectDocs(root: string, depth = 4): Promise<Doc[]> {
  const [paths, names] = await Promise.all([walk(root, depth), readDocNames(root)]);
  const ledgerStem = docStem(names.ledger);
  const itemsDir = join(root, names.items);
  return Promise.all(
    paths.map(async (path) => {
      const text = await readText(path);
      const kind = kindOf(path, names, itemsDir);
      return {
        path,
        kind,
        text,
        lines: text.split('\n'),
        isTemplate: isTemplateSource(path),
        ledgerStem,
        itemsDir: kind === 'board' ? join(dirname(path), names.items) : itemsDir,
      };
    }),
  );
}

async function walk(dir: string, depth: number): Promise<string[]> {
  if (depth < 0) return [];
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const found: string[] = [];

  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) found.push(...(await walk(path, depth - 1)));
    } else if (entry.name.endsWith('.md')) {
      found.push(path);
    }
  }
  return found;
}

export function stripMentions(text: string): string {
  return text.replaceAll(/`[^`]*`/g, '').replaceAll(/"[\w -]{1,20}"/g, '');
}
