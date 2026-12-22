/**
 * The fresh-checkout recipe, pulled out of a repo's adapted standard.
 *
 * Part 6 leaves `{{WORKTREE_SETUP}}` for Part 0 to fill, so a *filled* recipe only ever exists
 * in an adapted copy — never in the shipped `standard/`. Three heading spellings are in the
 * wild, so the match is on the prefix all of them share rather than on a whole heading.
 */
const HEADING = '## The fresh-checkout recipe';

export const UNFILLED = '{{WORKTREE_SETUP}}';

export function recipeBlocks(markdown: string): string[] {
  const body = sectionBody(markdown);
  if (body === null) return [];
  const fences = [...body.matchAll(/```[a-z]*\n([\s\S]*?)```/g)];
  return fences.map((match) => (match[1] ?? '').trim()).filter((block) => block !== '');
}

function sectionBody(markdown: string): string | null {
  const lines = markdown.split('\n');
  const start = lines.findIndex((line) => line.startsWith(HEADING));
  if (start === -1) return null;

  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith('## '));
  return (end === -1 ? rest : rest.slice(0, end)).join('\n');
}

export function fillWorktree(block: string, path: string): string {
  return block.replaceAll('<worktree>', path);
}
