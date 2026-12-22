import { type Line, proseLines } from './markdown.ts';

export const LOG_DAYS = 90;

export type LogLine = Line & { date: string };

export function logLines(markdown: string): LogLine[] {
  const lines = proseLines(markdown);
  const start = lines.findIndex(({ text }) => /^##\s+Log\s*$/.test(text));
  if (start === -1) return [];
  const after = lines.slice(start + 1);
  const end = after.findIndex(({ text }) => /^#{1,2}\s/.test(text));
  return (end === -1 ? after : after.slice(0, end)).flatMap((line) => {
    const date = line.text.match(/^-\s+(\d{4}-\d{2}-\d{2})\b/)?.[1];
    return date === undefined ? [] : [{ ...line, date }];
  });
}

export function staleLogLines(markdown: string, today: string, days: number): LogLine[] {
  const cutoff = new Date(`${today}T00:00:00Z`);
  cutoff.setUTCDate(cutoff.getUTCDate() - days);
  const before = cutoff.toISOString().slice(0, 10);
  return logLines(markdown).filter((line) => line.date < before);
}
