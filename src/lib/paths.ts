import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function home(): string {
  return process.env.HOME ?? homedir();
}

export function expandHome(input: string): string {
  if (input === '~') return home();
  if (input.startsWith('~/')) return join(home(), input.slice(2));
  return input;
}

export function contractHome(input: string): string {
  const dir = home();
  return input.startsWith(dir) ? `~${input.slice(dir.length)}` : input;
}

export function configDir(): string {
  return join(home(), '.config', 'personal-config');
}

export function configFile(): string {
  return join(configDir(), 'config.json');
}

export function profilesDir(): string {
  return join(configDir(), 'profiles');
}

export function backupsDir(): string {
  return join(configDir(), 'backups');
}

export function claudeDir(): string {
  return join(home(), '.claude');
}

export function claudeRulesDir(): string {
  return join(claudeDir(), 'rules');
}

export function claudeSkillsDir(): string {
  return join(claudeDir(), 'skills');
}

export function claudeSettingsFile(): string {
  return join(claudeDir(), 'settings.json');
}

export function claudeHooksDir(): string {
  return join(claudeDir(), 'hooks', 'personal-config');
}

export function repoRoot(): string {
  const start = dirname(fileURLToPath(import.meta.url));
  let dir = start;
  while (!existsSync(join(dir, 'package.json'))) {
    const parent = dirname(dir);
    if (parent === dir) throw new Error(`No package.json above ${start}`);
    dir = parent;
  }
  return dir;
}

export function claudeProjectsDir(cwd: string): string {
  return join(claudeDir(), 'projects', projectSlug(cwd));
}

export function projectSlug(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, '-');
}
