import { join } from 'node:path';
import { readText } from '../lib/disk.ts';
import { claudeSkillsDir, repoRoot } from '../lib/paths.ts';
import { stampAfterFrontmatter, stampLine } from '../lib/stamp.ts';
import { fill } from '../lib/template.ts';
import type { GlobalFile, PlannedFile } from '../lib/types.ts';
import { answer, planned, type RenderContext, trackOf } from './context.ts';

export async function renderWriteDoc(ctx: RenderContext): Promise<PlannedFile[]> {
  if (!wantsWriteDoc(ctx)) return [];

  const dir = writeDocDir();
  const source = (name: string) => readText(join(repoRoot(), 'templates', 'write-doc', name));
  const [skill, style, check] = await Promise.all([
    source('SKILL.md'),
    source('style.md'),
    source('check.sh'),
  ]);

  const filled = fill(skill, skillVariables(ctx, dir));
  return [
    planned(
      ctx,
      join(dir, 'SKILL.md'),
      SKILL_LABEL,
      stampAfterFrontmatter(filled, stampLine(ctx.stamp)),
      { stamp: false },
    ),
    planned(ctx, join(dir, 'style.md'), STYLE_LABEL, style),
    planned(ctx, join(dir, 'check.sh'), CHECK_LABEL, check, { extension: 'sh' }),
  ];
}

const SKILL_LABEL = 'skill — /write-doc';
const STYLE_LABEL = 'skill — /write-doc style';
const CHECK_LABEL = 'skill — /write-doc check script';

function writeDocDir(): string {
  return join(claudeSkillsDir(), 'write-doc');
}

/**
 * The `/write-doc` files a later run may stop rendering and so remove (setup-global-leftovers
 * DIAL-1). `check.sh` is not here: under `writeDocCheck: every` a `settings.json` entry runs it,
 * and a removed script under a kept entry fails on every save. It goes with the hook scripts
 * instead (setup-hook-leftovers BD-7), only where no entry the run leaves still runs it.
 */
export function writeDocFiles(): GlobalFile[] {
  return [
    { path: join(writeDocDir(), 'SKILL.md'), label: SKILL_LABEL },
    { path: join(writeDocDir(), 'style.md'), label: STYLE_LABEL },
  ];
}

export function wantsWriteDoc(ctx: RenderContext): boolean {
  if (trackOf(ctx).workKind !== 'non-code') return false;
  if (answer(ctx, 'skills', 'none') === 'none') return false;
  return answer(ctx, 'writeDoc', 'yes') === 'yes';
}

export function wantsWriteDocHook(ctx: RenderContext): boolean {
  if (!wantsWriteDoc(ctx)) return false;
  if (answer(ctx, 'hooks', 'none') === 'none') return false;
  return answer(ctx, 'writeDocCheck', 'skill') === 'every';
}

export function writeDocCheckScript(): string {
  return join(writeDocDir(), 'check.sh');
}

export function writeDocCheckFile(): GlobalFile {
  return { path: writeDocCheckScript(), label: CHECK_LABEL };
}

function skillVariables(ctx: RenderContext, dir: string): Record<string, string> {
  const ste = answer(ctx, 'chatStyle', 'ste') === 'ste';
  return {
    STYLE_PATH: join(dir, 'style.md'),
    CHECK_PATH: writeDocCheckScript(),
    SAVE_CHECK: wantsWriteDocHook(ctx)
      ? 'A hook also runs this check on the new text of every `.md`, `.mdx`, `.txt`, `.rst`, `.tex` and `.adoc` file saved with Write or Edit, and shows you the problems it finds. It does not read Word files, and it skips the files `personal-config` generated, so always run step 9.'
      : 'The check runs only when step 9 runs. Nothing checks a file automatically, so always run step 9.',
    CHAT_SCOPE: ste
      ? 'This skill covers written work only. Chat replies follow the ASD-STE100 rule in `language-style.md` and nothing else.'
      : 'This skill covers written work only. Chat replies are outside it.',
    REPORT_HEADING: ste ? 'Report to the author in ASD-STE100.' : 'Report to the author.',
  };
}
