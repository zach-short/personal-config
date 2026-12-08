import { basename, dirname, join } from 'node:path';
import { readdir, readText } from '../lib/disk.ts';
import { type Line, eachLine as linesOf, proseLines as proseOf } from '../lib/markdown.ts';
import { DEFAULT_DOC_NAMES, type DocNames, docStem, readDocNames } from '../lib/repo-config.ts';

export type DocKind =
  | 'ledger'
  /**
   * Row 134 — a file with the ledger's name in a folder below the root `doctor` was given. The
   * prose rules read it; the three ledger rules do not, because an archive keeps old briefs
   * under that name and their numbered lists are not a step log.
   */
  | 'ledger-namesake'
  | 'board'
  | 'standard'
  | 'conventions'
  | 'archive-index'
  /** §2.2 — a Profile P effort's `SCOPE.md`, `DESIGN.md`, `PLAN.md` or `RUNTIME-PASS.md`. */
  | 'project'
  /** §8.2 — the docs index, which is the one map of a docs tree. */
  | 'docs-index'
  /** Per-item-board D1 — one board item's file, directly inside the root's items folder. */
  | 'item'
  | 'other';

export type Doc = {
  path: string;
  kind: DocKind;
  text: string;
  lines: string[];
  /** A source template: unfilled by construction, so the prose rules do not apply to it. */
  isTemplate: boolean;
  /** How this repo cites its ledger — `HANDOFF` unless §0.2 adopted another name. */
  ledgerStem: string;
  /**
   * The root's items folder (D7), so a rule handed the board can find the files beside it.
   * Absent on a doc that was not walked from a root, which has no folder to point at.
   */
  itemsDir?: string;
};

/**
 * `templates/` exists to hold `{{TOKENS}}`, and both standards under `standard/` quote R1's own
 * trigger words while defining R1 — the short one carries tokens as well, since it has no Part 0
 * and is filled entirely at render time. Checking any of them for filled-ness is checking a
 * stencil for being a drawing. An *adapted* copy in a real repo is still checked.
 */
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

/**
 * Both reads delegate to `src/lib/markdown.ts`, which is where the commands read the same files
 * from. A rule that numbered its lines differently from the command acting on them would cite a
 * `file:line` that command could not find.
 */
export function eachLine(doc: Doc): Line[] {
  return linesOf(doc.text);
}

/** Lines inside fenced blocks are code, and most rules are about prose. */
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

/** §2.2 puts one folder per open effort under `incomplete/`; every doc in one is a project doc. */
const IN_PROGRESS = /(^|\/)incomplete\/.+\.md$/;

/** §8.2's docs index. The repo's own root `README.md` is not one, hence the required folder. */
const DOCS_INDEX = /(^|\/)docs\/README\.md$/i;

/**
 * The adopted names win over the table, so a repo whose ledger is `NOTES.md` gets the ledger
 * rules; the table still runs, so a repo keeping both files is not made to choose.
 *
 * An item is decided by folder before any name, because the folder is what makes it one: a
 * file in `passoff/` with a name outside the `<n>-<slug>.md` shape is still an item, and
 * `item-files` is what reports the name. Only a file *directly* inside counts, so a nested
 * folder there is not swept in.
 */
export function kindOf(
  path: string,
  names: DocNames = DEFAULT_DOC_NAMES,
  itemsDir?: string,
  root?: string,
): DocKind {
  const kind = kindByName(path, names, itemsDir);
  // By place, not by shape (row 134): only the ledger at the root is a ledger, so the step parser
  // that `handoff step` and `fold` share is left alone. Without a root the name decides, as before.
  if (kind === 'ledger' && root !== undefined && dirname(path) !== root)
    return 'ledger-namesake';
  return kind;
}

function kindByName(path: string, names: DocNames, itemsDir: string | undefined): DocKind {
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

/**
 * `.claude/worktrees` holds second checkouts of the same repo, so scanning them reports every
 * finding twice and attributes it to a path the owner does not edit. Findings belong to the
 * primary checkout.
 */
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
  // Joined the way `walk` joins, so `dirname(path)` compares equal however the root was typed.
  const itemsDir = join(root, names.items);
  // Joined the same way, so a root typed as `.` or with a trailing slash still matches `dirname`.
  const top = join(root, '.');
  return Promise.all(
    paths.map(async (path) => {
      const text = await readText(path);
      const kind = kindOf(path, names, itemsDir, top);
      return {
        path,
        kind,
        text,
        lines: text.split('\n'),
        isTemplate: isTemplateSource(path),
        ledgerStem,
        // A board's items sit beside it (D1), so a board below the root, such as
        // `examples/PASSOFF.md` walked from `.`, reads its own folder, not the root's.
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

/**
 * Inline code and a quoted single word are *mentions*, not uses: a doc defining R1 has to be
 * able to write `never "today"`, and a code map has to be able to say a template carries
 * `{{TOKENS}}`. Stripping both before matching is what lets these rules describe themselves.
 */
export function stripMentions(text: string): string {
  // A short quoted phrase, not an arbitrary quotation: R1 itself writes `never "last week"`.
  return text.replaceAll(/`[^`]*`/g, '').replaceAll(/"[\w -]{1,20}"/g, '');
}
