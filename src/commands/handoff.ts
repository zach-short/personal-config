import { join } from 'node:path';
import { today } from '../lib/date.ts';
import { exists, readText, stat } from '../lib/disk.ts';
import { docRoots } from '../lib/doc-roots.ts';
import { currentBranch } from '../lib/git.ts';
import {
  duplicateSteps,
  type LedgerStep,
  ledgerSteps,
  missingSteps,
  nextFreeStep,
  stepHeading,
} from '../lib/ledger.ts';
import { docStem, readDocNames, readLedgerFrozenAt } from '../lib/repo-config.ts';
import type { Cli } from '../lib/types.ts';
import { say, short } from '../lib/ui.ts';

const USAGE = 'usage: personal-config handoff step';

export async function runHandoff(cli: Cli): Promise<number> {
  if (cli.paths[0] !== 'step') return refuse(USAGE);

  const here = process.cwd();
  const { config, docs } = await docRoots(here);
  const { ledger } = await readDocNames(config);
  const path = join(docs, ledger);
  const frozenAt = await readLedgerFrozenAt(config);
  if (frozenAt !== null) {
    say(await frozen(here, ledger, frozenAt));
    return 0;
  }
  if (!(await exists(path))) return refuse(noLedger(path));

  const steps = ledgerSteps(await readText(path));
  await report(here, path, steps);
  return 0;
}

function noLedger(path: string): string {
  return [
    `${short(path)} is not there, so there is no step log to read.`,
    'A Profile P repo records work in `docs/incomplete/<slug>/` instead and has no ledger;',
    'a Profile L repo gets one from `personal-config setup`.',
  ].join('\n');
}

async function report(checkout: string, path: string, steps: LedgerStep[]): Promise<void> {
  const next = nextFreeStep(steps);
  const modified = (await stat(path)).mtime.toISOString();

  say(`${short(path)} — ${steps.length} step(s), last modified ${modified}`);
  say(`\nThe next free number is ${next}.`);
  say(caveat(next));
  for (const line of anomalies(steps)) say(line);
  say(`\n${await scaffold(checkout, next, steps)}`);
}

function caveat(next: number): string {
  return [
    `Reported, not reserved — nothing here writes, so a second session reading this file`,
    `now also gets ${next}. Re-read the log immediately before you append, and if the`,
    'modification time above has moved since you ran this, read it again.',
  ].join('\n');
}

function anomalies(steps: LedgerStep[]): string[] {
  const missing = missingSteps(steps);
  const duplicates = duplicateSteps(steps);
  return [
    ...(missing.length > 0
      ? [
          `\nMissing below the highest: ${missing.join(', ')} — \`doctor\` flags the log as non-contiguous. The hole is not yours to fill; the log is append-only.`,
        ]
      : []),
    ...(duplicates.length > 0
      ? [`\nAlready used twice: ${duplicates.join(', ')} — two sessions took one number.`]
      : []),
  ];
}

async function scaffold(checkout: string, next: number, steps: LedgerStep[]): Promise<string> {
  const branch = (await currentBranch(checkout)) ?? '<branch>';
  const previous = steps.at(-1);
  return [
    'Scaffold — what §2.1 says a step names:',
    '',
    `${stepHeading(previous?.form ?? 'bold', next, '<Imperative title>.')} Done ${today()}, <model>, on \`${branch}\`, commit \`<hash>\`.`,
    '<What changed and why.> <What is now fixed.> <Which questions it answered.>',
    '<New files, added to the code map above.> **Left owed:** <what this did not do>.',
    '',
    previous
      ? `The step before it is ${previous.number}, at line ${previous.line}.`
      : 'This would be the first step.',
  ].join('\n');
}

async function frozen(checkout: string, ledger: string, frozenAt: number): Promise<string> {
  const branch = (await currentBranch(checkout)) ?? '<branch>';
  const date = today();
  return [
    `${ledger}'s step log froze at step ${frozenAt}; those steps are in the archive's ${docStem(ledger)}-log.md.`,
    'There is no next step number. Record the work in two places instead:',
    '',
    "The item file's close-out, at its end:",
    '',
    `## Close-out, ${date}`,
    '',
    `Done ${date}, <model>, on \`${branch}\`, commit \`<hash>\`.`,
    '<What changed and why.> <What is now fixed.> <Which questions it answered.>',
    '<New files, added to the code map.> **Left owed:** <what this did not do>.',
    '',
    `One line at the end of ${ledger}'s \`## Log\`, citing the item by number only:`,
    '',
    `- ${date} · closed item <n>`,
  ].join('\n');
}

function refuse(message: string): number {
  say(message);
  return 1;
}
