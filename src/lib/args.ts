import { parseArgs } from 'node:util';
import { DEFAULT_KEEP } from './fold.ts';
import { LOG_DAYS } from './log.ts';
import type { Cli } from './types.ts';

export const COMMANDS = [
  'setup',
  'global',
  'profile',
  'init',
  'catalog',
  'doctor',
  'undo',
  'archive',
  'fold',
  'passoff',
  'handoff',
  'worktree',
  'context',
  'upgrade',
  'update',
  'help',
  'version',
] as const;

type Command = (typeof COMMANDS)[number];

const OPTIONS = {
  profile: { type: 'string' },
  yes: { type: 'boolean', default: false },
  'dry-run': { type: 'boolean', default: false },
  force: { type: 'boolean', default: false },
  fix: { type: 'boolean', default: false },
  move: { type: 'boolean', default: false },
  write: { type: 'boolean', default: false },
  keep: { type: 'string' },
  'log-days': { type: 'string' },
  'projects-dir': { type: 'string' },
  from: { type: 'string' },
  sentinel: { type: 'string' },
  json: { type: 'boolean', default: false },
  help: { type: 'boolean', default: false },
  version: { type: 'boolean', default: false },
  v: { type: 'boolean', short: 'v', default: false },
} as const;

export function parseCli(argv: string[]): Cli {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: OPTIONS,
  });

  const [first, ...rest] = positionals;
  return {
    command: resolveCommand(
      first,
      values.help === true,
      values.version === true || values.v === true,
    ),
    profile: values.profile ?? 'starter',
    yes: values.yes === true,
    dryRun: values['dry-run'] === true,
    force: values.force === true,
    fix: values.fix === true,
    move: values.move === true,
    write: values.write === true,
    keep: keepValue(values.keep) ?? DEFAULT_KEEP,
    logDays: keepValue(values['log-days']) ?? LOG_DAYS,
    projectsDir: values['projects-dir'] ?? null,
    from: values.from ?? null,
    sentinel: values.sentinel ?? null,
    json: values.json === true,
    paths: rest,
  };
}

export function checkUsage(argv: string[]): string | null {
  let positionals: string[];
  try {
    positionals = parseArgs({
      args: argv,
      allowPositionals: true,
      options: OPTIONS,
    }).positionals;
  } catch (error) {
    return optionProblem(error);
  }

  const [first] = positionals;
  if (first === undefined || isCommand(first)) {
    return keepProblem(argv, 'keep', 'steps') ?? keepProblem(argv, 'log-days', 'days');
  }
  return commandProblem(first);
}

function keepProblem(argv: string[], flag: 'keep' | 'log-days', unit: string): string | null {
  const raw = parseArgs({ args: argv, allowPositionals: true, options: OPTIONS }).values[flag];
  if (raw === undefined || keepValue(raw) !== null) return null;
  return [
    `personal-config: --${flag} needs a whole number of ${unit}, not '${raw}'`,
    '',
    'Run `personal-config --help` to see the options it takes.',
  ].join('\n');
}

function keepValue(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : null;
}

function optionProblem(error: unknown): string {
  const text = error instanceof Error ? error.message : '';
  const detail = text.split('. ')[0] ?? '';
  return [
    `personal-config: ${detail === '' ? 'could not read those arguments' : detail}`,
    '',
    'Run `personal-config --help` to see the options it takes.',
  ].join('\n');
}

function commandProblem(token: string): string {
  const runnable = COMMANDS.filter((name) => name !== 'help' && name !== 'version');
  return [
    `personal-config: unknown command '${token}'`,
    '',
    `Commands: ${runnable.join(', ')}`,
    'Run `personal-config --help` for what each one does.',
  ].join('\n');
}

function isCommand(value: string): value is Command {
  return (COMMANDS as readonly string[]).includes(value);
}

export type BareRoute = 'help' | 'home';

export function bareRoute(interactive: boolean): BareRoute {
  return interactive ? 'home' : 'help';
}

function resolveCommand(first: string | undefined, help: boolean, version: boolean): string {
  if (version) return 'version';
  if (help || first === undefined) return 'help';
  return isCommand(first) ? first : 'help';
}
