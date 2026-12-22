export type Phase = 'you' | 'discover' | 'practices' | 'render';

export type AnswerValue = string | boolean | string[];

export type QuestionOption = {
  value: string;
  label: string;
  example: string;
  recommended?: boolean;
};

export type QuestionKind = 'select' | 'multiselect' | 'text' | 'confirm';

export type WhenSpec =
  | { never: true }
  | { key: string; is: AnswerValue }
  | { key: string; isNot: AnswerValue }
  | { all: WhenSpec[] };

export type Question = {
  id: string;
  phase: Phase;
  kind: QuestionKind;
  ask: string;
  options?: QuestionOption[];
  placeholder?: string;
  readMore: string;
  configKey: string;
  when?: WhenSpec;
};

export type Answers = Record<string, AnswerValue>;

export type CatalogChoice = {
  id: string;
  body: string;
};

export type Catalog = {
  catalogVersion: string;
  questions: Question[];
  choices: CatalogChoice[];
};

export type ModelTiers = {
  deep: string;
  default: string;
  fast: string;
  light: string;
};

export type TargetKind = 'git' | 'folder';

export type RepoScan = {
  path: string;
  name: string;
  kind: TargetKind;
  languages: string[];
  packageManager: string | null;
  hasCi: boolean;
  migrations: string[];
  existingDocs: string[];
  ledgerDoc: string | null;
  boardDoc: string | null;
  /**
   * The items folder this repo already keeps, one file per board item (per-item-board
   * `DESIGN.md` D1, D7), or null where there is none. A folder on disk is what makes a repo
   * 2.0.0 (D12), so `setup` reads it to keep a 1.x repo 1.x and a migrated one migrated.
   */
  itemsDoc: string | null;
  ledgerFrozenAt: number | null;
  /**
   * `gateCommand` and `archiveHome` from the repo's config, for the same reason: a re-run has no
   * answer for the first and may have an empty one for the second, and writing `""` over either
   * loses a value a person set by hand.
   */
  gateCommand: string | null;
  archiveHome: string | null;
  conventionsDocs: Record<string, string>;
  worktrees: number;
  remoteOwner: string | null;
  impliedProfile: WorkProfile | null;
};

export type WorkProfile = 'ledger' | 'folders';

export type TrackMode = 'tracked' | 'untracked' | 'n/a';

export type RepoPlan = {
  scan: RepoScan;
  workProfile: WorkProfile;
  trackMode: TrackMode;
  archiveHome: string;
  owned: boolean;
  proofLine: string;
  offLimits: string;
  tierCeiling: 'deep' | 'default' | 'mechanical';
};

export type Config = {
  profile: string;
  identity: { githubLogin: string | null };
  models: ModelTiers;
  answers: Answers;
  projectsDir: string;
  archiveHome: string;
};

export type ConfigLayer = {
  profile?: string;
  identity?: Partial<Config['identity']>;
  models?: Partial<ModelTiers>;
  answers?: Answers;
  projectsDir?: string;
  archiveHome?: string;
  globalAnswers?: Answers;
};

export type Cli = {
  command: string;
  profile: string;
  yes: boolean;
  dryRun: boolean;
  force: boolean;
  fix: boolean;
  move: boolean;
  write: boolean;
  keep: number;
  logDays: number;
  projectsDir: string | null;
  from: string | null;
  sentinel: string | null;
  json: boolean;
  paths: string[];
};

export type PlannedFile = {
  path: string;
  contents: string;
  label: string;
  strategy: 'overwrite' | 'merge-json' | 'append-lines' | 'mark-adapted';
  /**
   * Permission bits this file needs, absent where the filesystem default will do. Set for the
   * hook scripts, which `settings.json` registers by bare path: a `command` entry invoking a
   * 0644 file exits 126 rather than running (verified 2026-09-18), so the bit is the difference
   * between an installed hook and one that has never fired.
   */
  mode?: number;
  prune?: Prune[];
  replace?: 'never' | 'if-unedited';
  inPlace?: true;
  unadaptedMark?: string;
};

export type Prune = { at: string[]; item: unknown };

export type GlobalFile = { path: string; label: string };

export type Finding = {
  rule: string;
  standardId: string | null;
  file: string;
  line: number;
  message: string;
  fixable: boolean;
  advisory?: boolean;
};

export type ConventionRule = {
  id: string;
  title: string;
  body: string;
  enforcement: 'lint' | 'gate' | 'CI' | 'review';
  provenance: 'STANDARD' | 'COMMON' | 'OURS';
  correct: string;
  incorrect: string;
};

export type PracticeArea = {
  question: Question;
  target: 'conventions' | 'policy';
  languages: string[];
  rule: (value: string, language: string) => ConventionRule | null;
  policy?: (value: string) => string | null;
};
