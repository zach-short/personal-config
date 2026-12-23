import { join } from 'node:path';
import { exists, readText } from './disk.ts';
import { repoRoot } from './paths.ts';

export function fill(text: string, vars: Record<string, string | null>): string {
  return text
    .replaceAll(/^\{\{(\w+)\}\}\n/gm, (whole, key: string) => (vars[key] === null ? '' : whole))
    .replaceAll(/\{\{(\w+)\}\}/g, (whole, key: string) => {
      const value = vars[key];
      return value === undefined ? whole : (value ?? '');
    });
}

export async function template(name: string): Promise<string> {
  const path = join(repoRoot(), 'templates', name);
  if (!(await exists(path))) throw new Error(`Missing template: templates/${name}`);
  return readText(path);
}

export async function filledTemplate(
  name: string,
  vars: Record<string, string | null>,
): Promise<string> {
  return fill(await template(name), vars);
}

export function leftoverTokens(text: string): string[] {
  const tokens = new Set<string>();
  for (const match of text.matchAll(/\{\{(\w+)\}\}/g)) {
    const token = match[1];
    if (token !== undefined) tokens.add(token);
  }
  return [...tokens];
}
