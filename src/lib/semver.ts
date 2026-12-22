type Parts = [number, number, number];

export function parseVersion(text: string): Parts | null {
  const match = text.trim().match(/^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

export function compareVersions(a: string, b: string): number | null {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (left === null || right === null) return null;
  for (let i = 0; i < 3; i += 1) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

export function isOlder(a: string, b: string): boolean {
  const order = compareVersions(a, b);
  return order !== null && order < 0;
}

export function versionsBetween(versions: string[], from: string, to: string): string[] {
  return versions
    .filter((v) => isOlder(from, v) && !isOlder(to, v))
    .sort((a, b) => compareVersions(b, a) ?? 0);
}
