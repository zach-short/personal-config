import { join } from 'node:path';
import type { PlannedFile } from '../lib/types.ts';
import { answer, planned, type RenderContext } from './context.ts';

export async function renderCeiling(ctx: RenderContext): Promise<PlannedFile | null> {
  const repo = ctx.repo;
  if (!repo) return null;

  const ceiling = answer(ctx, 'tierCeiling', 'deep');
  if (ceiling === 'deep') return null;

  const models: string[] = [];

  const mechanicalId = answer(ctx, 'modelIds.mechanical', '');
  const defaultId = answer(ctx, 'modelIds.default', '');
  const lightId = answer(ctx, 'modelIds.light', '');

  if (mechanicalId && mechanicalId !== 'other') models.push(mechanicalId);

  if (ceiling === 'default') {
    if (defaultId && defaultId !== 'other') models.push(defaultId);
  }

  const light = lightId !== '' && lightId !== 'other' ? lightId : 'haiku';
  models.push(light);

  if (models.length === 0) return null;

  const body: Record<string, unknown> = {
    availableModels: models,
  };

  const repoPath = repo.scan.path;
  return planned(
    ctx,
    join(repoPath, '.claude', 'settings.local.json'),
    'settings.local.json — tier ceiling merged in',
    `${JSON.stringify(body, null, 2)}\n`,
    {
      strategy: 'merge-json',
      stamp: false,
    },
  );
}
