export type StampParts = {
  version: string;
  date: string;
  configHash: string;
  standardVersion: string;
  adapted: boolean;
};

/**
 * One trailing word, after every field the readers below already parse. Appending is what keeps
 * `blankStampDate` in step without a change (H4), and what makes an old CLI fail safe: the
 * pattern 0.5.0 shipped rejects a line with anything after the standard version (G8), so a
 * cached older copy sees no stamp on an adapted file and leaves it alone rather than parsing the
 * provenance and overwriting the one file it must not touch (D1's defense; A-3 lost on this).
 */
const ADAPTED_MARKER = ' · adapted';

type CommentStyle = { open: string; close: string };

const STYLES: Record<string, CommentStyle> = {
  md: { open: '<!--', close: '-->' },
  json: { open: '//', close: '' },
  ts: { open: '//', close: '' },
  sh: { open: '#', close: '' },
  yml: { open: '#', close: '' },
  conf: { open: '#', close: '' },
};

export function stampLine(parts: StampParts, extension = 'md'): string {
  const style = STYLES[extension] ?? STYLES.md;
  const body = `personal-config v${parts.version} · ${parts.date} · config ${parts.configHash} · standard v${parts.standardVersion}${parts.adapted ? ADAPTED_MARKER : ''}`;
  if (!style) return body;
  return style.close ? `${style.open} ${body} ${style.close}` : `${style.open} ${body}`;
}

export function withStamp(contents: string, parts: StampParts, extension = 'md'): string {
  return stampAfterShebang(contents, stampLine(parts, extension));
}

/**
 * A `#!` line is only a shebang on line 1 — the kernel reads the first two bytes of the file and
 * nowhere else — so a stamp prepended above one does not push the interpreter down, it deletes
 * it. Every hook script this tool wrote was in that state until 2026-09-18.
 *
 * **Do not "correct" this back after observing that the hooks work.** On a Mac they do, and the
 * reason is a fallback, not a shebang. Three things measured 2026-09-18, on this machine:
 *
 * - `posix_spawn` on a stamped 0755 script fails outright with `ENOEXEC`. No fallback exists at
 *   that layer, so anything that execs the path directly — as `tests/hooks.test.ts` now does —
 *   cannot run the hook at all.
 * - A *shell* asked to run the same file gets `ENOEXEC` and quietly re-runs it under the
 *   system's `/bin/sh`. On macOS `/bin/sh` is bash 3.2, so the bashisms survive and nothing
 *   looks wrong. That is what has been hiding this.
 * - `dash -c 'set -euo pipefail'` exits 2 with "Illegal option -o pipefail", and all three hook
 *   scripts open with that line.
 *
 * So on any box where `/bin/sh` is dash — most Linux distributions — the fallback interpreter
 * rejects line 1 of the script and the hook exits 2. For a `PreToolUse` hook, exit 2 is not
 * "failed", it is **"blocked"**: a displaced shebang there would refuse every Bash tool call
 * with an unexplained error. Restoring the shebang to line 1 is what keeps the script's declared
 * interpreter its actual one, rather than whatever the caller happens to be.
 *
 * The same shape, and the same reason, as `stampAfterFrontmatter` below: a format that reserves
 * line 1 gets the stamp on line 2. Kept here rather than keyed on the `sh` extension because the
 * constraint belongs to the `#!`, not to the file's name.
 */
function stampAfterShebang(contents: string, stamp: string): string {
  if (!contents.startsWith('#!')) return `${stamp}\n${contents}`;
  const end = contents.indexOf('\n');
  if (end === -1) return `${contents}\n${stamp}\n`;
  return `${contents.slice(0, end + 1)}${stamp}\n${contents.slice(end + 1)}`;
}

/**
 * The harness reads a skill's frontmatter only when `---` is the first line, so the stamp goes
 * below it. Lives here, beside the reader that must find it (`stampIndex`), because two renderers
 * place it: `render/skills.ts` for the workflow skills and `render/write-doc.ts` for `/write-doc`
 * (write-doc-ste `PLAN.md` BD-4). Moved out of `render/skills.ts` on 2026-10-01 rather than
 * copied, so the writer and the reader of this position stay one pair.
 */
export function stampAfterFrontmatter(source: string, stamp: string): string {
  if (!source.startsWith('---\n')) return `${stamp}\n${source}`;
  const close = source.indexOf('\n---\n', 4);
  if (close === -1) return `${stamp}\n${source}`;
  const cut = close + '\n---\n'.length;
  return `${source.slice(0, cut)}\n${stamp}\n${source.slice(cut)}`;
}

const STAMP_PATTERN =
  /personal-config v(\S+) · (\d{4}-\d{2}-\d{2}) · config ([0-9a-f]{8}) · standard v(\S+?)( · adapted)?\s*(?:-->)?$/m;

function stampIndex(lines: string[]): number | null {
  const first = lines[0]?.trimEnd() ?? '';
  if (first.startsWith('#!')) return 1;
  if (first !== '---') return 0;
  const close = lines.findIndex((line, i) => i > 0 && line.trimEnd() === '---');
  if (close === -1) return null;
  const after = lines.findIndex((line, i) => i > close && line.trim() !== '');
  return after === -1 ? null : after;
}

type FoundStamp = { index: number; parts: StampParts };

function findStamp(contents: string): FoundStamp | null {
  const lines = contents.split('\n');
  const index = stampIndex(lines);
  if (index === null) return null;
  const match = lines[index]?.match(STAMP_PATTERN);
  if (!match) return null;
  const [, version, date, configHash, standardVersion, marker] = match;
  if (!version || !date || !configHash || !standardVersion) return null;
  return {
    index,
    parts: { version, date, configHash, standardVersion, adapted: marker !== undefined },
  };
}

export function readStamp(contents: string): StampParts | null {
  return findStamp(contents)?.parts ?? null;
}

function replaceLine(text: string, index: number, change: (line: string) => string): string {
  const lines = text.split('\n');
  const line = lines[index];
  if (line === undefined) return text;
  lines[index] = change(line);
  return lines.join('\n');
}

export function isOurs(contents: string): boolean {
  return readStamp(contents) !== null;
}

export function markAdapted(text: string, line: string): string {
  const stamp = findStamp(text);
  if (stamp === null) return stampAfterShebang(text, line);
  if (stamp.parts.adapted) return text;
  return replaceLine(text, stamp.index, (found) =>
    found.replace(STAMP_PATTERN, (whole) =>
      whole.replace(/(\s*(?:-->)?)$/, `${ADAPTED_MARKER}$1`),
    ),
  );
}

function blankStampDate(text: string): string {
  const index = stampIndex(text.split('\n'));
  if (index === null) return text;
  return replaceLine(text, index, (line) =>
    line.replace(/(personal-config v\S+ · )\d{4}-\d{2}-\d{2}( · config )/, '$1····-··-··$2'),
  );
}

export function sameButForStampDate(before: string, after: string): boolean {
  if (before.length === 0) return false;
  return blankStampDate(before) === blankStampDate(after);
}
