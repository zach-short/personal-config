import { clackPrompter, type Prompter } from '../lib/ask.ts';
import { type Backup, latestBackup, restore } from '../lib/backup.ts';
import { say, short } from '../lib/ui.ts';

export type UndoOptions = { root?: string; yes?: boolean; force?: boolean };

export async function runUndo(
  prompter: Prompter = clackPrompter(),
  options: UndoOptions = {},
): Promise<number> {
  // Not mapped to the main checkout from a worktree (`documentRoot`): the manifest records the
  // folder a run started in, so a claim made here is found from here although it wrote the main
  // checkout's board, and mapping would also admit every other lane's run nested under it.
  const root = options.root ?? process.cwd();
  const backup = await latestBackup(root);
  if (!backup || backup.manifest.entries.length === 0) {
    say(
      `No backup of files under ${short(root)} to restore — the last run here overwrote nothing.`,
    );
    return 0;
  }
  if (backup.restoredAt !== null) {
    say(alreadySpent(backup));
    return 1;
  }

  say(preview(backup));
  const answer = await confirmed(prompter, backup, options);
  if (answer === 'refused') {
    say(needsYes());
    return 1;
  }
  if (answer === 'no') {
    say('\nNothing was restored.');
    return 0;
  }
  say(report(backup, await restore(backup)));
  return 0;
}

function preview(backup: Backup): string {
  return [
    `\nThe backup taken at ${backup.manifest.timestamp} holds ${backup.manifest.entries.length} file(s):`,
    ...backup.manifest.entries.map((entry) => `  ${short(entry.original)}`),
    '\nRestoring is one-way: `undo` keeps no backup of its own, so anything changed in those',
    'files since that run is overwritten and gone.',
  ].join('\n');
}

async function confirmed(
  prompter: Prompter,
  backup: Backup,
  options: UndoOptions,
): Promise<'yes' | 'no' | 'refused'> {
  if (options.force === true) return 'yes';
  if (process.stdin.isTTY !== true) return options.yes === true ? 'yes' : 'refused';
  const ok = await prompter.confirm(
    `Restore these ${backup.manifest.entries.length} file(s)?`,
    true,
  );
  return ok ? 'yes' : 'no';
}

function needsYes(): string {
  return [
    '\nNo terminal to ask in, so nothing was restored. The list above is what `--yes` would put',
    'back: run `personal-config undo --yes` to restore it.',
  ].join('\n');
}

function alreadySpent(backup: Backup): string {
  return [
    `That backup has already been restored, at ${backup.restoredAt}:`,
    `  ${short(backup.dir)}`,
    '\n`undo` restores a backup once. Applying it again would write those files over whatever',
    'has changed since, and there is no backup of that. Nothing was restored.',
  ].join('\n');
}

function report(backup: Backup, restored: string[]): string {
  return [
    `\nRestored ${restored.length} file(s) from the backup taken at ${backup.manifest.timestamp}:`,
    ...restored.map((path) => `  ${short(path)}`),
    '\nFiles this tool created new were not deleted — remove any you do not want.',
  ].join('\n');
}
