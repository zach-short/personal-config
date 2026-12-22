export type Line = { text: string; line: number };

export function eachLine(markdown: string): Line[] {
  return markdown.split('\n').map((text, index) => ({ text, line: index + 1 }));
}

export function proseLines(markdown: string): Line[] {
  let fenced = false;
  return eachLine(markdown).filter(({ text }) => {
    if (text.trimStart().startsWith('```')) {
      fenced = !fenced;
      return false;
    }
    return !fenced;
  });
}

export type Section = {
  heading: string;
  start: number;
  end: number;
  body: string;
};

export function numberedSection(markdown: string, number: string): Section | null {
  const lines = markdown.split('\n');
  const heading = new RegExp(`^#{2,4}\\s*${escaped(number.trim())}[.):]`);
  const start = lines.findIndex((text) => heading.test(text));
  if (start === -1) return null;

  const after = lines.slice(start + 1);
  const next = after.findIndex((text) => /^#{1,4}\s/.test(text));
  const body = next === -1 ? after : after.slice(0, next);
  return {
    heading: lines[start] ?? '',
    start: start + 1,
    end: start + body.length + 1,
    body: body.join('\n'),
  };
}

export function escaped(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function headingBlock(markdown: string, number: string): Section | null {
  const lines = markdown.split('\n');
  const opener = new RegExp(`^(#{2,4})\\s*${escaped(number.trim())}[.):]`);
  const start = lines.findIndex((text) => opener.test(text));
  if (start === -1) return null;

  const level = (lines[start]?.match(/^#+/)?.[0] ?? '###').length;
  const after = lines.slice(start + 1);
  const next = after.findIndex((text) => isHeadingAtOrAbove(text, level));
  const body = next === -1 ? after : after.slice(0, next);
  return {
    heading: lines[start] ?? '',
    start: start + 1,
    end: start + body.length + 1,
    body: body.join('\n'),
  };
}

function isHeadingAtOrAbove(text: string, level: number): boolean {
  const hashes = text.match(/^(#{1,6})\s/)?.[1];
  return hashes !== undefined && hashes.length <= level;
}
