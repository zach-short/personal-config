import { dirname, join } from 'node:path';
import { exists, readText } from '../lib/disk.ts';
import { claudeHooksDir, claudeSettingsFile, contractHome } from '../lib/paths.ts';
import { template } from '../lib/template.ts';
import type { GlobalFile, PlannedFile, Prune } from '../lib/types.ts';
import { sameJson } from '../lib/write-plan.ts';
import { answer, planned, type RenderContext, trackOf } from './context.ts';
import { wantsWriteDocHook, writeDocCheckFile, writeDocCheckScript } from './write-doc.ts';

type HookSet = { guard: boolean; deleteGuard: boolean; banner: boolean; gate: boolean };

export async function renderHooks(ctx: RenderContext): Promise<PlannedFile[]> {
  const want = wantedHooks(ctx);
  const style = outputStyleFor(ctx);
  const docCheck = wantsWriteDocHook(ctx);
  const nothing = !want.guard && !want.deleteGuard && !want.banner && !want.gate;
  if (nothing && style === null && !docCheck) return [];

  const files: PlannedFile[] = [];
  if (want.guard) {
    files.push(await scriptFile(ctx, 'commit-guard.sh'));
    files.push(commitPolicyFile(ctx));
  }
  if (want.deleteGuard) files.push(await scriptFile(ctx, 'delete-guard.sh'));
  if (want.banner) files.push(await scriptFile(ctx, 'session-banner.sh'));
  if (want.gate) files.push(await scriptFile(ctx, 'completion-gate.sh'));
  files.push(settingsMerge(ctx, want, style, docCheck));
  return files;
}

const SCRIPT_LABELS: Record<string, string> = {
  'commit-guard.sh': 'hook — blocks git commit/push',
  'delete-guard.sh': 'hook — blocks rm/rmdir/unlink',
  'session-banner.sh': 'hook — session start banner',
  'completion-gate.sh': 'hook — completion gate on Stop',
};

const COMMIT_POLICY_LABEL = 'hook — commit policy';

function wantedHooks(ctx: RenderContext): HookSet {
  const choice = answer(ctx, 'hooks', 'none');
  if (choice === 'none')
    return { guard: false, deleteGuard: false, banner: false, gate: false };
  const wantsGuard = choice === 'commit-guard' || choice === 'both';
  const deleteGuard = wantsGuard && trackOf(ctx).workKind === 'non-code';
  if (answer(ctx, 'configWeight', 'full') === 'light')
    return { guard: false, deleteGuard, banner: false, gate: true };
  return {
    guard: wantsGuard && trackOf(ctx).usesGit && !agentPushes(ctx),
    deleteGuard,
    banner: choice === 'banner' || choice === 'both',
    gate: true,
  };
}

function agentPushes(ctx: RenderContext): boolean {
  return answer(ctx, 'commitPolicy', 'print-blocks') === 'agent-pushes';
}

function outputStyleFor(ctx: RenderContext): string | null {
  return answer(ctx, 'outputStyle', 'check-first') === 'proactive' ? 'Proactive' : null;
}

async function scriptFile(ctx: RenderContext, name: string): Promise<PlannedFile> {
  const source = await template(join('hooks', name));
  const label = SCRIPT_LABELS[name] ?? `hook — ${name}`;
  return planned(ctx, join(claudeHooksDir(), name), label, source, { extension: 'sh' });
}

const COMMIT_POLICIES = ['print-blocks', 'agent-commits', 'no-rule'];

/**
 * The commit policy, one word, in a file beside the commit guard (board row 78, option A, the owner's
 * answer of 2026-10-04). The guard reads it on every call, so the guard and `~/.claude/rules/commits.md`
 * say the same thing: under `agent-commits` a commit that names its files passes.
 *
 * A file and not an argument in the `settings.json` command, because the merge never replaces an
 * entry (`gateCommand` below): a changed command string would sit beside the old one, and every
 * existing install would run the guard twice. A re-run rewrites this file and the script, and
 * leaves the settings entry as it was.
 *
 * It carries a stamp like every planned file, as a `#` comment on line 1, so a re-run may
 * overwrite it and `undo` can restore it. The guard skips every line that starts with `#`, and
 * reads a missing file, an unreadable one or an unknown word as `print-blocks`.
 */
function commitPolicyFile(ctx: RenderContext): PlannedFile {
  const answered = answer(ctx, 'commitPolicy', 'print-blocks');
  const policy = COMMIT_POLICIES.includes(answered) ? answered : 'print-blocks';
  const body = [
    '# Read by commit-guard.sh, beside this file. One word: print-blocks, agent-commits or no-rule.',
    '# A missing file, or any other word, is read as print-blocks.',
    policy,
    '',
  ].join('\n');
  return planned(ctx, commitPolicyPath(), COMMIT_POLICY_LABEL, body, { extension: 'conf' });
}

function commitPolicyPath(): string {
  return join(claudeHooksDir(), 'commit-policy');
}

/**
 * `bash <path>`, quoted, rather than the bare path the other two entries use.
 *
 * It was written this way to dodge a real bug — `writeText` created every file 0644, so a hook
 * invoked by path alone was a permission error the harness reported as a failed hook rather
 * than a block. **That bug is fixed at the source**: a planned `.sh` carries `0o755` and a
 * re-run repairs the bit on scripts installed before it did (`planned()` in `render/context.ts`,
 * `pendingMode` in `lib/write-plan.ts`). So this form is no longer load-bearing.
 *
 * It stays anyway, and normalising it would be the worse change. `settings.json` is merged, and
 * `mergeArrays` de-duplicates by exact JSON: a changed command string is a *new* entry beside
 * the old one, not a replacement. Measured 2026-09-18 — merging a bare-path `Stop` entry into a
 * settings file holding this one leaves **two**, and the gate then runs twice on every Stop for
 * everyone who already ran `setup`. The cost of keeping it is one inconsistent-looking line;
 * the cost of fixing it is a duplicated hook in installs nobody can reach to clean up.
 *
 * The one thing that must not change is the string itself. Whatever this returns has to keep
 * matching what previous versions wrote, byte for byte, or a re-run doubles the entry —
 * `tests/hooks.test.ts` pins that a re-merge adds nothing.
 */
function gateCommand(): string {
  return `bash "${join(claudeHooksDir(), 'completion-gate.sh')}"`;
}

/**
 * One entry per guard, both matching `Bash`, rather than one entry carrying two commands.
 * `mergeArrays` de-duplicates by exact JSON, so entries that stand beside each other are matched
 * and skipped one at a time: a person who already has the commit guard installed and gains the
 * delete guard on a re-run acquires the new entry alone. Folded into a single entry's `hooks`
 * array, the pair would be one value that differs from the installed one, and the merge would
 * leave both — the commit guard firing twice on every Bash call.
 */
function bashGuardEntry(script: string): Record<string, unknown> {
  return {
    matcher: 'Bash',
    hooks: [{ type: 'command', command: `${join(claudeHooksDir(), script)}` }],
  };
}

/**
 * The entry `write-doc-check: every` adds (write-doc-ste D7): `check.sh hook` on every `Write` and
 * `Edit`. The command is the script's absolute path and the word `hook`, unquoted, the form the
 * guards' entries take (`PLAN.md` BD-6). Like every string in this file, it is fixed once a
 * release carries it: the merge de-duplicates by exact JSON, so a changed spelling would sit
 * beside the old entry and check every save twice (see `gateCommand`). No timeout, as the guards
 * have none: the script reads one payload and one file.
 */
function writeDocCheckEntry(): Record<string, unknown> {
  return {
    matcher: 'Write|Edit',
    hooks: [{ type: 'command', command: `${writeDocCheckScript()} hook` }],
  };
}

type HookName =
  | 'commit-guard'
  | 'delete-guard'
  | 'write-doc-check'
  | 'session-banner'
  | 'completion-gate';

export type HookEntry = {
  name: HookName;
  event: string;
  entry: Record<string, unknown>;
  scripts: HookScript[];
};

export type HookScript = GlobalFile & { companions: GlobalFile[] };

export function hookEntries(): HookEntry[] {
  return [
    {
      name: 'commit-guard',
      event: 'PreToolUse',
      entry: bashGuardEntry('commit-guard.sh'),
      scripts: [
        hookScript('commit-guard.sh', [
          { path: commitPolicyPath(), label: COMMIT_POLICY_LABEL },
        ]),
      ],
    },
    {
      name: 'delete-guard',
      event: 'PreToolUse',
      entry: bashGuardEntry('delete-guard.sh'),
      scripts: [hookScript('delete-guard.sh')],
    },
    {
      name: 'write-doc-check',
      event: 'PostToolUse',
      entry: writeDocCheckEntry(),
      scripts: [{ ...writeDocCheckFile(), companions: [] }],
    },
    {
      name: 'session-banner',
      event: 'SessionStart',
      entry: {
        matcher: 'startup|resume',
        hooks: [
          {
            type: 'command',
            command: `${join(claudeHooksDir(), 'session-banner.sh')}`,
            timeout: 5,
          },
        ],
      },
      scripts: [hookScript('session-banner.sh')],
    },
    {
      // No matcher: `Stop` has no tool or source to match on. The timeout is generous because the
      // entry runs the repo's own gate command, and a hook killed at the timeout does not block —
      // a suite slower than this is a gate that quietly never fires. It sits 30 seconds above the
      // script's own 570-second limit, read from the clock, so the script stops the gate and
      // blocks before the harness kills it; `tests/completion-gate.test.ts` holds the two apart.
      // 600 is also the documented default for a command hook.
      name: 'completion-gate',
      event: 'Stop',
      entry: { hooks: [{ type: 'command', command: gateCommand(), timeout: 600 }] },
      scripts: [hookScript('completion-gate.sh')],
    },
  ];
}

/**
 * Entries an earlier release wrote and no release writes now. The merge de-duplicates by exact
 * JSON, so a changed entry lands beside its old copy, not over it; and Claude Code de-duplicates
 * command hooks by their command string, so with both installed, which `timeout` applies is not
 * documented. A run takes the old copy out, matched byte for byte like every leftover, so an
 * entry a person edited stays theirs.
 */
function retiredEntries(): { event: string; entry: Record<string, unknown> }[] {
  return [
    ...[120, 330].map((timeout) => ({
      event: 'Stop',
      entry: { hooks: [{ type: 'command', command: gateCommand(), timeout }] },
    })),
  ];
}

function hookScript(name: string, companions: GlobalFile[] = []): HookScript {
  return { path: join(claudeHooksDir(), name), label: SCRIPT_LABELS[name] ?? name, companions };
}

export function hookScriptFiles(): HookScript[] {
  return hookEntries().flatMap((entry) => entry.scripts);
}

function settingsMerge(
  ctx: RenderContext,
  want: HookSet,
  style: string | null,
  docCheck: boolean,
): PlannedFile {
  const wanted: Record<HookName, boolean> = {
    'commit-guard': want.guard,
    'delete-guard': want.deleteGuard,
    'write-doc-check': docCheck,
    'session-banner': want.banner,
    'completion-gate': want.gate,
  };
  const hooks: Record<string, unknown[]> = {};
  for (const { name, event, entry } of hookEntries()) {
    if (!wanted[name]) continue;
    hooks[event] = [...(hooks[event] ?? []), entry];
  }

  const body: Record<string, unknown> = {};
  if (Object.keys(hooks).length > 0) body.hooks = hooks;
  if (style !== null) body.outputStyle = style;

  return planned(
    ctx,
    claudeSettingsFile(),
    settingsLabel(Object.keys(hooks).length > 0, style !== null),
    `${JSON.stringify(body, null, 2)}\n`,
    {
      strategy: 'merge-json',
      stamp: false,
    },
  );
}

function settingsLabel(hasHooks: boolean, hasStyle: boolean): string {
  if (hasHooks && hasStyle) return 'settings.json — hook entries and output style merged in';
  if (hasStyle) return 'settings.json — output style merged in';
  return 'settings.json — hook entries merged in';
}

function pruningLabel(contents: string, removed: number): string {
  const body: unknown = JSON.parse(contents);
  const hasHooks = isRecord(body) && isRecord(body.hooks) && Object.keys(body.hooks).length > 0;
  const hasStyle = isRecord(body) && body.outputStyle !== undefined;
  const entries = `${removed} hook ${removed === 1 ? 'entry' : 'entries'} removed`;
  if (hasHooks) return `${settingsLabel(true, hasStyle)}, ${removed} removed`;
  if (hasStyle) return `${settingsLabel(false, true)}, ${entries}`;
  return `settings.json — ${entries}`;
}

export async function hookLeftovers(wanted: PlannedFile[]): Promise<Prune[]> {
  const onDisk = await settingsOnDisk();
  if (onDisk === null) return [];
  const installed = isRecord(onDisk.hooks) ? onDisk.hooks : {};
  const kept = wanted.flatMap((file) => {
    const hooks = plannedHooks([file]);
    return hooks === null
      ? []
      : Object.entries(hooks).flatMap(([event, entries]) =>
          (Array.isArray(entries) ? entries : []).map((entry: unknown) => ({ event, entry })),
        );
  });
  return [...hookEntries(), ...retiredEntries()]
    .filter(
      ({ event, entry }) => !kept.some((k) => k.event === event && sameJson(k.entry, entry)),
    )
    .filter(({ event, entry }) => {
      const list = installed[event];
      return Array.isArray(list) && list.some((item) => sameJson(item, entry));
    })
    .map(({ event, entry }) => ({ at: ['hooks', event], item: entry }));
}

async function settingsOnDisk(): Promise<Record<string, unknown> | null> {
  if (!(await exists(claudeSettingsFile()))) return null;
  try {
    const body: unknown = JSON.parse(await readText(claudeSettingsFile()));
    return isRecord(body) ? body : null;
  } catch {
    return null;
  }
}

export function withPrune(file: PlannedFile | undefined, prune: Prune[]): PlannedFile {
  const base: PlannedFile = file ?? {
    path: claudeSettingsFile(),
    contents: '{}\n',
    label: '',
    strategy: 'merge-json',
  };
  return { ...base, prune, label: pruningLabel(base.contents, prune.length) };
}

export function settingsRuns(settings: unknown, path: string): boolean {
  const hooks = isRecord(settings) && isRecord(settings.hooks) ? settings.hooks : {};
  const tilde = contractHome(path);
  const rest = tilde.slice(1);
  const spellings = tilde.startsWith('~')
    ? [path, tilde, `$HOME${rest}`, `\${HOME}${rest}`]
    : [path];
  return commandsIn(hooks).some((command) => spellings.some((s) => command.includes(s)));
}

export function declinedHookHelp(plan: PlannedFile[]): string | null {
  const hooks = plannedHooks(plan);
  if (hooks === null) return null;
  const dirs = scriptDirs(plan, hooks);
  return [
    `\nHooks were in that plan, so ${contractHome(claudeSettingsFile())} is untouched. This is what`,
    'a run would merge into it, if you would rather add it by hand:',
    '',
    hookSnippet(hooks),
    ...(dirs.length > 0
      ? ['', `Its scripts are written to ${dirs.join(' and ')} when you accept a run.`]
      : []),
  ].join('\n');
}

function plannedHooks(plan: PlannedFile[]): Record<string, unknown> | null {
  const merge = plan.find(
    (f) => f.path === claudeSettingsFile() && f.strategy === 'merge-json',
  );
  if (merge === undefined) return null;
  const body: unknown = JSON.parse(merge.contents);
  const hooks = isRecord(body) ? body.hooks : undefined;
  return isRecord(hooks) && Object.keys(hooks).length > 0 ? hooks : null;
}

function scriptDirs(plan: PlannedFile[], hooks: Record<string, unknown>): string[] {
  const dirs = commandsIn(hooks).flatMap((command) =>
    plan.filter((f) => command.includes(f.path)).map((f) => contractHome(dirname(f.path))),
  );
  return [...new Set(dirs)];
}

function commandsIn(hooks: Record<string, unknown>): string[] {
  return Object.values(hooks)
    .flatMap((entries) => (Array.isArray(entries) ? entries : []))
    .flatMap((entry) => (isRecord(entry) && Array.isArray(entry.hooks) ? entry.hooks : []))
    .flatMap((hook) =>
      isRecord(hook) && typeof hook.command === 'string' ? [hook.command] : [],
    );
}

function hookSnippet(hooks: Record<string, unknown>): string {
  const parts = Object.entries(hooks).map(([event, entries]) => {
    const lines = (Array.isArray(entries) ? entries : [entries]).map((e) => `    ${inline(e)}`);
    return `  ${JSON.stringify(event)}: [\n${lines.join(',\n')}\n  ]`;
  });
  return `"hooks": {\n${parts.join(',\n')}\n}`;
}

function inline(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(inline).join(', ')}]`;
  if (isRecord(value)) {
    const fields = Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${inline(v)}`);
    return `{ ${fields.join(', ')} }`;
  }
  return JSON.stringify(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
