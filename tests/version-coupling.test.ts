import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { readText } from '../src/lib/disk.ts';
import { repoRoot } from '../src/lib/paths.ts';

function documentedVersion(changelogText: string): string {
  const headings = changelogText
    .split('\n')
    .filter((line) => line.startsWith('## '))
    .map((line) => line.replace(/^##\s+/, '').split(/\s+/)[0] ?? '');

  const top = headings[0];
  if (top === undefined) throw new Error('no "## " version heading at all');
  return /^\[?unreleased\]?$/i.test(top) ? (headings[1] ?? '') : top;
}

async function repoText(...parts: string[]): Promise<string> {
  return readText(join(repoRoot(), ...parts));
}

describe('what the parser reads', () => {
  test('the top heading, when it names a version', () => {
    expect(documentedVersion('# Changelog\n\n## 0.2.6 — 2026-09-17\n\n### Added\n')).toBe(
      '0.2.6',
    );
  });

  test('the heading below [Unreleased], when the top one is that', () => {
    expect(documentedVersion('## [Unreleased]\n\n## 0.3.0 — 2026-09-18\n')).toBe('0.3.0');
    expect(documentedVersion('## Unreleased\n\n## 0.3.0 — 2026-09-18\n')).toBe('0.3.0');
  });

  test('a changelog with no version heading is an error, not an empty string', () => {
    expect(() => documentedVersion('# Changelog\n\nnothing yet\n')).toThrow();
  });
});

describe('the CLI version and its changelog', () => {
  test('package.json names the version the changelog documents', async () => {
    const pkg = JSON.parse(await repoText('package.json')) as { version: string };
    expect(documentedVersion(await repoText('CHANGELOG.md'))).toBe(pkg.version);
  });

  test('a changelog documenting a different version is caught', () => {
    expect(documentedVersion('## 0.9.9 — 2026-09-17\n')).not.toBe('0.2.6');
  });
});

describe('the standard version and its changelog', () => {
  test('standard/VERSION names the version standard/CHANGELOG.md documents', async () => {
    const declared = (await repoText('standard', 'VERSION')).trim();
    expect(documentedVersion(await repoText('standard', 'CHANGELOG.md'))).toBe(declared);
  });

  test('standard/VERSION is a bare version, with no v and no decoration', async () => {
    expect((await repoText('standard', 'VERSION')).trim()).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
