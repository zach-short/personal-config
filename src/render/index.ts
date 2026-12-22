import type { PlannedFile } from '../lib/types.ts';

import { renderCeiling } from './ceiling.ts';
import type { RenderContext } from './context.ts';
import { isShortTrack } from './context.ts';
import { renderConventions } from './conventions.ts';
import { renderHooks } from './hooks.ts';
import { renderPart0, renderRepoFiles } from './repo.ts';
import { renderGlobalRules } from './rules.ts';
import { renderShortStandard } from './short-standard.ts';
import { renderSkills, renderTargetSkills } from './skills.ts';
import { renderStandard } from './standard.ts';
import { renderUserConfig } from './user-config.ts';
import { renderWriteDoc } from './write-doc.ts';

export async function renderAll(ctx: RenderContext): Promise<PlannedFile[]> {
  const languages = ctx.repo?.scan.languages ?? [];
  const standard = isShortTrack(ctx) ? renderShortStandard(ctx) : renderStandard(ctx);

  const groups = await Promise.all([
    Promise.resolve(renderGlobalRules(ctx)),
    renderSkills(ctx),
    renderTargetSkills(ctx),
    renderWriteDoc(ctx),
    renderHooks(ctx),
    renderRepoFiles(ctx, languages),
    standard.then((f) => (f ? [f] : [])),
    Promise.resolve(renderConventions(ctx, languages)),
    renderCeiling(ctx).then((f) => (f ? [f] : [])),
  ]);
  const before = groups.flat();
  const after = renderUserConfig(ctx);
  const part0 = await renderPart0(ctx, [...before, ...after]);

  return [...before, ...(part0 ? [part0] : []), ...after];
}

export type { RenderContext };
