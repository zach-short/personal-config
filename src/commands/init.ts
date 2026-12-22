import { join, resolve, sep } from 'node:path';
import * as p from '@clack/prompts';
import { clackPrompter, defaultsPrompter, type Prompter } from '../lib/ask.ts';
import { loadConfig, personalAnswers, savedUserConfig } from '../lib/config.ts';
import { scanRepo } from '../lib/discover.ts';
import { exists, readdir, stat } from '../lib/disk.ts';
import { githubLogin, isGitRepo } from '../lib/git.ts';
import { hiddenByIgnore } from '../lib/hidden-tracked.ts';
import { claudeDir, configDir, configFile, expandHome, home } from '../lib/paths.ts';
import type { Answers, Cli, Config, ConfigLayer, RepoPlan } from '../lib/types.ts';
import { say, short } from '../lib/ui.ts';
import type { PlannedChange } from '../lib/write-plan.ts';
import { askPhase } from '../phases/run.ts';
import { finish, planEverything, planRepo, priorSource } from './setup.ts';

const TRACK = ['work-kind', 'config-weight', 'uses-git'];
const TRACK_KEYS = ['workKind', 'configWeight', 'usesGit'] as const;

const RECORDED = ['outputStyle', 'chatStyle', 'writeDoc', 'writeDocCheck'];

export async function runInit(cli: Cli): Promise<number> {
  const target = resolve(expandHome(cli.paths[0] ?? process.cwd()));
  const refusal = await refusalFor(cli, target);
  if (refusal !== null) {
    say(refusal);
    return 1;
  }

  const interactive = process.stdin.isTTY === true && !cli.yes;
  const prompter: Prompter = interactive ? clackPrompter() : defaultsPrompter();
  if (interactive) p.intro('personal-config — init');
  else say('personal-config — init (non-interactive)');

  const saved = await savedUserConfig();
  const config = await loadConfig(cli, target);
  const answers = initAnswers(config, saved);
  await askPhase('you', prompter, answers, config, TRACK);
  const notice = trackNotice(answers, saved);
  if (notice !== null) say(notice);

  const plan = await planTarget(target, answers, config, prompter);
  await askPhase('practices', prompter, answers, config);
  const changes = insideOnly(
    await planEverything(config, answers, [plan], priorSource(cli, [plan])),
    target,
  );
  // `finish`'s outcome is not passed to `setup`'s `endRun`: `init` keeps no checkpoint, and
  // reaching its own end must not discard an unfinished `setup` run (BD-4, PLAN §0 F10).
  await finish(cli, changes, clackPrompter(), await hiddenByIgnore([plan], changes));
  return 0;
}

async function refusalFor(cli: Cli, target: string): Promise<string | null> {
  return (
    ignoredFlag(cli) ??
    tooManyPaths(cli) ??
    (await notADirectory(target)) ??
    homeDirectory(target) ??
    (await projectsDirectory(target)) ??
    (await noSavedConfig())
  );
}

function ignoredFlag(cli: Cli): string | null {
  const flag = cli.from !== null ? 'from' : cli.projectsDir !== null ? 'projects-dir' : null;
  if (flag === null) return null;
  return `personal-config: init does not take --${flag}. It sets up one folder with your saved answers.`;
}

function tooManyPaths(cli: Cli): string | null {
  if (cli.paths.length <= 1) return null;
  return `personal-config: init sets up one folder, and was given ${cli.paths.length} paths.`;
}

async function notADirectory(target: string): Promise<string | null> {
  const found = await stat(target).catch(() => null);
  return found?.isDirectory() ? null : `personal-config: ${short(target)} is not a directory.`;
}

function homeDirectory(target: string): string | null {
  if (target !== resolve(home())) return null;
  return '`init` does not set up your home directory. Run it inside a project folder.';
}

async function projectsDirectory(target: string): Promise<string | null> {
  const entries = await readdir(target, { withFileTypes: true }).catch(() => []);
  const dirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.'));
  const repos = await Promise.all(dirs.map((e) => isGitRepo(join(target, e.name))));
  const n = repos.filter(Boolean).length;
  if (n < 2) return null;
  const path = short(target);
  return `${path} holds ${n} git repos. \`init\` sets up one project. To set up all of them, run \`personal-config setup --projects-dir ${path}\`.`;
}

async function noSavedConfig(): Promise<string | null> {
  if (await exists(configFile())) return null;
  return 'No saved answers found. Run `personal-config setup` once to set up your machine, then run `personal-config init` in each project.';
}

export function initAnswers(config: Config, saved: ConfigLayer): Answers {
  const recorded = saved.globalAnswers ?? {};
  const fromRecord = Object.fromEntries(
    RECORDED.flatMap((key) => (recorded[key] === undefined ? [] : [[key, recorded[key]]])),
  );
  return { ...config.answers, ...personalAnswers(saved.answers ?? {}), ...fromRecord };
}

function trackNotice(answers: Answers, saved: ConfigLayer): string | null {
  const recorded = saved.globalAnswers;
  if (recorded === undefined) return null;
  const folder = trackName(answers);
  const global = trackName(recorded);
  if (folder === global) return null;
  return `This folder is set up as ${folder}; your global rules and skills were set up for ${global}. \`init\` leaves them as they are. Run \`personal-config setup\` to change them.`;
}

function trackName(answers: Answers): string {
  const [kind, weight, git] = TRACK_KEYS.map((key) => answers[key]);
  return [kind ?? 'code', weight ?? 'full', git === 'no' ? 'no git' : 'git'].join(', ');
}

export async function planTarget(
  target: string,
  answers: Answers,
  config: Config,
  prompter: Prompter,
): Promise<RepoPlan> {
  const kind = (await isGitRepo(target)) ? 'git' : 'folder';
  const scan = await scanRepo(target, kind);
  const login = kind === 'git' ? (config.identity.githubLogin ?? (await githubLogin())) : null;
  return planRepo(scan, login, answers, config, prompter);
}

export function insideOnly(changes: PlannedChange[], target: string): PlannedChange[] {
  const kept = changes.filter((change) => isUnder(change.file.path, target));
  const global = kept.filter(
    (c) => isUnder(c.file.path, claudeDir()) || isUnder(c.file.path, configDir()),
  );
  if (global.length > 0) {
    throw new Error(
      `init never writes ${short(claudeDir())}, and this run would write ${short(global[0]?.file.path ?? '')}`,
    );
  }
  return kept;
}

function isUnder(path: string, dir: string): boolean {
  const full = resolve(path);
  const root = resolve(dir);
  return full === root || full.startsWith(`${root}${sep}`);
}
