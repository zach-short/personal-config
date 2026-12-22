import { describe, expect, test } from 'bun:test';
import { buildCatalog, catalogPath, serializeCatalog } from '../src/lib/catalog.ts';
import type { Answers, Catalog } from '../src/lib/types.ts';
import { matchesWhen } from '../src/lib/when.ts';
import { ALL_QUESTIONS, askable, readMoreIds } from '../src/questions/index.ts';

async function committed(): Promise<Catalog> {
  return (await Bun.file(catalogPath()).json()) as Catalog;
}

describe('the freshness test — a question change without a regenerated catalog is a red test', () => {
  test('the committed catalog.json is byte-identical to a fresh build', async () => {
    const fresh = serializeCatalog(await buildCatalog());
    const onDisk = await Bun.file(catalogPath()).text();
    expect(onDisk, 'catalog.json is stale — run `bun run catalog`').toBe(fresh);
  });

  test('the version moves when a question does', async () => {
    const base = await buildCatalog();
    const edited = {
      ...base,
      questions: base.questions.map((q) => ({ ...q, ask: `${q.ask}?` })),
    };
    expect(serializeCatalog(edited)).not.toBe(serializeCatalog(base));
  });
});

describe('the catalog carries the whole question set', () => {
  test('49 questions, phased 19 / 15 / 15', async () => {
    const catalog = await committed();
    const byPhase: Record<string, number> = {};
    for (const q of catalog.questions) byPhase[q.phase] = (byPhase[q.phase] ?? 0) + 1;
    expect(catalog.questions.length).toBe(49);
    expect(byPhase).toEqual({ you: 19, discover: 15, practices: 15 });
  });

  test('every question the wizard asks is present, in the wizard`s order', async () => {
    const catalog = await committed();
    expect(catalog.questions.map((q) => q.id)).toEqual(ALL_QUESTIONS.map((q) => q.id));
  });

  test('every long form is carried, and none is empty', async () => {
    const catalog = await committed();
    expect(catalog.choices.map((c) => c.id).sort()).toEqual([...readMoreIds()].sort());
    expect(catalog.choices.filter((c) => c.body.trim().length === 0)).toEqual([]);
  });

  test('every question`s long form is reachable by its readMore id', async () => {
    const catalog = await committed();
    const ids = new Set(catalog.choices.map((c) => c.id));
    const orphans = catalog.questions.filter((q) => !ids.has(q.readMore)).map((q) => q.id);
    expect(orphans).toEqual([]);
  });
});

describe('the conditionals and the one hidden question survive the trip', () => {
  test('their conditions are carried as data, not lost with the closure', async () => {
    const catalog = await committed();
    const conditions = Object.fromEntries(
      catalog.questions.filter((q) => q.when).map((q) => [q.id, q.when]),
    );
    const codeOnly = { key: 'workKind', is: 'code' };
    const gitOnly = { key: 'usesGit', isNot: 'no' };
    const codeAndGit = {
      all: [
        { key: 'workKind', is: 'code' },
        { key: 'usesGit', isNot: 'no' },
      ],
    };
    const codeAndFull = {
      all: [
        { key: 'workKind', is: 'code' },
        { key: 'configWeight', is: 'full' },
      ],
    };
    const fullWeight = { key: 'configWeight', is: 'full' };
    const nonCodeOnly = { key: 'workKind', is: 'non-code' };
    const nonCodeWithSkills = { all: [nonCodeOnly, { key: 'skills', isNot: 'none' }] };
    const writeDocWithHooks = {
      all: [
        nonCodeOnly,
        { key: 'writeDoc', is: 'yes' },
        { key: 'hooks', isNot: 'none' },
        { key: 'skills', isNot: 'none' },
      ],
    };
    const capped = [
      { key: 'workKind', is: 'code' },
      { key: 'tierCeiling', isNot: 'deep' },
    ];
    const cappedOnly = { all: capped };
    const cappedAndDefaultOther = {
      all: [...capped, { key: 'modelIds.default', is: 'other' }],
    };
    const cappedAndMechanicalOther = {
      all: [...capped, { key: 'modelIds.mechanical', is: 'other' }],
    };
    const cappedAndLightOther = {
      all: [...capped, { key: 'modelIds.light', is: 'other' }],
    };
    expect(conditions).toEqual({
      'commit-policy': gitOnly,
      attribution: codeAndGit,
      'model-deep': fullWeight,
      'model-fast': fullWeight,
      'model-light-enabled': fullWeight,
      'model-routing': fullWeight,
      'model-light': {
        all: [
          { key: 'configWeight', is: 'full' },
          { key: 'modelLightEnabled', is: 'yes' },
        ],
      },
      'docs-mcp': codeOnly,
      'work-profile': codeAndFull,
      'archive-home': codeAndFull,
      mode: codeAndFull,
      'off-limits': nonCodeOnly,
      'track-mode': {
        all: [
          { key: 'owned', isNot: false },
          { key: 'usesGit', is: 'yes' },
        ],
      },
      tracker: { key: 'mode', is: 'team' },
      'edit-policy': nonCodeOnly,
      'commit-policy-practice': { never: true },
      comments: codeOnly,
      'function-length': codeOnly,
      exports: codeOnly,
      'file-naming': codeOnly,
      imports: codeOnly,
      types: codeOnly,
      'logic-placement': codeOnly,
      'data-layer': codeOnly,
      states: codeOnly,
      'design-tokens': codeOnly,
      'test-policy': codeOnly,
      'tier-ceiling': codeOnly,
      'model-ids-default': cappedOnly,
      'model-ids-default-other': cappedAndDefaultOther,
      'model-ids-mechanical': cappedOnly,
      'model-ids-mechanical-other': cappedAndMechanicalOther,
      'model-ids-light': cappedOnly,
      'model-ids-light-other': cappedAndLightOther,
      'write-doc': nonCodeWithSkills,
      'write-doc-check': writeDocWithHooks,
    });
  });

  test('track-mode needs the repo owned *and* git in play, not either one', async () => {
    const catalog = await committed();
    const question = catalog.questions.find((q) => q.id === 'track-mode');
    expect(matchesWhen(question?.when, { owned: true, usesGit: 'yes' })).toBe(true);
    expect(matchesWhen(question?.when, { usesGit: 'yes' })).toBe(true);
    expect(matchesWhen(question?.when, { owned: false, usesGit: 'yes' })).toBe(false);
    expect(matchesWhen(question?.when, { owned: true, usesGit: 'no' })).toBe(false);
  });

  test('the code-conventions questions are skipped for non-code work', async () => {
    const catalog = await committed();
    const asked = (workKind: string) =>
      catalog.questions
        .filter((q) => q.phase === 'practices' && matchesWhen(q.when, { workKind }))
        .map((q) => q.id);

    expect(asked('code')).toHaveLength(13);
    expect(asked('non-code')).toEqual(['copy-registers', 'drive-by-fixes', 'edit-policy']);
  });

  test('tracker is asked for a team and skipped for a solo', async () => {
    const catalog = await committed();
    const question = catalog.questions.find((q) => q.id === 'tracker');
    expect(matchesWhen(question?.when, { mode: 'team' })).toBe(true);
    expect(matchesWhen(question?.when, { mode: 'solo' })).toBe(false);
  });

  test('commit-policy-practice is never asked, by any answers at all', async () => {
    const catalog = await committed();
    const question = catalog.questions.find((q) => q.id === 'commit-policy-practice');
    const probes: Answers[] = [
      {},
      { commitPolicy: 'print-blocks' },
      { owned: true, mode: 'team' },
    ];
    expect(probes.map((a) => matchesWhen(question?.when, a))).toEqual([false, false, false]);
  });

  test('the catalog and the wizard skip the same questions for the same answers', async () => {
    const catalog = await committed();
    const probes: Answers[] = [
      { owned: false, mode: 'solo' },
      { mode: 'solo', workKind: 'non-code', usesGit: 'no' },
      { owned: true, mode: 'team', workKind: 'code', usesGit: 'yes' },
    ];
    for (const answers of probes) {
      const wizard = askable(ALL_QUESTIONS, answers).map((q) => q.id);
      const site = catalog.questions
        .filter((q) => matchesWhen(q.when, answers))
        .map((q) => q.id);
      expect(site).toEqual(wizard);
    }
  });
});

describe('what each of the five shapes is actually asked', () => {
  async function asked(answers: Answers): Promise<string[]> {
    const catalog = await committed();
    return catalog.questions
      .filter((q) => matchesWhen(q.when, { mode: 'solo', tierCeiling: 'deep', ...answers }))
      .map((q) => q.id);
  }

  const DEAD_ON_A_SHORT_TRACK = [
    'model-deep',
    'model-fast',
    'model-light-enabled',
    'model-light',
    'model-routing',
    'work-profile',
    'archive-home',
    'mode',
  ];

  test('code + full + git is asked everything — §3.1 row 1 renders 0.2.5 byte for byte', async () => {
    const ids = await asked({ workKind: 'code', configWeight: 'full', usesGit: 'yes' });

    expect(ids).toHaveLength(36);
    expect(ids).toContain('commit-policy');
    expect(ids).toContain('model-routing');
  });

  test('code + full without git drops the two commit questions and nothing else', async () => {
    const ids = await asked({ workKind: 'code', configWeight: 'full', usesGit: 'no' });

    expect(ids).toHaveLength(33);
    expect(ids).not.toContain('commit-policy');
    expect(ids).not.toContain('attribution');
    expect(ids).toContain('docs-mcp');
  });

  test('code + light drops the tiers, the routing rule, the work profile and D26’s two', async () => {
    const ids = await asked({ workKind: 'code', configWeight: 'light', usesGit: 'yes' });

    expect(ids).toHaveLength(29);
    for (const id of DEAD_ON_A_SHORT_TRACK) expect(ids).not.toContain(id);
    expect(ids).not.toContain('off-limits');
    expect(ids).not.toContain('edit-policy');
    expect(ids).toContain('commit-policy');
    expect(ids).toContain('docs-mcp');
  });

  test('non-code in git keeps its own commit question but drops attribution, the docs rule and the work profile', async () => {
    const full = await asked({ workKind: 'non-code', configWeight: 'full', usesGit: 'yes' });
    const light = await asked({ workKind: 'non-code', configWeight: 'light', usesGit: 'yes' });

    expect(full).toHaveLength(22);
    expect(light).toHaveLength(18);
    for (const ids of [full, light]) {
      expect(ids).toContain('commit-policy');
      expect(ids).toContain('off-limits');
      expect(ids).toContain('edit-policy');
      expect(ids).not.toContain('attribution');
      expect(ids).not.toContain('docs-mcp');
      expect(ids).not.toContain('work-profile');
      expect(ids).not.toContain('archive-home');
      expect(ids).not.toContain('mode');
    }
    expect(full).toContain('model-routing');
    expect(light).not.toContain('model-routing');
  });

  test('the shortest track — §3.1’s last row, the shape this design exists for', async () => {
    const ids = await asked({ workKind: 'non-code', configWeight: 'light', usesGit: 'no' });

    expect(ids).toHaveLength(16);
    for (const id of DEAD_ON_A_SHORT_TRACK) expect(ids).not.toContain(id);
    expect(ids).toContain('edit-policy');
    expect(ids).toContain('off-limits');
    expect(ids).not.toContain('commit-policy');
    expect(ids).not.toContain('track-mode');
    expect(ids).not.toContain('tracker');
    expect(ids).toContain('proof-line');
  });

  test('the seven are gone together on the shape that wants none of them', async () => {
    const before = await asked({ workKind: 'code', configWeight: 'full', usesGit: 'yes' });
    const after = await asked({ workKind: 'non-code', configWeight: 'light', usesGit: 'yes' });

    expect(before.filter((id) => !after.includes(id))).toEqual([
      'attribution',
      'model-deep',
      'model-fast',
      'model-light-enabled',
      'model-routing',
      'docs-mcp',
      'work-profile',
      'archive-home',
      'mode',
      'tier-ceiling',
      'comments',
      'function-length',
      'exports',
      'file-naming',
      'imports',
      'types',
      'logic-placement',
      'data-layer',
      'states',
      'design-tokens',
      'test-policy',
    ]);
  });

  test('and the three that go the other way — the only questions a programmer is never asked', async () => {
    const code = await asked({ workKind: 'code', configWeight: 'full', usesGit: 'yes' });
    const nonCode = await asked({
      workKind: 'non-code',
      configWeight: 'light',
      usesGit: 'yes',
    });

    expect(nonCode.filter((id) => !code.includes(id))).toEqual([
      'write-doc',
      'off-limits',
      'edit-policy',
    ]);
  });
});

describe('the catalog version', () => {
  test('is the package version plus a content hash, so a bump is legible', async () => {
    const catalog = await committed();
    expect(catalog.catalogVersion).toMatch(/^\d+\.\d+\.\d+\+[0-9a-f]{8}$/);
  });
});
