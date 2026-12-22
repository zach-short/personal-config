import { type RenderContext, trackOf } from './context.ts';

export function targetUsesGit(ctx: RenderContext): boolean {
  return ctx.repo?.scan.kind === 'git' && trackOf(ctx).usesGit;
}
