export function withIndexLine(text: string, entry: string): string {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => /^##\s+closed\b/i.test(line));
  if (start === -1) return `${text.replace(/\n+$/, '')}\n\n${entry}\n`;

  const rest = lines.slice(start + 1);
  const next = rest.findIndex((line) => /^##\s/.test(line));
  const end = next === -1 ? lines.length : start + 1 + next;
  const head = lines.slice(0, end);
  while (head.length > start + 1 && (head.at(-1) ?? '').trim() === '') head.pop();
  return `${[...head, entry, ...lines.slice(end)].join('\n').replace(/\n+$/, '')}\n`;
}
