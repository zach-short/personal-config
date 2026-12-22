import { join, relative } from 'node:path';
import { exists } from '../../lib/disk.ts';
import { excludeFile, isIgnored } from '../../lib/git.ts';
import { readTrackMode } from '../../lib/repo-config.ts';
import type { Finding, PlannedFile } from '../../lib/types.ts';

const PERSONAL = ['.personal-config.json', 'PART0-PROMPT.md', 'UPGRADE-PROMPT.md'];

export async function ignoredFiles(repoRoot: string, extra: string[] = []): Promise<Finding[]> {
  const wanted = [...PERSONAL, ...extra];

  const present = await Promise.all(
    wanted.map(async (name) => ((await exists(join(repoRoot, name))) ? name : null)),
  );
  const candidates = present.filter((name): name is string => name !== null);
  const covered = await Promise.all(candidates.map((name) => isIgnored(repoRoot, name)));

  return candidates
    .filter((_, i) => !covered[i])
    .map((name) => ({
      rule: 'ignored',
      standardId: null,
      file: join(repoRoot, name),
      line: 1,
      message: `personal file is not covered by .gitignore or .git/info/exclude`,
      fixable: true,
    }));
}

export async function ignoreTarget(repoRoot: string): Promise<string> {
  const mode = await readTrackMode(repoRoot);
  return mode === 'tracked' ? join(repoRoot, '.gitignore') : excludeFile(repoRoot);
}

export function ignoreFix(repoRoot: string, target: string, findings: Finding[]): PlannedFile {
  const lines = findings.map((f) => `/${relative(repoRoot, f.file)}`);
  return {
    path: target,
    contents: `${lines.join('\n')}\n`,
    label: 'ignore entries',
    strategy: 'append-lines',
  };
}
