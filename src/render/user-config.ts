import { personalAnswers } from '../lib/config.ts';
import { configFile } from '../lib/paths.ts';
import type { Answers, PlannedFile } from '../lib/types.ts';
import { YOU_QUESTIONS } from '../questions/index.ts';
import { planned, type RenderContext } from './context.ts';

export function renderUserConfig(ctx: RenderContext): PlannedFile[] {
  const answers = personalAnswers(ctx.config.answers);
  if (Object.keys(answers).length === 0) return [];

  const record = { models: ctx.config.models, answers, globalAnswers: globalAnswers(ctx) };
  const body = `${JSON.stringify(record, null, 2)}\n`;
  return [planned(ctx, configFile(), 'your saved answers (all repos)', body, { stamp: false })];
}

function globalAnswers(ctx: RenderContext): Answers {
  const keys = new Set(YOU_QUESTIONS.map((q) => q.configKey));
  return Object.fromEntries(
    Object.entries(ctx.config.answers)
      .filter(([key]) => keys.has(key))
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}
