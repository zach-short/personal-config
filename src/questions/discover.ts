import type { Question, QuestionOption, WhenSpec } from '../lib/types.ts';
import { POPULAR_MODEL_IDS } from './model-ids.ts';

function modelOptions(recommended: string): QuestionOption[] {
  return [
    ...POPULAR_MODEL_IDS.filter((o) => o.value === recommended).map((o) => ({
      ...o,
      recommended: true,
    })),
    ...POPULAR_MODEL_IDS.filter((o) => o.value !== recommended),
    { value: 'other', label: 'Other — type it', example: 'A model ID not listed above' },
  ];
}

const CAPPED = {
  all: [
    { key: 'workKind', is: 'code' },
    { key: 'tierCeiling', isNot: 'deep' },
  ],
} satisfies { all: WhenSpec[] };

export const DISCOVER_QUESTIONS: Question[] = [
  {
    id: 'projects-dir',
    phase: 'discover',
    kind: 'text',
    ask: 'Which directory holds the projects you want to set up?',
    configKey: 'projectsDir',
    readMore: 'projects-dir',
    placeholder: '.',
  },
  {
    id: 'work-profile',
    phase: 'discover',
    kind: 'select',
    ask: 'How does work arrive in this project?',
    configKey: 'workProfile',
    readMore: 'work-profile',
    options: [
      {
        value: 'ledger',
        label: 'A stream of mostly independent items',
        example: 'Fix a flaky test, add an endpoint, bump a dep — a ledger and a board',
        recommended: true,
      },
      {
        value: 'folders',
        label: 'A few big efforts that each span many sessions',
        example: 'One "checkout rewrite" folder: scope → design → plan → runtime pass',
        recommended: false,
      },
    ],
    when: {
      all: [
        { key: 'workKind', is: 'code' },
        { key: 'configWeight', is: 'full' },
      ],
    },
  },
  {
    id: 'track-mode',
    phase: 'discover',
    kind: 'select',
    ask: 'Should these files be committed to this repo, or kept private to you?',
    configKey: 'trackMode',
    readMore: 'track-mode',
    options: [
      {
        value: 'tracked',
        label: 'Committed — it is my repo',
        example: '`HANDOFF.md` is in `git ls-files`; a teammate or a future you reads it',
        recommended: true,
      },
      {
        value: 'untracked',
        label: 'Private — git-ignored',
        example: 'A course fork or a client repo: files land in `.git/info/exclude`',
        recommended: false,
      },
    ],
    // Owned *and* git: the ownership guard was always the first half, and the git question
    // (setup-tracks `DESIGN.md` D4) is the second — there is no `.git/info/exclude` to write to
    // when the work is a plain folder, so the question has no referent. `owned` is derived from
    // the remote by `planRepo` and is `undefined` in a browser, which is why its half stays
    // `isNot: false` rather than `is: true`.
    when: {
      all: [
        { key: 'owned', isNot: false },
        { key: 'usesGit', is: 'yes' },
      ],
    },
  },
  {
    /**
     * The proof line (D7). It renders where "the gates are green" renders for a code repo, and
     * it is asked on every track rather than only the ones with no gates: the standard's own
     * rule is that a done-when which is only "gates pass" is not a done-when, which is as true
     * of a repo with CI as of a folder without. Conditioning it would need "non-code **or**
     * light", and `WhenSpec` has `all:` and deliberately no `any:`.
     */
    id: 'proof-line',
    phase: 'discover',
    kind: 'text',
    ask: 'What proves work here is sound?',
    configKey: 'proofLine',
    readMore: 'proof-line',
    placeholder:
      'e.g. the reconciliation balances to the bank statement, or someone who didn’t write it read it',
  },
  {
    id: 'off-limits',
    phase: 'discover',
    kind: 'text',
    ask: 'Is there anything here the agent must not read or copy?',
    configKey: 'offLimits',
    readMore: 'off-limits',
    placeholder: 'e.g. a folder of other people’s records — or leave this empty',
    when: { key: 'workKind', is: 'non-code' },
  },
  {
    id: 'archive-home',
    phase: 'discover',
    kind: 'text',
    ask: 'Where should closed work go when it leaves the repo?',
    configKey: 'archiveHome',
    readMore: 'archive-home',
    placeholder: '~/archive/<repo>/, or docs/archive/ to keep closed work in-tree',
    when: {
      all: [
        { key: 'workKind', is: 'code' },
        { key: 'configWeight', is: 'full' },
      ],
    },
  },
  {
    id: 'mode',
    phase: 'discover',
    kind: 'select',
    ask: 'Does one person decide things here, or several?',
    configKey: 'mode',
    readMore: 'mode',
    options: [
      {
        value: 'solo',
        label: 'One person — me',
        example: 'Questions go to you in chat; the standard ships without its teams part',
        recommended: true,
      },
      {
        value: 'team',
        label: 'Several people merge code here',
        example: 'Questions go to a named decider on a tracker item, not into a doc',
        recommended: false,
      },
    ],
    when: {
      all: [
        { key: 'workKind', is: 'code' },
        { key: 'configWeight', is: 'full' },
      ],
    },
  },
  {
    id: 'tracker',
    phase: 'discover',
    kind: 'text',
    ask: 'Where are items and decisions visible to the team?',
    configKey: 'tracker',
    readMore: 'tracker',
    placeholder: 'e.g. GitHub Issues on this repo',
    when: { key: 'mode', is: 'team' },
  },
  {
    id: 'tier-ceiling',
    phase: 'discover',
    kind: 'select',
    ask: 'What is the most expensive model this repo may run?',
    configKey: 'tierCeiling',
    readMore: 'tier-ceiling',
    when: { key: 'workKind', is: 'code' },
    options: [
      {
        value: 'deep',
        label: 'Deep — no ceiling (the default)',
        example: 'This repo can run any model you configure',
        recommended: true,
      },
      {
        value: 'default',
        label: 'Default',
        example: 'Deep-tier work is delegated to subagents; expensive operations are capped',
        recommended: false,
      },
      {
        value: 'mechanical',
        label: 'Mechanical',
        example: 'Only sweeps, renames, and mechanical work — no reasoning tiers',
        recommended: false,
      },
    ],
  },
  {
    id: 'model-ids-default',
    phase: 'discover',
    kind: 'select',
    ask: 'Which model ID represents your Default tier (for repos with a Default ceiling)?',
    configKey: 'modelIds.default',
    readMore: 'model-ids',
    options: modelOptions('opus'),
    when: CAPPED,
  },
  {
    id: 'model-ids-default-other',
    phase: 'discover',
    kind: 'text',
    ask: 'Which Default model ID?',
    configKey: 'modelIds.default',
    readMore: 'model-ids',
    placeholder: 'e.g. claude-opus-5-5',
    when: {
      all: [...CAPPED.all, { key: 'modelIds.default', is: 'other' }],
    },
  },
  {
    id: 'model-ids-mechanical',
    phase: 'discover',
    kind: 'select',
    ask: 'Which model ID represents your Mechanical tier (for repos with a ceiling)?',
    configKey: 'modelIds.mechanical',
    readMore: 'model-ids',
    options: modelOptions('sonnet'),
    when: CAPPED,
  },
  {
    id: 'model-ids-mechanical-other',
    phase: 'discover',
    kind: 'text',
    ask: 'Which Mechanical model ID?',
    configKey: 'modelIds.mechanical',
    readMore: 'model-ids',
    placeholder: 'e.g. claude-sonnet-5-5',
    when: {
      all: [...CAPPED.all, { key: 'modelIds.mechanical', is: 'other' }],
    },
  },
  {
    id: 'model-ids-light',
    phase: 'discover',
    kind: 'select',
    ask: 'Which model ID represents your Light tier? Every ceiling allows it.',
    configKey: 'modelIds.light',
    readMore: 'model-ids',
    options: modelOptions('haiku'),
    when: CAPPED,
  },
  {
    id: 'model-ids-light-other',
    phase: 'discover',
    kind: 'text',
    ask: 'Which Light model ID?',
    configKey: 'modelIds.light',
    readMore: 'model-ids',
    placeholder: 'e.g. claude-haiku-5-5',
    when: {
      all: [...CAPPED.all, { key: 'modelIds.light', is: 'other' }],
    },
  },
];
