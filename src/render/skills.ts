import { join } from 'node:path';
import { exists, readText } from '../lib/disk.ts';
import { claudeSkillsDir, repoRoot } from '../lib/paths.ts';
import { docStem, itemsDirFor } from '../lib/repo-config.ts';
import { readStamp, stampAfterFrontmatter, stampLine } from '../lib/stamp.ts';
import { fill } from '../lib/template.ts';
import type { GlobalFile, PlannedFile } from '../lib/types.ts';
import {
  answer,
  boardFile,
  hasBoard,
  isShortTrack,
  ledgerFile,
  planned,
  type RenderContext,
  trackOf,
  workRecordShape,
} from './context.ts';

const SKILLS = ['close-out', 'scope', 'passoff', 'handoff', 'clean-up'] as const;

const LIGHT_SKILLS = ['close-out', 'handoff'] as const;

/**
 * `/audit` is written exactly where `/autopilot` is, because `/autopilot` loads it with the Skill
 * tool for its "audit first" option, and it writes board rows, which project folders keep none of
 * (audit-skill DESIGN 4.1). It carries no `disable-model-invocation`: the harness blocks a model's
 * Skill call to a skill that sets it, so `/autopilot` could not load it (owner, 2026-10-15).
 */
const AUTOPILOT_SKILLS = ['autopilot', 'audit'] as const;

/**
 * shared-skills-track D1 and D2: the two skills whose body follows the folder's own track and work
 * record. One copy in `~/.claude/skills/` carried the last run's track, or the first target's
 * names (F3, F4, F7), so each target gets its own under `<target>/.claude/skills/`. The global
 * copies leave through `leftovers`, because `skillFiles()` still names them: a personal skill wins
 * a name clash with a project one (F14), so a kept global copy would hide every target's.
 */
const TRACK_SKILLS: readonly string[] = ['close-out', 'handoff'];

export function skillFiles(): GlobalFile[] {
  const names = new Set<string>([...SKILLS, ...LIGHT_SKILLS, 'delegate', ...AUTOPILOT_SKILLS]);
  return [...names].map((name) => ({ path: skillPath(name), label: skillLabel(name) }));
}

function skillPath(name: string): string {
  return join(claudeSkillsDir(), name, 'SKILL.md');
}

function skillLabel(name: string): string {
  return `skill — /${name}`;
}

export async function renderSkills(ctx: RenderContext): Promise<PlannedFile[]> {
  const names = wantedSkills(ctx).filter((name) => !TRACK_SKILLS.includes(name));
  return Promise.all(names.map((name) => renderSkill(ctx, name, skillPath(name))));
}

export async function renderTargetSkills(ctx: RenderContext): Promise<PlannedFile[]> {
  const root = ctx.repo?.scan.path;
  if (!root) return [];
  return Promise.all(
    targetSkills(ctx).map((name) => renderSkill(ctx, name, targetSkillPath(root, name))),
  );
}

function targetSkills(ctx: RenderContext): string[] {
  return wantedSkills(ctx).filter((name) => TRACK_SKILLS.includes(name));
}

function targetSkillPath(root: string, name: string): string {
  return join(root, '.claude', 'skills', name, 'SKILL.md');
}

export function targetSkillIgnores(ctx: RenderContext): string[] {
  return targetSkills(ctx).map((name) => `.claude/skills/${name}/`);
}

export async function shadowingCopies(planned: string[]): Promise<string[]> {
  const found = await Promise.all(
    TRACK_SKILLS.filter((name) => planned.some((path) => isTargetCopy(path, name))).map(
      async (name) => ((await isKeptCopy(skillPath(name))) ? skillPath(name) : null),
    ),
  );
  return found.filter((path): path is string => path !== null);
}

function isTargetCopy(path: string, name: string): boolean {
  return path !== skillPath(name) && path.endsWith(join('.claude', 'skills', name, 'SKILL.md'));
}

async function isKeptCopy(path: string): Promise<boolean> {
  if (!(await exists(path))) return false;
  const stamp = readStamp(await readText(path));
  return stamp === null || stamp.adapted;
}

function wantedSkills(ctx: RenderContext): string[] {
  return answer(ctx, 'skills', 'none') === 'all' ? [...offeredSkills(ctx)] : [];
}

export function rendersDelegate(ctx: RenderContext): boolean {
  return wantedSkills(ctx).includes('delegate');
}

export function rendersAutopilot(ctx: RenderContext): boolean {
  return wantedSkills(ctx).includes('autopilot');
}

function offeredSkills(ctx: RenderContext): readonly string[] {
  if (trackOf(ctx).weight === 'light') return LIGHT_SKILLS;
  if (isShortTrack(ctx)) return SKILLS.filter((name) => name !== 'clean-up');
  if (!trackOf(ctx).usesGit) return SKILLS;
  return workRecordShape(ctx) === 'folders'
    ? [...SKILLS, 'delegate']
    : [...SKILLS, 'delegate', ...AUTOPILOT_SKILLS];
}

async function renderSkill(
  ctx: RenderContext,
  name: string,
  path: string,
): Promise<PlannedFile> {
  const source = await readText(join(repoRoot(), 'templates', 'skills', `${name}.md`));
  const filled = fill(source, variables(ctx, name, shapeOf(ctx)));
  const body = stampAfterFrontmatter(filled, stampLine(ctx.stamp));
  return planned(ctx, path, skillLabel(name), body, { stamp: false });
}

type SkillShape = {
  short: boolean;
  board: boolean;
  code: boolean;
  git: boolean;
  folders: boolean;
  items: boolean;
};

function shapeOf(ctx: RenderContext): SkillShape {
  const track = trackOf(ctx);
  const folders = workRecordShape(ctx) === 'folders';
  return {
    short: isShortTrack(ctx),
    board: hasBoard(ctx),
    code: track.workKind === 'code',
    git: track.usesGit,
    folders,
    items: hasBoard(ctx) && !folders,
  };
}

type RecordNames = { ledger: string; ledgerStem: string; items: string };

function namesOf(ctx: RenderContext): RecordNames {
  const ledger = ledgerFile(ctx);
  return {
    ledger,
    ledgerStem: docStem(ledger),
    items: ctx.repo?.scan.itemsDoc ?? itemsDirFor(boardFile(ctx)),
  };
}

function legacyBoard(names: RecordNames): string {
  return `On a 1.x board, with no \`${names.items}/\` folder beside it`;
}

function commitLookup(indent: string): string[] {
  return [
    `${indent}To find the commit for row <n>, list the commits whose message names the row,`,
    `${indent}\`git log --all --format='%h %d %s' -E --grep='row <n>([^0-9]|$)'\`, and when none`,
    `${indent}does, the commits that change its files, \`git log --all --format='%h %d %s' -- <files>\`.`,
    `${indent}Read each with \`git show --stat <hash>\` and take the one that holds the item's code,`,
    `${indent}never a board-only, sign-off or fold commit. A commit on a worktree branch \`main\` does`,
    `${indent}not hold yet counts; name the branch after the hash. When it is not clear, ask the owner.`,
  ];
}

function doneLookup(): string[] {
  return [
    '- Before you hold a row behind a `DONE` row, check git: a row written as `DONE` before',
    "  standard 2.2.0 may already be committed. When the lookup finds the item's code commit,",
    '  move the row to `COMMITTED, <date>, <hash>` (on a 1.x board, `COMMITTED, <step>, <hash>`)',
    '  and count it as finished. That move is a fact read from git. When the lookup is not clear,',
    "  keep the row held and put it in the owner's report.",
    ...commitLookup('  '),
  ];
}

function variables(
  ctx: RenderContext,
  name: string,
  shape: SkillShape,
): Record<string, string | null> {
  const landing = landingOf(ctx, shape);
  if (name === 'close-out') {
    return closeOutVars(shape, namesOf(ctx), wantedSkills(ctx).includes('clean-up'), landing);
  }
  if (name === 'handoff') return handoffVars(shape, namesOf(ctx));
  if (name === 'passoff') return passoffVars(shape, namesOf(ctx), ownersCall(ctx));
  if (name === 'clean-up') return cleanUpVars(shape, namesOf(ctx), landing);
  if (name === 'delegate') return delegateVars(ctx, shape, landing);
  if (name === 'autopilot') return autopilotVars(ctx);
  if (name === 'audit') return auditVars(ctx);
  return {};
}

function auditVars(ctx: RenderContext): Record<string, string> {
  return {
    BOARD_FILE: boardFile(ctx),
    ITEMS_DIR: namesOf(ctx).items,
    TIER_TABLE: tierTable(ctx, ''),
  };
}

function agentCommits(ctx: RenderContext): boolean {
  const policy = answer(ctx, 'commitPolicy', 'print-blocks');
  return policy === 'agent-commits' || policy === 'agent-pushes';
}

function agentPushes(ctx: RenderContext): boolean {
  return answer(ctx, 'commitPolicy', 'print-blocks') === 'agent-pushes';
}

/**
 * Who lands a signed-off branch. `none`: the run merges nothing (every policy but `agent-pushes`).
 * `step`: a board's land step (D1), where the profile sets `landStep`. `direct`: everywhere else
 * under `agent-pushes`, project folders among them, where the builder rule and the worktree step
 * say the session fast-forwards and pushes, and nothing in the text reserves git for the owner
 * (D6 As built, 2026-10-16). `wk`: a board whose profile sets `landStep: "wk"`, where wk's
 * queue gates the tree that lands, moves the base and pushes (board row 132). Only `agent-pushes`
 * lets anything move the base, so under every other policy the key changes nothing.
 */
type Landing = 'none' | 'step' | 'direct' | 'wk';

function landingOf(ctx: RenderContext, shape: SkillShape): Landing {
  if (!agentPushes(ctx)) return 'none';
  if (shape.folders) return 'direct';
  if (proseLandStep(ctx)) return 'step';
  return rendersDelegate(ctx) && answer(ctx, 'landStep') === 'wk' ? 'wk' : 'direct';
}

function proseLandStep(ctx: RenderContext): boolean {
  return answer(ctx, 'landStep') === 'prose';
}

function delegateVars(
  ctx: RenderContext,
  shape: SkillShape,
  landing: Landing,
): Record<string, string | null> {
  const lands = landing === 'step';
  const commits = agentCommits(ctx);
  const vars = shape.folders
    ? delegateFolderVars()
    : delegateBoardVars(ctx, namesOf(ctx), commits, landing);
  const removal = lands || landing === 'wk' ? 7 : 6;
  return {
    ...vars,
    ...spawnVars(landing, commits, removal, shape.folders ? '<phase-slug>' : 'row-<N>'),
    TIER_TABLE: tierTable(ctx, ''),
    LAND_STEP: landStepOf(landing),
    WORKTREE_STEP:
      landing === 'wk'
        ? wkWorktreeStep(removal, 'run')
        : worktreeStep(
            removal,
            'run',
            [
              'Remove each worktree that is finished: every builder, auditor and relayed pass that came',
              'back with a worktree path and a branch. The branch is the name its report gave, never the',
              'one the Agent tool returned. A',
            ],
            landing,
          ),
    COMMIT_RULE: builderRule(commits, landing),
    AUDIT_DIAL: !shape.folders && landing !== 'none' ? auditDial(lands) : '',
  };
}

function landStepOf(landing: Landing): string | null {
  if (landing === 'step') return landStep();
  if (landing === 'wk') return wkLandStep();
  return null;
}

/**
 * Board row 132: under wk's queue the lead makes each worktree itself and spawns with no
 * `isolation`, because worktree isolation makes a worktree of the session's own repository, not
 * the workspace `wk new` made (wk row 16's run, 2026-10-17). Every other landing keeps the
 * isolated text, byte for byte. `stem` is what a renamed branch starts with: `row-<N>` on a
 * board, `<phase-slug>` on project folders.
 */
function spawnVars(
  landing: Landing,
  commits: boolean,
  removal: number,
  stem: string,
): Record<string, string | null> {
  return landing === 'wk' ? wkSpawnVars() : isolatedSpawnVars(commits, removal, stem);
}

/**
 * Owner, 2026-10-21: worktree isolation names every subagent branch `worktree-agent-<random id>`,
 * and one repo held dozens that said nothing of what they held. The WorktreeCreate hook gets only
 * that random name, and a rename after the subagent stops would leave the lead holding a name that
 * no longer exists, so each subagent renames its own branch first and reports the name that took.
 */
function renameRule(name: string): string {
  return [
    "- Before anything else, from your worktree's own directory, run",
    `  \`git branch -m ${name}\` as one plain command. If git refuses because the name exists, add`,
    '  `-2`, then `-3`, until it takes. Report the name that took; it is your branch everywhere below.',
  ].join('\n');
}

function isolatedSpawnVars(
  commits: boolean,
  removal: number,
  stem: string,
): Record<string, string> {
  return {
    BUILD_SPAWN: [
      'Spawn one Agent with `model` from the tiers above and `isolation: "worktree"`. A worktree holds',
      'only the files git tracks, and an agent in one cannot run git on another worktree. So before you',
      'write the brief:',
    ].join('\n'),
    BRIEF_NAMES: [
      "Write the base branch's name and the patch path where the rules below say `<base>` and",
      '  `<patch>`.',
      `- Pick the branch name, \`${stem}-build\`, and write it where the rules below say \`<name>\`.`,
      '  Worktree isolation names every subagent branch `worktree-agent-<random id>`, and a list of',
      "  those says nothing about what each one holds. The worktree's folder keeps its `agent-` name,",
      '  so a cleanup that finds worktrees by their folder name still finds it. From here on, a',
      "  subagent's branch is the name its report gives, never the one the Agent tool returned.",
    ].join('\n'),
    BUILDER_RENAME: renameRule('<name>'),
    RELAY_BRIEF: [
      ', plus the builder rule',
      `that renames the branch, with \`<name>\` as \`${stem}-build-pass<k>\`. Count the passes: the`,
      'sign-off names them.',
    ].join('\n'),
    BASE_RULE: [
      "Before the first gate, run the fresh-checkout recipe in the repo's working standard, and bring",
      "  the worktree to the base branch: from your worktree's own directory, run",
      '  `git merge --ff-only <base>` as one plain command, with the branch name written out, never',
      '  through a shell variable or `git -C`. A worktree can start from a stale base, and its gates then',
      '  report on old code.',
    ].join('\n'),
    AUDIT_SPAWN: [
      'Spawn a second Agent with its own `isolation: "worktree"`, never the builder\'s. A subagent in a',
      'shared worktree edits source even when it is told only to review.',
    ].join('\n'),
    AUDIT_RENAME: renameRule(`${stem}-audit`),
    AUDIT_REPRO: [
      'Bring your own worktree to the base branch with `git merge --ff-only <base>`, run from your',
      "  worktree's own directory as one plain command, then reproduce the change there.",
      `  ${auditSource(commits)}`,
      "  Never run `git -C` on the builder's worktree: worktree isolation refuses it. Where the change",
      "  does not apply, report the command's output, and never copy files across by hand.",
    ].join('\n'),
    AUDIT_KEPT: commits
      ? [
          '',
          `The auditor's branch now holds the builder's commits, so step ${removal} keeps the auditor's`,
          "worktree until the builder's branch is merged. Expect that.",
        ].join('\n')
      : '',
  };
}

function auditSource(commits: boolean): string {
  if (commits)
    return [
      "Take it from the builder's branch: from your worktree's own directory, run",
      "  `git merge --ff-only <the builder's branch>` as one plain command. Where the builder",
      '  reports that a hook blocked its commit, do not merge:',
      `  ${APPLY_PATCH}.`,
    ].join('\n');
  return [
    "Take it from the builder's patch: from your worktree's own directory,",
    `  ${APPLY_PATCH}. The`,
    "  `git add -N` puts the new files in your diffstat, so it can match the builder's.",
  ].join('\n');
}

function wkSpawnVars(): Record<string, string | null> {
  return {
    BUILDER_RENAME: null,
    AUDIT_RENAME: null,
    RELAY_BRIEF: '. Count the passes: the\nsign-off names them.',
    BUILD_SPAWN: [
      'Check wk first: from the primary checkout, `wk config show` must give `enabled = true` under',
      '`[landing]` and at least one `[[gates.run]]`. Without them `wk submit` refuses or the base never',
      "moves, so stop and say so. Then make the builder's workspace: run `wk new <n>` with the item's",
      'number: wk cuts a worktree from the base on the branch `wk/<n>` and prints only its absolute',
      'path. Spawn one Agent with `model` from the tiers above and no `isolation` parameter, because',
      "worktree isolation makes a new worktree of this session's own repository, never the workspace",
      'wk made. A workspace holds only the files git tracks. So before you write the brief:',
    ].join('\n'),
    BRIEF_NAMES: [
      "Write the base branch's name, the workspace's path and the patch path where the rules below",
      '  say `<base>`, `<workspace>` and `<patch>`.',
    ].join('\n'),
    BASE_RULE: [
      'Work only in `<workspace>`: run git as `git -C <workspace>`, give every path absolute, and',
      '  where a tool needs a working directory, use a subshell, `(cd <workspace> && ...)`. Never `cd`',
      '  at the top level of a shell call. You start in the primary checkout, so a relative path',
      "  writes there. Before the first gate, run the fresh-checkout recipe in the repo's working",
      '  standard in the workspace. `wk new` cut it from the base, so it needs no merge.',
    ].join('\n'),
    AUDIT_SPAWN: [
      "Make the auditor's worktree yourself, from the primary checkout:",
      "`git worktree add --detach <a fresh path> <the builder's branch>`. It is detached because git",
      "checks a branch out in one worktree at a time, and the builder's workspace holds that one. Spawn",
      "a second Agent with no `isolation`, and give it that path, never the builder's workspace. A",
      'subagent in a shared worktree edits source even when it is told only to review.',
    ].join('\n'),
    AUDIT_REPRO: [
      'Work only in your own worktree, with `git -C <your worktree>`, absolute paths, and a subshell,',
      '  `(cd <your worktree> && ...)`, where a tool needs a working directory. The lead made it at',
      "  the builder's branch, so it holds the change: your diffstat is",
      '  `git -C <your worktree> diff --stat <base>...HEAD`. Where the builder reports that a hook',
      '  blocked its commit, the branch is still where `wk new` cut it, so reproduce the change from',
      '  the patch:',
      `  ${APPLY_PATCH}.`,
      "  Your diffstat is then `git -C <your worktree> diff --stat HEAD`. Read the builder's workspace",
      '  only through its branch, and never write it. Where the patch does not apply, report the',
      "  command's output, and never copy files across by hand.",
    ].join('\n'),
    AUDIT_KEPT: [
      '',
      "The auditor's worktree now holds the builder's commits, so `wk gc` keeps it until the builder's",
      'changeset lands. Expect that.',
    ].join('\n'),
  };
}

function builderRule(commits: boolean, landing: Landing): string {
  if (landing === 'wk') return wkBuilderRule();
  if (landing === 'direct')
    return [
      'Commit on your own worktree branch, naming the exact files in both the `git add` and',
      '  the commit. This session lands your branch once the item is signed off: it runs',
      '  `git merge --ff-only` and `git push` on the base. If a hook blocks the commit, print the',
      '  two commit blocks, do not work around it, and make the patch the auditor works from:',
      `  ${MAKE_PATCH} List in your report every file the change adds.`,
    ].join('\n');
  if (landing === 'step')
    return [
      'Commit on your own worktree branch, naming the exact files in both the `git add` and',
      "  the commit. The merge into the base and the push are the land step's (step 6), which this",
      '  session sends you after the audit. If a hook blocks the commit, print the two commit',
      '  blocks, do not work around it, and make the patch the auditor works from:',
      `  ${MAKE_PATCH} List in your report every file the change adds.`,
    ].join('\n');
  if (commits)
    return [
      'Commit on your own worktree branch, naming the exact files in both the `git add` and',
      '  the commit. Never push and never merge. If a hook blocks the commit, print the two',
      '  commit blocks, do not work around it, and make the patch the auditor works from:',
      `  ${MAKE_PATCH} List in your report every file the change adds.`,
    ].join('\n');
  return [
    'Do not commit. Leave the change in the worktree. When it is done, make the patch the',
    `  auditor works from: ${MAKE_PATCH} List in your report every file the change adds.`,
  ].join('\n');
}

function auditDial(lands: boolean): string {
  return [
    '',
    '',
    'Under `/autopilot`, where its opening round chose audits by tier, a Mechanical or Light item',
    'lands on its gates with no auditor unless a trigger fires: a file changed outside its "Files it',
    'owns", a fix round or a relay pass, a number claimed, a diffstat above `/autopilot`\'s audit',
    "trigger, or a decider's load-bearing mark. Read the triggers from the builder's report, which",
    'carries the diffstat, the files changed, the relay passes and the numbers claimed. A report',
    'that lacks the diffstat or the file list is itself a trigger. With no trigger, step 4 signs it',
    "off on the builder's report, with the verdict",
    lands
      ? '"not audited: <tier>, no trigger", and step 6 runs its gates again where the base moved.'
      : '"not audited: <tier>, no trigger".',
  ].join('\n');
}

function landStep(): string {
  return [
    '## 6. Land it',
    '',
    "After step 4 signs an item off, land it: the base takes the builder's branch, gated on the tree",
    'that lands, and the push follows. The builder does the merge and the gates in its own worktree,',
    'because its dependencies are there and that worktree is the one place this session never runs',
    'git. Send it, with `SendMessage`, this step as it stands here, with `<base>`, the sign-off lines',
    'and the gate list written in:',
    '',
    "1. Where the item's file is tracked, append these sign-off lines to its close-out section:",
    '   <the lines step 4 wrote>. Commit that file alone, naming it.',
    "2. From your worktree's own directory, run `git rev-parse HEAD` and keep the hash. Then run",
    '   `git merge --no-edit <base>` as one plain command, with the branch name written out. A',
    '   fast-forward and a merge commit are both right.',
    '3. On a conflict in a file your item\'s "Files it owns" lists, resolve it, `git add` that file,',
    '   run `git commit --no-edit`, and say which file and how. On a conflict in any other file, run',
    '   `git merge --abort` and report the file list: that is an undeclared overlap, and the row is',
    '   held.',
    // Step 1's commit is the one ungated commit the skip lands: one file, the item's own. A
    // blocked merge commit and an aborted merge leave HEAD unchanged too, so git's own "already
    // up to date" is the second witness, and step 3's resolved conflict moves HEAD before step 4.
    "4. Run `git rev-parse HEAD` again. When it prints step 2's hash and the merge reported the",
    '   branch already up to date, the base has not moved, and the tree that lands is the one your',
    "   gates passed on, with step 1's commit on top where it was made: skip the install line and",
    '   the gates, and report `base unmoved, gates not re-run` with the hash your gates passed on.',
    "   Otherwise, or where any commit but step 1's came after your last gate run, run the",
    "   fresh-checkout recipe's install line again, then every gate below: <the item's done-when",
    "   gates, and the repo's gate command where it has one>. A gate that cannot run here is",
    '   reported as skipped, with the reason.',
    '5. Report: the merge result with `git rev-parse HEAD`, each gate with its output or the',
    '   `base unmoved` line, and `git status --porcelain`, which must print nothing.',
    '',
    'A builder that returns a pass-off instead of this report is at its budget. Land the row from a',
    "worktree of your own: from the primary checkout, `git worktree add <a fresh path> <the builder's",
    'branch>`, run steps 1 to 5 there with `git -C <that path>`, step 1 only where the pass-off does',
    'not say the lines were committed, and remove that worktree in step 7.',
    '',
    'Then, from the primary checkout, with `git -C` and the branch name written out:',
    '',
    '```bash',
    "git merge --ff-only <the builder's branch>",
    'git push',
    '```',
    '',
    'Never `--force`, and never a rebase: the auditor reproduced the commits that land. A report of',
    '`base unmoved, gates not re-run` lands on the gates the builder already reported; the',
    'fast-forward is what checks that the base still has not moved, and it is refused where it has.',
    "A refused fast-forward holds the row with git's output as its reason; where the base moved",
    'while the builder was gating, send the message once more first, and the second send skips',
    'step 1, whose lines are committed already. A refused push lands the row, stops every later push',
    'in this session, and the rundown says how far ahead the base is. A red gate goes back to the',
    "builder as a blocking finding, through step 4's fix round. A gate that could not run here is",
    'listed under **Not verified**.',
    '',
    'Only now write the record: the log line and `DONE - <date>` on the board, as step 4 says. Under',
    "this policy a row is `DONE` when its commits are on the base. Then step 7 removes the row's",
    'worktrees, whose branches the base now holds.',
    '',
  ].join('\n');
}

function wkBuilderRule(): string {
  return [
    "Commit on the workspace's branch, `wk/<n>`, naming the exact files in both the `git add` and",
    '  the commit. Never merge, never push, and never run `wk submit`: after the audit this session',
    "  submits the workspace to wk's queue (step 6), and wk lands it. wk itself needs no commit to",
    '  land, but the auditor reproduces from your branch, and `wk gc` removes only a workspace with no',
    '  changed path. If a hook blocks the commit, print the two commit blocks, do not work around it,',
    '  and make the patch the auditor works from:',
    `  ${MAKE_PATCH} List in your report every file the change adds.`,
  ].join('\n');
}

/**
 * Row 132, step 2: the land through wk's queue, as wk's usage text gives its commands on
 * 2026-10-17. `wk submit` refuses the main checkout, so it runs in the workspace. A changeset
 * reaches `landed` on wk's landing ref, which is not yet the base where a dirty main checkout
 * blocks the fast-forward (`Blockers` in wk's `internal/landing/ff.go`), so the record waits for
 * the base to hold the commit. `refused` (a conflict with the landing tip) is wk's state too, and
 * without its branch the lead would wait on a changeset that never moves again.
 */
function wkLandStep(): string {
  return [
    "## 6. Submit it to wk's queue",
    '',
    "After step 4 signs an item off, hand the builder's workspace to wk's queue. wk writes the landing",
    'commit, gates the tree that lands, fast-forwards the base and pushes it, so this session runs no',
    'merge and no push of its own. From the primary checkout, with the path and the message written',
    'out, run:',
    '',
    '```bash',
    '(cd <the builder\'s workspace> && wk submit -m "<message>" --row <n>)',
    '```',
    '',
    '`wk submit` refuses the primary checkout, so it runs in the workspace. It takes the',
    "workspace's working tree as a changeset, prints the changeset's id as its only line on stdout,",
    "and starts wk's landing worker. Keep the id. wk writes the landing commit's message as",
    "`row <n>: <message>`, in lowercase. Where the repository's wk config sets",
    '`landing.require_review`, add `--review "<the audit\'s verdict>"`. These words assume wk\'s',
    'defaults with a gate list. Without `[[gates.run]]`, or with `landing.ff_main` or `landing.push`',
    'off, the base moves or is pushed only by `wk land --apply`, which the `landed` case below runs.',
    '',
    'Then read `wk status` until the line for that id says `landed`, `failed` or `refused`, or the',
    'worker stops. Run it again on each turn, or run one background command from the primary checkout',
    'with a limit of its own, such as',
    '`for i in $(seq 60); do wk status | grep -qE "^<id> +(landed|failed|refused)" && break; sleep 30; done`,',
    'and read `wk status` again when it exits. Never a wait with no limit: a worker that stops leaves',
    'the changeset `submitted`, and nothing else ends the wait.',
    '',
    '- **`landed`**: the `commit:` line under the id names the landing commit. The record waits until',
    '  the base holds it, which `git merge-base --is-ancestor <commit> <base>` confirms by exiting 0.',
    '  Where the base is behind, `wk status` says why, and `wk land` prints each dirty path in the',
    '  primary checkout that blocks the fast-forward. Name those files and the session or person that',
    '  owns them, and wait: never stash, reset or commit them yourself. Once `wk land` prints',
    '  `fast-forward possible`, run the `wk land --apply --expect <hash>` command it prints.',
    "- **`failed`**: the gate's name, its reason and the paths it named go back to the builder as a",
    "  blocking finding, through step 4's fix round. The fix round replaces the record lines in the",
    '  close-out section and never appends a second copy. Submit the fixed workspace again; it gets a',
    '  new id.',
    "- **`refused`**: the changeset conflicts with the landing tip, the newest commit on wk's landing",
    '  ref, in the paths listed under it. Send them to the builder, which runs `wk sync` in its',
    '  workspace, resolves a conflict in a file its item\'s "Files it owns" lists, commits, and reports',
    "  which file and how, as a fix round's report does. A conflict in any other file is an undeclared",
    "  overlap, and the row is held. Otherwise submit again, and wk's gates run on the result.",
    '- **Still `submitted`, `landing` or `gated` when the wait ends**: read `wk status` and the end of',
    "  `~/.wk/<repo>/landing.log`, where `<repo>` is the name of the primary checkout's folder. A batch",
    '  in flight with a live worker is waited for again. Otherwise the worker stopped:',
    '  - A start error (a gate that cannot start, such as a missing binary or directory) blames no',
    '    changeset. Fix the cause, which is a fact of this machine and never the tree, then start the',
    '    worker again from the primary checkout with `wk land --loop`, as one background command.',
    '  - `every gate skipped`: a variable a gate needs is unset where the worker runs. Hold the row with',
    "    that line as its reason. The fix is in wk's config, and it is the owner's.",
    '  - `diverged from <base>`: the base and the landing ref each hold a commit the other lacks. Hold',
    "    the row with `wk status`'s line as its reason, and run none of the commands it suggests: the",
    '    owner decides.',
    '',
    'Only now write the record: the log line and the row, as step 4 says. Then step 7 hands the',
    "row's workspaces to `wk gc`.",
    '',
  ].join('\n');
}

function wkWorktreeStep(n: number, maker: 'run' | 'session'): string {
  return [
    `## ${n}. Let wk remove the workspaces this ${maker} made`,
    '',
    'wk judges and removes finished worktrees, the workspaces `wk new` made and the worktrees made',
    'with `git worktree add` among them. From the primary checkout, run `wk gc`, which prints a',
    'verdict and its reasons for each worktree and changes nothing, then `wk gc --apply`. It removes a',
    'worktree only when the base holds its work, it has no changed path, no process stands in it, and',
    'nothing in it has changed for its quiet window (60 minutes by default). It never forces, and it',
    "deletes a branch only where the base holds the branch's commits, so a landed workspace's branch",
    'stays, and a second `wk new <n>` for the same row refuses until that branch is gone. A workspace',
    'whose commit a hook blocked landed from its working tree, so `wk gc` keeps it for its changed',
    'paths: report it to the owner, who removes it.',
    '',
    `Report each worktree this ${maker} made that \`wk gc\` kept, in one line with its verdict. One kept`,
    'only for its quiet window goes at a later `wk gc --apply`, or by the scheduled cleanup that',
    '`wk gc schedule install` sets up, where it is installed. Never run `git worktree remove` or',
    '`git branch -d` on them yourself.',
  ].join('\n');
}

const MAKE_PATCH =
  'run `git add -N` on each file the change adds, then\n  `git diff --binary HEAD > <patch>`.';

/**
 * The auditor applies the patch plainly, then marks the builder's listed new files intent-to-add
 * so its diffstat counts them. Never `git apply -N`: on git 2.49.0 it replaced the auditor's whole
 * index with the patch's new files (307 entries to 2), so every diffstat failed to match (item 95
 * audit, finding B1, reproduced twice).
 */
const APPLY_PATCH =
  'run `git apply <patch>`, then `git add -N` on each file the builder listed as added';

function tierTable(ctx: RenderContext, indent: string): string {
  const tiers = ctx.config.models;
  const rows = [
    `| Deep | ${tiers.deep || '<unset>'} |`,
    `| Default | ${tiers.default || '<unset>'} |`,
    `| Mechanical | ${tiers.fast || '<unset>'} |`,
  ];
  if (answer(ctx, 'modelLightEnabled') === 'yes')
    rows.push(`| Light | ${tiers.light || '<unset>'} |`);
  return ['| Tier | Model |', '|---|---|', ...rows]
    .map((row) => indent + row)
    .join('\n')
    .trimStart();
}

function autopilotVars(ctx: RenderContext): Record<string, string | null> {
  const commits = agentCommits(ctx);
  const autonomy = agentPushes(ctx) ? autopilotAutonomy(ctx) : autopilotSupervised();
  if (agentPushes(ctx))
    return {
      ...autopilotNames(ctx),
      ...autopilotLanding(proseLandStep(ctx)),
      ...autonomy,
      END_COMMIT: endCommit(),
    };
  return {
    ...autopilotNames(ctx),
    ...autonomy,
    LAND_ROUTE: '',
    SPLIT_JOIN: commits ? splitJoin() : '',
    AFTER_UNCOMMITTED: [
      ...(commits
        ? [
            '- A row whose predecessor in its lane, or an item its "Waits on" names, was signed off in',
            "  this run builds from that row's worktree branch, and the rundown's merge order lists the",
            '  predecessor first. Where a hook blocked that commit, the predecessor is not committed:',
            '  the row is held, and its "Waits on" names the commit it waits for.',
          ]
        : [
            '- A `DONE` row is built and recorded, but the owner has not committed it. A row that waits on',
            '  one, in its lane or in its "Waits on", is held, and',
            '  its "Waits on" names the commit it waits for. Nothing is built on work the owner has not seen.',
          ]),
      ...doneLookup(),
    ].join('\n'),
    FOLD_COMMIT: "and its commit blocks join the rundown's.",
    COMMIT_BLOCKS: commits
      ? [
          '**Commit blocks**: for each worktree, its branch, in the merge order above, and the two',
          '      blocks for a worktree whose commit a hook blocked. No branch is pushed or merged.',
        ].join('\n')
      : [
          '**Commit blocks**: for each worktree, the two blocks the owner runs, `git -C <worktree>',
          '      add <files>` and `git -C <worktree> commit <files> -m "..."`, naming the same files.',
        ].join('\n'),
    END_COMMIT: null,
  };
}

function splitJoin(): string {
  return [
    '',
    "Under this policy the integration sub-row's builder starts from the first sub-row's branch and",
    "merges each other sub-row's branch into its own before it builds. Their files are disjoint, so a",
    'merge that conflicts means the split was wrong, and the row is held.',
  ].join('\n');
}

function autopilotNames(ctx: RenderContext): Record<string, string> {
  return {
    LEDGER_FILE: ledgerFile(ctx),
    BOARD_FILE: boardFile(ctx),
    ITEMS_DIR: namesOf(ctx).items,
    TIER_TABLE: tierTable(ctx, '   '),
  };
}

function autopilotLanding(lands: boolean): Record<string, string> {
  return {
    AFTER_UNCOMMITTED: [
      '- A row whose predecessor in its lane, or an item its "Waits on" names, was signed off in',
      "  this run is runnable once that row has landed (`/delegate`'s step 6): it builds from the",
      '  base, which now holds the predecessor. A predecessor whose landing is held holds it.',
      ...doneLookup(),
    ].join('\n'),
    SPLIT_JOIN: '',
    LAND_ROUTE: lands
      ? [
          '',
          '   Under this policy the record follows the landing: route a signed-off row to',
          "   `/delegate`'s step 6, and write the log line and `COMMITTED, <date>, <hash>` when its",
          '   fast-forward lands.',
        ].join('\n')
      : '',
    FOLD_COMMIT: "and its commit is step 4's.",
    COMMIT_BLOCKS: [
      '**Landed**: for each row, its branch, the merge commit or fast-forward, and',
      '      whether the push went; the rows landed and not pushed, with how far ahead the base is;',
      '      and the exact files step 4 commits.',
    ].join('\n'),
  };
}

function autopilotSupervised(): Record<string, string | null> {
  return {
    EXTRA_DEFAULTS: null,
    CROSS_BOARD: null,
    SCOPE_FIRST: '- Its prompt does not say to scope first.',
    SHARED_WINDOW: '',
    DEEP_ROWS_OPTIONS: '. Several may be chosen; none is the default.',
    AUTONOMY_CALL: null,
    STATE_EXTRAS: null,
    SCOPE_RUN: null,
    QUESTION_RULE: [
      '4. **A question a builder reports for the owner** is answered here, never by asking. Where it only',
      ...heldQuestion(),
    ].join('\n'),
    CROSS_BOARD_HOLD: null,
    DECISIONS_SECTION: '**Decisions waiting for the owner**, copy variants among them.',
  };
}

function heldQuestion(): string[] {
  return [
    '   implements a decision the row or the design already made, take it, and log it under',
    '   **Judgment calls** with a one-line reversal. Anything else holds the row, with the question',
    '   under **Held**, even when the builder finished.',
  ];
}

function autopilotAutonomy(ctx: RenderContext): Record<string, string | null> {
  return {
    EXTRA_DEFAULTS: [
      '| Audit trigger: diffstat | More than 300 lines changed, or more than 8 files |',
      '| Decider questions per row | 3, then the row is held |',
    ].join('\n'),
    CROSS_BOARD: crossBoard(ctx),
    SCOPE_FIRST: [
      '- Its prompt does not say to scope first, or its item file carries a dated note that a run',
      '  scoped it and its gate was answered (section 5).',
    ].join('\n'),
    SHARED_WINDOW: [
      '',
      '   Where several runs are open at once, say that they read one window and the caps are joint, and',
      '   offer a larger weekly share.',
    ].join('\n'),
    DEEP_ROWS_OPTIONS: [
      ':',
      '   all of them, including rows written during the run; the rows named; or none, the default.',
    ].join('\n'),
    AUTONOMY_CALL: autonomyCall(),
    STATE_EXTRAS: [
      '  A row a run scoped (section 5) adds "scoped: <path>" to its line.',
      '- **Waits elsewhere**: one line for each row whose "Waits on" names another board: the row,',
      "  the board's path, the item, and whether the wait was met on the last wake.",
    ].join('\n'),
    SCOPE_RUN: scopeRun(),
    QUESTION_RULE: decider(),
    CROSS_BOARD_HOLD: [
      "- Where the Autonomy call's question 11 took the default, a run with nothing in flight and at",
      '  least one open wait on another board, on a row that would otherwise be runnable, holds on the',
      '  holding wake instead of ending, until the end time.',
    ].join('\n'),
    DECISIONS_SECTION: [
      '**Decisions taken for the owner**, each with its reversal and its decider, followed by the',
      '      decisions still waiting, under **Decisions waiting for the owner**, copy variants among',
      '      them.',
    ].join('\n'),
  };
}

function crossBoard(ctx: RenderContext): string {
  const board = boardFile(ctx);
  const items = namesOf(ctx).items;
  return [
    '- An item its "Waits on" names on another board, as `<absolute path to the other board> item',
    "  <n>`, is `DONE` there, or absent from both that board's table and the folder beside it named",
    `  after the board file, lowercased (\`${board}\` gives \`${items}/\`; no file there starts with`,
    '  `<n>-`). Read that board by path on every wake. Where the board file cannot be read, the wait',
    "  is unmet, and the row goes under **Held** with the path. Where the Autonomy call's question 11",
    '  took the other answer, such a wait is unmet.',
  ].join('\n');
}

function autonomyCall(): string {
  return [
    '',
    '**Autonomy call, always, after the second call where it is asked. Four questions.** Each default',
    'is first and marked recommended.',
    '',
    "8. **Questions during the run.** Decide a builder's question here, by how loud a wrong answer",
    "   would be, with the item file's own words binding and every decision logged with its reversal;",
    "   or hold every row that asks, as the wake procedure's step 4 says without this answer.",
    '9. **Scope-first rows.** Scope them in the run and answer the gate by each recommendation,',
    "   holding only a question the item file or the document marks as the owner's call; or leave",
    '   them out.',
    '10. **Audits.** By tier: Deep and Default rows audited, Mechanical and Light rows landed on their',
    '    gates unless a trigger fires; or every row.',
    '11. **Other boards.** Read every "Waits on" that names another board by path on each wake, and',
    '    hold instead of ending while such a wait is open; or treat such a wait as unmet.',
  ].join('\n');
}

function scopeRun(): string {
  return [
    '',
    "Where the Autonomy call's question 9 took the default, a row whose prompt says to scope first is",
    'runnable for scoping when every other condition in section 2 holds, and its launch is a scoping',
    "run. Spawn a Default subagent in its own worktree with `/scope`'s text (its absolute path,",
    "read-only) and the row's prompt; it writes `docs/incomplete/<slug>/SCOPE.md` with every option",
    "carrying a recommendation, writes **owner's call** before a question only the owner can answer,",
    "as `/passoff` says, commits it naming the file, and asks no gate. Send the document's open",
    "questions and its path to a Deep decider under the wake procedure's step 4; it answers each by",
    'its recommendation unless the document or the code gives a reason not to, and holds on a',
    "question the item file or the document marks as the owner's. The scoper writes the answers",
    'under a dated **Answers** section, each as "decided by <model> in `<run folder>`, <date>,',
    'reversal: ...", commits, and you land the branch by `/delegate`\'s step 6 with no audit: the Deep',
    "gate is its review. Add a dated note to the row's item file naming the document and the gate's",
    'outcome; the row then counts as scoped, and a later wake may launch its build with the document',
    "as its design input. A held gate holds the row with the document landed, so the owner's",
    'morning starts at the gate.',
  ].join('\n');
}

function decider(): string {
  return [
    '4. **A question a builder reports for the owner** is answered here, never by asking. Where the',
    "   Autonomy call's question 8 took the default, decide it. The item file's words come first: a",
    '   question it marks as the owner\'s holds the row, and so does an answer that would widen "Files',
    '   it owns" into a file another open row lists. The marks are the phrase "owner\'s call", a name',
    '   followed by "\'s call", "do not pick before", and an "Ask before building" entry the opening',
    '   round did not reach. Then decide by what a wrong answer does, going up a class when unsure:',
    '   - *Caught at once* (a gate or the eye shows it: a copy variant, a casing, a default value, a',
    '     file to add that no other open row lists): this session decides. Where it adds a file to the',
    '     row, it also writes that file into the row\'s "Files it owns".',
    '   - *Looks right until tested* (a choice between designs, a flow, a shared primitive): a',
    '     Default subagent decides.',
    '   - *Compiles and passes every gate, wrong in production* (money, sync or merge rules, a',
    '     notification, data removed, a migration, a public contract, a file two rows touch): a Deep',
    '     subagent decides. Where the tier ceiling forbids a Deep decider, the row is held.',
    '',
    '   A decider runs in its own worktree, reads the item file, the question and the code it names,',
    '   and returns the decision, a one-line reversal, and whether the row is now load-bearing, which',
    "   is an audit trigger. Any decider that finds the question is the owner's returns that instead,",
    '   and the row is held. Send the answer to the builder with `SendMessage`, and log it under',
    "   **Judgment calls** with the reversal and the decider's model. The fourth question on one row",
    "   holds it. Under question 8's other answer, this session decides nothing: where it only",
    ...heldQuestion(),
  ].join('\n');
}

function delegateBoardVars(
  ctx: RenderContext,
  names: RecordNames,
  commits: boolean,
  landing: Landing,
): Record<string, string> {
  const { ledger, items } = names;
  const board = boardFile(ctx);
  return {
    GATE_CLEARED: [
      `On the board (\`${board}\`): an \`OPEN\` row with a model and a written prompt, every item`,
      '  its "Waits on" names `COMMITTED` or gone from the table at a fold (a `DONE` item is built',
      '  but not yet committed, so wait for its commit), and no "scope first". Otherwise',
      '  stop and run `/scope`.',
    ].join('\n'),
    TIER_HOLD: ', or, under `/autopilot`, hold the row',
    QUESTIONS_HELD: [
      ' Under',
      '  `/autopilot` its opening round asked them, and a row whose questions it did not reach is',
      '  held.',
    ].join('\n'),
    DEEP_LIFT: ", or lifted it in\n  `/autopilot`'s opening round",
    OWNER_TIMES: [
      ' Under',
      "  `/autopilot`, each time goes under **Owner** in the run's state file when it arrives,",
      "  and the row's record has no **Owner** line: the run's rundown counts them.",
    ].join('\n'),
    CONTEXT_RULE:
      " Under\n`/autopilot`, that skill's own rule on this session's context governs.",
    OWNS: 'its "Files it owns"',
    OWNS_PLURAL: '"Files it owns"',
    RECORD_FILES: 'the ledger and the board are',
    RECORD_FILES_OBJECT: `the ledger (\`${ledger}\`) or the board (\`${board}\`)`,
    CLAIM: [
      'Claim it with `personal-config passoff claim <n>` before spawning anything, so a parallel',
      "session sees the claim. Then find whether the item's file is tracked: it is when",
      `\`git ls-files --error-unmatch ${items}/<n>-<slug>.md\` succeeds here. Only a tracked file is`,
      "in a builder's worktree. Say which it is in the builder's brief.",
      ...claimLines(items, landing),
    ].join('\n'),
    ITEM_FILE_RULE: [
      '',
      "- Where the brief says the item's file is tracked, append its `## Close-out, <date>` section",
      '  there: what changed and why, what is now fixed, which questions it answered, and what is',
      '  left owed. Otherwise put that text in your report. It is the one record you write.',
    ].join('\n'),
    RECORD: boardRecord(names, commits, landing),
    HELD: [
      'After that the row is `HELD`: its "Waits on" names the file the open findings are written in,',
      `  and the item's file gets a dated note of what is done and what is left.`,
    ].join('\n'),
  };
}

function claimLines(items: string, landing: Landing): string[] {
  if (landing === 'none') return [];
  if (landing === 'wk') return wkClaimCommit(items);
  return claimCommit(items, landing === 'step' ? 'The land step' : 'Step 6');
}

function claimCommit(items: string, lander: string): string[] {
  return [
    'Where it is tracked, commit the claim before step 2, naming the file:',
    `\`git commit ${items}/<n>-<slug>.md -m "claim item <n>"\`. ${lander} fast-forwards the`,
    'primary checkout, and git refuses a fast-forward that would overwrite an uncommitted edit to',
    'that file.',
  ];
}

/**
 * Row 132: the claim is committed before `wk new`, so the workspace holds it and wk's fast-forward
 * meets no uncommitted edit to the file. A commit on the base while the landing ref is ahead of it
 * leaves each with a commit the other lacks, and wk's worker stops there (wk's README, "Land work
 * through the queue").
 */
function wkClaimCommit(items: string): string[] {
  return [
    'Where it is tracked, commit the claim before step 2, naming the file:',
    `\`git commit ${items}/<n>-<slug>.md -m "claim item <n>"\`, so the workspace \`wk new\` cuts holds`,
    "it. wk's queue will not fast-forward the primary checkout over an uncommitted edit to a file the",
    'landing changes. Commit it only while `wk status` shows the landing ref (the branch wk lands',
    'onto) as `missing`, `at <base>; nothing to land` or `behind <base>`. A missing ref is made at the',
    "base by the worker's first pass, so a commit before it is safe. Otherwise wait for the landing in",
    "flight: a commit on the base while the landing ref is ahead of it stops wk's landing worker.",
    'A ref shown as `diverged from <base>` never clears by waiting: hold the row with that line as its',
    'reason and leave the claim uncommitted, because the owner decides.',
  ];
}

function boardRecord(names: RecordNames, commits: boolean, landing: Landing): string {
  if (landing === 'step') return landedRecord(names);
  if (landing === 'direct') return directRecord(names);
  if (landing === 'wk') return wkRecord(names);
  return delegateRecord(names, commits);
}

function delegateRecord(names: RecordNames, commits: boolean): string {
  const { ledger, ledgerStem, items } = names;
  const state = commits
    ? 'committed on its branch and not merged, or "not committed" where a hook blocked it'
    : '"not yet committed"';
  const row = commits
    ? [
        "  `COMMITTED, <date>, <hash>` with the builder's commit and its branch, or `DONE, <date>`",
        '  where a hook blocked that commit,',
      ]
    : [
        '  `DONE, <date>` (never wait for the hash: the row moves to `COMMITTED` once the owner',
        '  commits),',
      ];
  const legacy = commits
    ? `\`COMMITTED, ${ledgerStem} <n>, <hash>\` or \`DONE, ${ledgerStem} <n>\``
    : `\`DONE, ${ledgerStem} <n>\``;
  return [
    "Write the record: the builder's and the auditor's models, the worktree, the branch, the",
    `  commit state (${state}), the relay passes, the verdict, each finding as \`open\`, and a`,
    "  Deep lift as the person's call. Where the item's file is tracked, add these to the close-out",
    "  section the builder wrote, in the builder's worktree. Where it is untracked, write the whole",
    `  section at the end of \`${items}/<n>-<slug>.md\` here, from the builder's report. Then add`,
    `  \`- <date> · closed item <n>\` at the end of the log in \`${ledger}\`, mark the row`,
    ...row,
    "  and post the `/close-out` hand-back blocks: in chat, or into the run's state file under",
    `  \`/autopilot\`. ${legacyBoard(names)}, the record is one step in \`${ledger}\` at the next`,
    `  free number, read from the file now, with the same lines, and the row becomes ${legacy}.`,
  ].join('\n');
}

function landedRecord(names: RecordNames): string {
  const { ledger, ledgerStem, items } = names;
  return [
    "Write the record: the builder's and the auditor's models, the worktree, the branch, the",
    '  commit state (landed on <base> at <hash>, or held at the land step), the relay passes, the',
    "  verdict, each finding as `open`, and a Deep lift as the person's call. Where the item's file",
    '  is tracked, these lines go into the land message (step 6), and the builder commits them.',
    `  Where it is untracked, write the whole section at the end of \`${items}/<n>-<slug>.md\` here,`,
    "  from the builder's report. The log line, `DONE - <date>` and the hand-back blocks wait for",
    "  step 6's fast-forward: then add `- <date> · closed item <n>` at the end of the log in",
    `  \`${ledger}\`, mark the row \`DONE - <date>\`, and post the \`/close-out\` hand-back blocks: in`,
    `  chat, or into the run's state file under \`/autopilot\`. ${legacyBoard(names)}, the record`,
    `  is one step in \`${ledger}\` at the next free number, read from the file now, with the same`,
    `  lines, and the row becomes \`DONE - ${ledgerStem} <n>\`.`,
  ].join('\n');
}

const LEAD_LANDS =
  'This session, the lead, then lands the branch in step 6, by fast-forward and push.';

function directRecord(names: RecordNames): string {
  const { ledger, ledgerStem, items } = names;
  return [
    "Write the record: the builder's and the auditor's models, the worktree, the branch, the",
    '  commit state (committed on its branch, which step 6 lands, or "not committed" where a hook',
    '  blocked it), the relay passes, the verdict, each finding as `open`, and a Deep lift as the',
    "  person's call. Where the item's file is tracked, send these lines to the builder with",
    '  `SendMessage`, to append to its close-out section and commit, naming the file. Where it is',
    `  untracked, write the whole section at the end of \`${items}/<n>-<slug>.md\` here, from the`,
    `  builder's report. Then add \`- <date> · closed item <n>\` at the end of the log in`,
    `  \`${ledger}\`, mark the row \`DONE - <date>\`, and post the \`/close-out\` hand-back blocks: in`,
    `  chat, or into the run's state file under \`/autopilot\`. ${legacyBoard(names)}, the record`,
    `  is one step in \`${ledger}\` at the next free number, read from the file now, with the same`,
    `  lines, and the row becomes \`DONE - ${ledgerStem} <n>\`.`,
    `  ${LEAD_LANDS}`,
  ].join('\n');
}

function wkRecord(names: RecordNames): string {
  const { ledger, ledgerStem, items } = names;
  return [
    "Write the record: the builder's and the auditor's models, the workspace, the branch, the",
    '  commit state (submitted to wk\'s queue in step 6, or "submitted uncommitted" where a hook',
    "  blocked the builder's commit, since wk lands the working tree), the relay passes, the verdict,",
    "  each finding as `open`, and a Deep lift as the person's call. Where the item's file is tracked,",
    '  send these lines to the builder with',
    '  `SendMessage`, to append to its close-out section and commit, naming the file, so they land',
    `  with the workspace. Where it is untracked, write the whole section at the end of`,
    `  \`${items}/<n>-<slug>.md\` here, from the builder's report. The log line, the row and the`,
    '  hand-back blocks wait for step 6: once the base holds the landing commit, add',
    `  \`- <date> · closed item <n>\` at the end of the log in \`${ledger}\`, mark the row`,
    '  `COMMITTED, <date>, <hash>` with the landing commit, and post the `/close-out` hand-back',
    `  blocks: in chat, or into the run's state file under \`/autopilot\`. ${legacyBoard(names)}, the`,
    `  record is one step in \`${ledger}\` at the next free number, read from the file now, with the`,
    `  same lines, and the row becomes \`COMMITTED, ${ledgerStem} <n>, <hash>\`.`,
  ].join('\n');
}

function delegateFolderVars(): Record<string, string> {
  return {
    GATE_CLEARED: [
      'A `PLANNED` phase in its project folder, with its subagents and its done-when stated.',
      '  Otherwise stop and run `/scope`.',
    ].join('\n'),
    TIER_HOLD: '',
    QUESTIONS_HELD: '',
    DEEP_LIFT: '',
    OWNER_TIMES: '',
    CONTEXT_RULE: '',
    OWNS: 'the files its phase names, where it names them,',
    OWNS_PLURAL: 'phases name files that',
    RECORD_FILES: 'the project folders are',
    RECORD_FILES_OBJECT: "the project folder's phase header, design or runtime-pass file",
    CLAIM: [
      'Mark the phase header `IN FLIGHT` before spawning anything, so a parallel session sees the',
      'claim.',
    ].join('\n'),
    ITEM_FILE_RULE: '',
    RECORD: [
      "The phase header becomes `BUILT <date>`, with the builder's and the auditor's models, the",
      '  worktree, the branch, the commit state, the relay passes, the verdict, each finding as',
      "  `open`, and a Deep lift as the person's call. The design gets `As built:` notes where the",
      "  build departed from a decision, and the runtime-pass file gets this phase's entries. Then",
      '  post the `/close-out` hand-back blocks in chat.',
    ].join('\n'),
    HELD: [
      'After that the phase is `HELD`, with a dated note in its header of what is done, what is left',
      '  and where the open findings are written.',
    ].join('\n'),
  };
}

function cleanUpVars(
  shape: SkillShape,
  names: RecordNames,
  landing: Landing,
): Record<string, string> {
  const pushes = landing !== 'none';
  return {
    WHAT_MOVES: shape.folders
      ? 'closed project folders'
      : 'closed item files and their rows, old log lines, finished design folders',
    FINISHED: shape.folders ? finishedFolders() : finishedItems(shape, names),
    MOVE_STEPS: [
      shape.folders ? '' : foldMove(shape, names, landing),
      folderMove(shape, pushes),
    ]
      .filter((step) => step !== '')
      .join('\n'),
    GREP_WHERE: shape.folders
      ? 'across every document in the tree'
      : 'across the ledger, the board, the open item files and every document in the tree',
    LIVE_TEXT: shape.folders
      ? 'an open project folder'
      : 'an open board row, an open item file, a ledger standing section',
    HISTORICAL_TEXT: shape.folders
      ? "a closed phase's `As built:` paragraph"
      : 'a close-out section, a log line, a `DONE` or `COMMITTED` row, a ledger step',
    COMMIT_CLAUSE: shape.git ? commitClause(pushes) : '',
  };
}

function commitClause(pushes: boolean): string {
  if (pushes)
    return [
      ' Then commit',
      'everything the sweep changed, naming the exact files, and push. **The archive may be its own',
      'repository**: its commit is rooted there and names its own files, exactly as the command',
      'printed it.',
    ].join('\n');
  return [
    ' Then the',
    'commit blocks for everything the sweep changed. **The archive may be its own repository**:',
    'its commit is rooted there and names its own files, exactly as the command printed it.',
  ].join('\n');
}

function finishedItems(shape: SkillShape, names: RecordNames): string {
  const move = shape.git
    ? [
        '  A `DONE` row whose code commit you can find is really `COMMITTED`: move it, with the',
        '  hash, and then treat it as finished. That move is a fact read from git, not the marking',
        '  the rule below forbids. A row written as `DONE` before standard 2.2.0 may already be',
        '  committed.',
        ...commitLookup('  '),
        '  When the lookup is not clear, report the row and leave it at `DONE`.',
      ]
    : [];
  return [
    ...finishedRow(shape),
    ...move,
    '  `SUPERSEDED` and `SETTLED AS NO` are finished too, but their files stay: each carries a fact',
    '  written nowhere else.',
    '- **A log line** is finished once it is older than 90 days.',
    '- **A design folder** is finished when every board row that names it is. One open row citing',
    '  it keeps it in the tree; a row the fold has taken off the table is finished.',
    `- **${legacyBoard(names)}**, a row is finished when it says \`${shape.git ? 'COMMITTED, <step>, <hash>' : 'DONE, <step>'}\` and`,
    `  that step is in the ledger${shape.git ? '; a `DONE` row keeps its prompt' : ''}. A ledger step gives up its body`,
    '  once it is older than the newest twenty. Its number, title and date stay, because every',
    '  citation of it depends on that line.',
  ].join('\n');
}

function finishedRow(shape: SkillShape): string[] {
  if (!shape.git)
    return [
      '- **A board row** is finished when it says `DONE, <date>` and its item file holds a close-out',
      '  section. With no git, no commit will follow, so `DONE` is final and its file folds.',
    ];
  return [
    '- **A board row** is finished when it says `COMMITTED, <date>, <hash>`, its item file holds a',
    '  close-out section, and `git cat-file -e <hash>` finds the commit. A row at `DONE` is built but',
    '  not committed: it is not finished, and its file stays, because the file is the only way to',
    '  rebuild work that is lost before the owner commits it. In a folder with no `.git`, `DONE` is',
    '  final and finished.',
  ];
}

function finishedFolders(): string {
  return [
    'A project folder is finished when every phase in it is checked off and its status says so.',
    'A folder with a phase left, or one marked `HELD`, stays in the tree.',
  ].join('\n');
}

function foldMove(shape: SkillShape, names: RecordNames, landing: Landing): string {
  return [...foldMoveBody(shape, names), ...foldMoveTiming(shape, landing)].join('\n');
}

function foldMoveTiming(shape: SkillShape, landing: Landing): string[] {
  if (!shape.git) return [];
  if (landing === 'step')
    return [
      "   Run it only once every `COMMITTED` item's tracked close-out is on the base, which the land",
      '   step did.',
    ];
  if (landing === 'direct')
    return ["   Run it only once every `COMMITTED` item's tracked close-out is on the base."];
  if (landing === 'wk')
    return [
      "   Run it only once every `COMMITTED` item's tracked close-out is on the base: `wk status`",
      "   prints each landed changeset's commit. Finished workspaces are wk's to remove, by `wk gc`",
      '   and `wk gc --apply`, so this sweep removes no worktree. Each commit this sweep makes on the',
      '   base waits until `wk status` shows the landing ref as `missing`, `at <base>; nothing to land`',
      "   or `behind <base>`: a commit on the base while the landing ref is ahead of it stops wk's",
      '   worker. A ref shown as `diverged from <base>` never clears by waiting: stop the sweep, make',
      '   none of its commits, and report that line to the owner, who decides.',
    ];
  return [
    "   Run it only once every `COMMITTED` item's close-out is committed: a fold takes the file out",
    '   of the tree.',
  ];
}

function foldMoveBody(shape: SkillShape, names: RecordNames): string[] {
  const word = shape.git ? 'COMMITTED' : 'DONE';
  const waits = shape.git
    ? [
        '   keeps what its row said, and only then removed with its row. A `DONE` item stays: its',
        '   commit does not exist yet, except in a folder with no `.git`, where `DONE` is final.',
      ]
    : [
        '   keeps what its row said, and only then removed with its row. With no git, no commit will',
        '   follow, so `DONE` is final.',
      ];
  return [
    '1. **The board and the ledger**: `personal-config fold --dry-run`, then `personal-config fold`.',
    `   Each \`${word}\` item's file is written to the archive, read back, given an index line that`,
    ...waits,
    '   An archive copy with other bytes stops that item. Log lines older than 90 days go to the',
    '   archive log. `personal-config undo` puts back what it removed.',
    `   ${legacyBoard(names)}, every row and every step number stays; the prompts of \`${word}\``,
    '   items and old bodies go.',
  ];
}

function folderMove(shape: SkillShape, pushes: boolean): string {
  const n = shape.folders ? '1' : '2';
  if (!shape.git)
    return [
      `${n}. **Each finished folder**: \`personal-config archive\` needs git and refuses without it, so`,
      '   do its steps yourself: grep for what cites the folder, copy it to the archive, **verify',
      '   every file arrived before deleting the original**, and give it one line in the',
      "   archive's `INDEX.md`.",
    ].join('\n');
  return [
    `${n}. **Each finished folder**: \`personal-config archive <slug>\`. It lists what cites the`,
    '   folder and whether the repo has recorded its final state. A path read at runtime blocks',
    ...archiveCommit(pushes),
  ].join('\n');
}

function archiveCommit(pushes: boolean): string[] {
  if (pushes)
    return [
      "   the move: repoint it first. Uncommitted changes block it too: commit the folder's final",
      '   state yourself, naming its files, then `personal-config archive <slug> --move --dry-run`,',
      '   then again without `--dry-run`.',
    ];
  return [
    '   the move: repoint it first. Uncommitted changes block it too, and **the commit is the',
    "   owner's**: post the blocks it prints and stop there for that folder. Once it is committed,",
    '   `personal-config archive <slug> --move --dry-run`, then again without `--dry-run`.',
  ];
}

function closeOutVars(
  shape: SkillShape,
  names: RecordNames,
  cleanUp: boolean,
  landing: Landing,
): Record<string, string> {
  const blocks = handBackBlocks(shape);
  return {
    CLOSE_OUT_TRIGGER: trigger(shape),
    WORK_UNIT: workUnit(shape),
    RECORD_WHERE: recordWhere(shape),
    RECORD_STEPS: [
      recordStep(shape, names),
      landing === 'wk' ? wkCommitStep() : '',
      foldStep(shape, landing !== 'none'),
      landedEarly(shape),
    ]
      .filter((step) => step !== '')
      .join('\n'),
    BLOCK_COUNT: blocks.length === 3 ? 'three' : 'two',
    HAND_BACK_BLOCKS: blocks.join('\n'),
    PROOF_SENTENCE: proofSentence(shape),
    WORKTREE_STEP: shape.git ? `\n\n${closeOutWorktreeStep(landing)}` : '',
    CLEAN_UP_STEP: cleanUp ? `\n\n${cleanUpStep(shape, names)}` : '',
  };
}

function cleanUpStep(shape: SkillShape, names: RecordNames): string {
  const n = shape.git ? 5 : 4;
  const what = shape.folders ? cleanUpFolders() : cleanUpBoard(names);
  return [
    `## ${n}. Run \`/clean-up\`, last`,
    '',
    'Load `/clean-up` with the Skill tool and run it for what earlier work left finished.',
    ...what,
    'It waits for a yes in chat before it moves anything. Put its report and its blocks above the',
    'blocks of step 2, so the model line stays last in the message.',
  ].join('\n');
}

function cleanUpFolders(): string[] {
  return ['Each project folder whose phases are all checked off moves to the archive.'];
}

function cleanUpBoard(names: RecordNames): string[] {
  return [
    `On a board with a \`${names.items}/\` folder, its fold moves each \`DONE\` item's file and its`,
    'row to the archive, and a `DONE` row with no file gets an archive file that holds the row.',
    `${legacyBoard(names)}, the fold moves \`DONE\` prompts and old`,
    'step bodies, and every row stays. Finished design folders move to the archive on both.',
  ];
}

function wkCommitStep(): string {
  return [
    "- **Under wk's queue, the commit is the landing commit.** wk writes it when the item's changeset",
    '  lands, and `wk status` prints it on the `commit:` line under that changeset once it says',
    '  `landed`. The row records that hash once the base holds it:',
    '  `git merge-base --is-ancestor <hash> <base>` exits 0.',
  ].join('\n');
}

function trigger(shape: SkillShape): string {
  if (shape.folders) return 'a board item or a phase is finished';
  return shape.board ? 'a board item is finished' : 'a piece of work is finished';
}

function workUnit(shape: SkillShape): string {
  if (shape.folders) return 'Every phase and every board item';
  return shape.board ? 'Every board item' : 'Every piece of work';
}

function recordWhere(shape: SkillShape): string {
  if (!shape.git) return '';
  return shape.code ? ', in the same commit as the code' : ', in the same commit as the work';
}

function recordStep(shape: SkillShape, names: RecordNames): string {
  if (shape.folders) return phaseHeader();
  if (shape.items) return itemRecord(shape, names);
  const tail = shape.short
    ? [
        '  answered. **Do not edit a step you did not write**; append a correction as a new step.',
      ]
    : [
        '  answered. Add any new file to the code map. **Do not edit a step you did not write**;',
        '  append a correction as a new step.',
      ];
  return [
    '- **One new step at the next free number**: **read the file to find it**, do not trust a',
    '  number written elsewhere. Name what changed, why, what is now fixed, and which questions it',
    ...tail,
  ].join('\n');
}

function itemRecord(shape: SkillShape, names: RecordNames): string {
  const when = shape.git ? 'when, which model and on which branch' : 'when and which model';
  const committed = shape.git
    ? [
        '  Do not wait for the hash: `DONE` means built, gated and recorded, not yet committed. Once',
        '  the commit exists, the row becomes `COMMITTED, <date>, <hash>`, written by whichever',
        "  session finds it in git. When this session's own earlier items are already committed,",
        '  move their rows now.',
        ...commitLookup('  '),
      ]
    : [];
  const map = shape.short ? '' : ' Add any new file to the code map.';
  return [
    `- **A \`## Close-out, <date>\` section at the end of the item's own file**, \`${names.items}/<n>-<slug>.md\`:`,
    `  ${when}; ${closeOutContents(shape)}; and **Left owed:** what it did not do.${map}`,
    "  **Do not edit another item's file.**",
    `- **One line at the end of the log in \`${names.ledger}\`**: \`- <date> · closed item <n>\`. The`,
    '  number, never the path: the file moves to the archive at the next fold.',
    '- **The row becomes `DONE, <date>`**, the day the item closed, now, before the hand-back',
    '  blocks, so the row is right when the owner commits.',
    ...committed,
    `- **${legacyBoard(names)}**, write one new step in \`${names.ledger}\` instead, at the next free`,
    `  number, read from the file, and the row becomes \`DONE, ${names.ledgerStem} <n>\`${shape.git ? ', later' : '.'}`,
    ...(shape.git ? [`  \`COMMITTED, ${names.ledgerStem} <n>, <hash>\`.`] : []),
  ].join('\n');
}

function closeOutContents(shape: SkillShape): string {
  return shape.short
    ? 'what changed, why, what is now settled, how the proof line was applied (what was checked and what was seen)'
    : 'what changed, why, what is now fixed, which questions it answered';
}

function phaseHeader(): string {
  return [
    '- **The phase header** becomes `**BUILT <date>, commit <hash>**`, plus any deviation,',
    '  discovery or re-ordering this phase forced on later phases. The design gets its',
    "  `As built:` paragraphs. The runtime-pass file gets this phase's entries.",
  ].join('\n');
}

function foldStep(shape: SkillShape, lands: boolean): string {
  if (shape.folders) return '';
  if (shape.items) return itemFoldStep(shape, lands);
  return [
    `- **Fold what is now dead**: ${deadOnBoard(shape)}any step body older than the newest twenty.`,
    '  `personal-config fold` does it: the row keeps its pointer and a step keeps its number,',
    '  title and date as one line, because every citation depends on that line still being there.',
    '  It appends to the archive and reads it back before it cuts, which is the only safe order',
    '  for a document git is not holding a copy of.',
  ].join('\n');
}

function deadOnBoard(shape: SkillShape): string {
  if (!shape.board) return '';
  return shape.git
    ? "the prompts of `COMMITTED` items, never this item's own prompt while it is only `DONE`, and "
    : 'the prompts of `DONE` items, this one included, since without git no commit will follow, and ';
}

function itemFoldStep(shape: SkillShape, lands: boolean): string {
  return [...itemFoldBody(shape), ...foldTiming(shape, lands)].join('\n');
}

function foldTiming(shape: SkillShape, lands: boolean): string[] {
  if (!shape.git)
    return [
      "  With no git, no commit will follow, so `DONE` is final: this item's file moves at this",
      '  fold.',
    ];
  if (lands)
    return [
      "  A `DONE` item's file stays until its row says `COMMITTED`. Fold an item only once its",
      "  close-out is on the base, so this item's file waits for the next close-out or for",
      '  `/clean-up`. In a folder with no `.git`, `DONE` is final and folds too.',
    ];
  return [
    "  A `DONE` item's file stays until its row says `COMMITTED`. Fold an item only once the owner",
    "  has committed its close-out, so this item's file waits for the next close-out or for",
    '  `/clean-up`. In a folder with no `.git`, `DONE` is final and folds too.',
  ];
}

function itemFoldBody(shape: SkillShape): string[] {
  const word = shape.git ? 'COMMITTED' : 'DONE';
  return [
    `- **Fold what is dead.** \`personal-config fold\` moves each \`${word}\` item's file to the archive,`,
    '  and its row leaves the table with it; the archive index line keeps what the row said. Log',
    '  lines older than 90 days go to the archive log. It writes the archive and reads it back',
    '  before it removes anything, which is the only safe order for a document git is not holding',
    '  a copy of.',
  ];
}

function landedEarly(shape: SkillShape): string {
  if (shape.board)
    return [
      '- **Landed early, or interrupted?** Same ritual, different header: leave the item unmarked, add',
      `  a dated status note${shape.items ? ' to its file' : ''} (what is done, what is left, what it changes about the plan),`,
      '  and write the pass-off. It then targets *the remainder of this item*, not the next one.',
    ].join('\n');
  return [
    '- **Landed early, or interrupted?** Same ritual, different header: record what is done, what',
    "  is left, and what it changes about the plan. The next session's prompt then targets *the",
    '  remainder of this work*, not the next piece.',
  ].join('\n');
}

function handBackBlocks(shape: SkillShape): string[] {
  const blocks = [
    shape.board
      ? [
          '- **Block A: the pass-off prompt**, in full, as a fenced block. It must stand alone: the next',
          '  agent will not see this conversation.',
        ].join('\n')
      : [
          "- **Block A: the next session's prompt**, in full, as a fenced block. It must stand",
          '  alone: the next agent will not see this conversation.',
        ].join('\n'),
  ];
  if (shape.folders)
    blocks.push(
      [
        '- **Block B: the runtime entries this piece added.** Three lines each: the goal it checks in',
        '  product terms, exactly where and how to reach it, and what the right answer is, including',
        '  the query that finds the fixture, not an id that will rot.',
      ].join('\n'),
    );
  const letter = shape.folders ? 'C' : 'B';
  blocks.push(
    [
      `- **Block ${letter}: the next session's model**, on its own line, last in the message, because it is`,
      '  the first thing the owner acts on.',
    ].join('\n'),
  );
  return blocks;
}

function proofSentence(shape: SkillShape): string {
  if (!shape.short)
    return [
      '"Gates green, not seen running" and "walked the flow on the device" are different claims and',
      'must never be merged. Say which one you have, per item.',
    ].join('\n');
  return [
    'Apply the proof line to what was done and write down what you saw. "It passed" is no record.',
    '"Checked against the source" and "looks right" are different claims and must never be merged.',
    'Say which one you have.',
  ].join('\n');
}

function closeOutWorktreeStep(landing: Landing): string {
  return [
    landing === 'wk'
      ? wkWorktreeStep(4, 'session')
      : worktreeStep(
          4,
          'session',
          [
            'Remove each worktree that is finished: each one its subagents came back with, and each one',
            'it added itself with `git worktree add`. A',
          ],
          landing,
        ),
    '',
    'Do this before you post the blocks in step 2, and put its report above them, so the model',
    'line stays last in the message. Never remove the worktree this session runs in.',
  ].join('\n');
}

/**
 * A subagent's worktree outlives it and nothing else removes it: one scan found 36 under one
 * projects folder, about 55 GB, most of them left by `/delegate` runs (owner, 2026-10-15). The
 * removal is limited to worktrees the run made because a worktree just added for new work is
 * clean and its branch is merged too, so "merged and clean" alone would take a peer's fresh one.
 */
function worktreeStep(
  n: number,
  maker: 'run' | 'session',
  which: string[],
  landing: Landing,
): string {
  return [
    `## ${n}. Remove the worktrees this ${maker} made`,
    '',
    ...which,
    "subagent's worktree outlives it, and nothing else removes it. Run each check from the primary",
    'checkout, with `git -C`; never `cd` into a worktree, because one you stand in cannot be removed.',
    '',
    ...worktreeCommands(),
    '',
    ...worktreeLimits(maker, landing),
  ].join('\n');
}

function worktreeCommands(): string[] {
  return [
    '```bash',
    'git merge-base --is-ancestor <branch> <base>',
    'git -C <worktree> status --porcelain',
    '```',
    '',
    'Remove it only when the first exits 0 (the base holds every commit on the branch) and the',
    'second prints nothing (no change and no untracked file):',
    '',
    '```bash',
    'git worktree remove <worktree>',
    'git branch -d <branch>',
    '```',
  ];
}

function worktreeLimits(maker: 'run' | 'session', landing: Landing): string[] {
  const never = [
    'Never add `--force` and never use `-D`: git refuses to remove a dirty worktree or to delete an',
    `unmerged branch, and that refusal is the check. Never remove a worktree this ${maker} did not`,
    'make, because a worktree just added for new work is clean and its branch is merged too.',
  ];
  if (landing === 'step') return [...never, ...landedLimits()];
  if (landing === 'direct') return [...never, ...directLimits()];
  return [
    ...never,
    'This step merges nothing, so it never merges into a branch the repo marks as protected, or into',
    'any other. Keep every other worktree, and report each one in one line with its reason: a commit',
    "the base does not hold, or uncommitted files. A change that waits for the owner's commit is the",
    'usual reason. That worktree stays until its work is committed and merged, then goes by the same',
    'checks. Ignored files such as `node_modules` and `.env` go with a worktree when it is removed.',
  ];
}

function landedLimits(): string[] {
  return [
    'The merge happened in the land step; this step only removes. Keep every other worktree, and',
    'report each one in one line with its reason: a commit the base does not hold, or uncommitted',
    'files. That worktree stays until its work is committed and merged, then goes by the same',
    'checks. Ignored files such as `node_modules` and `.env` go with a worktree when it is removed.',
  ];
}

function directLimits(): string[] {
  return [
    'First land each branch whose work is signed off: from the primary checkout, with `git -C` and',
    'the branch name written out, run `git merge --ff-only <branch>`, then `git push`. Never',
    "`--force`, and never a rebase. A refused fast-forward or push leaves that branch, and git's",
    'output goes in the report. Then this step only removes. Keep every other worktree, and report',
    'each one in one line with its reason: a commit the base does not hold, or uncommitted files.',
    'That worktree stays until its work is committed and merged, then goes by the same checks.',
    'Ignored files such as `node_modules` and `.env` go with a worktree when it is removed.',
  ];
}

function handoffVars(shape: SkillShape, names: RecordNames): Record<string, string> {
  return {
    LEDGER_AND_BOARD: ledgerAndBoard(shape),
    READ_BEFORE: readBefore(shape, names),
    RECORDING: shape.items ? itemRecording(shape, names) : stepRecording(shape),
    STANDING_SECTIONS: shape.short
      ? 'Orientation, How things are here, Settled, Known facts and quirks'
      : 'Environment, Settled, Code map, Invariants, Known facts',
    CITATION_FORMS: citationForms(shape),
    PROOF_OR_GATES: proofOrGates(shape),
  };
}

function ledgerAndBoard(shape: SkillShape): string {
  if (shape.board)
    return [
      'The ledger is **what is true**. The board is what is next. Keep them apart: a fact in the board',
      'rots the moment its item is done.',
    ].join('\n');
  return [
    'The ledger is **what is true**: the one record of this work, appended to and never rewritten.',
    'There is no board here: what is next is the prompt the last session left in the chat.',
  ].join('\n');
}

function readBefore(shape: SkillShape, names: RecordNames): string {
  const work = shape.code ? 'before any code' : 'before any work';
  if (shape.items)
    return `in full, before the board and ${work}; of the files in \`${names.items}/\`, read only your own item's`;
  return shape.board ? `before the board and ${work}` : work;
}

function stepRecording(shape: SkillShape): string {
  return [
    '## Appending a step',
    '',
    '**Take the next free number by reading the file.** Another session may have taken the one a doc',
    'predicted. **Do not edit a step you did not write**: append a correction as a new step, so the',
    'wrong claim stays findable, marked wrong, with the disproof beside it.',
    '',
    stepNames(shape),
    '',
    '`personal-config handoff step` does that read for you: it reports the next free number, the',
    "ledger's modification time, and what a step has to name. It cannot *reserve* the number, since",
    'only writing would, so re-read the file immediately before you append.',
  ].join('\n');
}

function stepNames(shape: SkillShape): string {
  if (!shape.short)
    return [
      'A step names: what changed, why, what is now fixed, which questions it answered, and what is',
      'left owed. It is addressable forever: "HANDOFF 24" is how everything else refers to that work.',
    ].join('\n');
  return [
    'A step names: what changed, why, what is now settled, how the proof line was applied (what',
    'was checked and what was seen), and what is left owed. It is addressable forever: "step 24"',
    'is how everything else refers to that work.',
  ].join('\n');
}

function itemRecording(shape: SkillShape, names: RecordNames): string {
  const { items, ledgerStem } = names;
  return [
    '## Recording work',
    '',
    `**A closed item's record is the close-out section at the end of its own file**,`,
    `\`${items}/<n>-<slug>.md\`, written by the session that did the work. It names ${closeOutContents(shape)},`,
    "and what is left owed. The file is its writer's own: never edit another item's close-out.",
    '',
    '**Then one line at the end of `## Log`**: `- <date> · closed item <n>`. Cite the item by its',
    'number, never its path: the file moves to the archive at the next fold, and the number still',
    'finds it. Work that is not an item, such as an `/autopilot` run or a fix the owner asked for in',
    'chat, gets one line that ends in the path of what it wrote.',
    '',
    '`personal-config handoff step` prints both scaffolds and writes nothing. Where this ledger once',
    `had numbered steps, they are in the archive's \`${ledgerStem}-log.md\`, and a`,
    `\`DONE, ${ledgerStem} <n>\` or \`COMMITTED, ${ledgerStem} <n>, <hash>\` row still points at one of them.`,
    '',
    `**${legacyBoard(names)}**, the record is one step in this ledger at the next free number,`,
    'read from the file, and a step you did not write is never edited.',
  ].join('\n');
}

function passoffVars(
  shape: SkillShape,
  names: RecordNames,
  ownersCall: boolean,
): Record<string, string> {
  return {
    PROMPT_HOME: shape.items ? promptHome(names) : '',
    TRUTH: shape.items ? "The item's close-out section" : 'The ledger step',
    OWNERS_CALL: ownersCall ? ownersCallSentence() : '',
  };
}

function ownersCall(ctx: RenderContext): boolean {
  return rendersAutopilot(ctx) && agentPushes(ctx);
}

function ownersCallSentence(): string {
  return [
    '',
    "   Where a question must wait for the owner even in an unattended run, write **owner's call**",
    "   before it: `/autopilot`'s decider holds a row on those words and never answers it.",
  ].join('\n');
}

function endCommit(): string {
  return [
    "   Then commit the run from the primary checkout, with `git -C`: `git add <the run folder's",
    // `/clean-up` commits its own moves under this policy, and a commit naming paths with nothing
    // to commit fails, so only what is still uncommitted is named.
    '   STATE.md and RUNDOWN.md, and each tracked file the fold moved, removed or changed that is',
    '   still uncommitted>`, then',
    '   `git commit <the same files> -m "autopilot run <date>"`, then `git push`. Untracked records',
    '   stay as they are. Where the archive is its own repository, commit there too, naming its',
    '   files, and push where it has a remote.',
  ].join('\n');
}

function promptHome(names: RecordNames): string {
  const { items } = names;
  return [
    '',
    '',
    `**Where it goes.** One file per item, \`${items}/<n>-<slug>.md\`, and its row in the table, in`,
    'the same edit. The file opens with `# <n>. <Title>`, then the dated line saying why it exists,',
    'then the nine parts. `personal-config passoff next` reports the next free number, read from the',
    'table, the folder and the archive: a number is never reused, even after its row has left the',
    'table. The slug is the title in lower case, each run of other characters one hyphen, cut at a',
    'hyphen to at most 48 characters. It is named once and never renamed.',
    `${legacyBoard(names)}, the prompt is a \`### <n>.\` section below the table.`,
  ].join('\n');
}

function citationForms(shape: SkillShape): string {
  if (shape.code)
    return shape.git
      ? '`file:line`, a commit, a migration name, or the command\n  that produced it'
      : '`file:line`, a migration name, or the command that\n  produced it';
  return shape.git
    ? "the file and where in it, a commit, a document's date, or the\n  person who said so"
    : "the file and where in it, a document's date, or the person\n  who said so";
}

function proofOrGates(shape: SkillShape): string {
  if (!shape.short)
    return [
      '**Run every gate command once before writing it into Environment.** A command in a doc that has',
      'never been run in this repo is a trap for every session after you.',
    ].join('\n');
  return [
    '**Write down what proves the work sound, checked rather than assumed.** The proof line under',
    '"How things are here" is what every closing session checks against, and one that has never',
    'been applied here is a trap for every session after you.',
  ].join('\n');
}
