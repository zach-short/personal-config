import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { runDoctorOn } from '../src/doctor/index.ts';
import { collectDocs, kindOf } from '../src/doctor/scan.ts';
import type { Finding } from '../src/lib/types.ts';
import { cleanup, tempDir, testConfig } from './helpers.ts';

/**
 * Row 134: a ledger is a ledger by place. Only the file with the ledger name at a root that
 * `doctor` was given gets the three ledger rules (`step-numbers`, `unfolded`,
 * `ledger-fold-ceiling`). A file with that name in a folder below the root is an ordinary
 * document: an archive keeps old handoff briefs named `HANDOFF.md` in topic folders, and their
 * numbered lists, each starting again at 1, were read as a step log with duplicate steps.
 *
 * The step parser (`src/lib/ledger.ts`) does not change, because `handoff step` and `fold` read
 * through it. The fictional repository here plans a vegetable garden.
 */

const EXPECTATION = { standardVersion: '1.0.0', config: testConfig() };
const LEDGER_RULES = ['step-numbers', 'unfolded', 'ledger-fold-ceiling'];

/** An old brief: two numbered bold lists under different headings, each starting at 1. */
const BRIEF = [
  '# Handoff: seed trays',
  '',
  'Written 2026-03-02 for the next session.',
  '',
  '## How the goldens work',
  '',
  '1. **The planner writes the goldens.** Each run writes one file per bed.',
  '2. **The tests read the goldens.** A drift fails the build.',
  '',
  '## Open questions',
  '',
  '1. **No frost date for the north bed.** The owner did not give one.',
  '2. **No watering plan.** It waits on the frost date.',
  '3. **No seed supplier.** Two candidates, neither chosen.',
  '',
].join('\n');

/** A brief over the 60,000-character ceiling, with no list at all. */
const LONG_BRIEF = `# Handoff: bed layout\n\n${'The north bed takes the tall crops, written 2026-03-02.\n'.repeat(1_300)}`;

const BOLD_DUPLICATE =
  '# Handoff\n\n**1. Opened.** Done 2026-03-01.\n\n**1. Again.** Done 2026-03-02.\n';
const LIST_DUPLICATE = [
  '# Handoff',
  '',
  '## Step log',
  '',
  '1. **Opened the planner.** Done 2026-03-01.',
  '2. **Beds as data.** Done 2026-03-02.',
  '2. **Beds as data, again.** Done 2026-03-03.',
  '',
].join('\n');

async function doctorOn(files: Record<string, string>, under = ''): Promise<Finding[]> {
  const dir = await tempDir();
  try {
    for (const [path, contents] of Object.entries(files)) {
      await Bun.write(join(dir, path), contents);
    }
    const report = await runDoctorOn(join(dir, under), EXPECTATION);
    return report.findings.map((f) => ({ ...f, file: f.file.slice(dir.length + 1) }));
  } finally {
    await cleanup(dir);
  }
}

const ledgerFindings = (found: Finding[], file: string) =>
  found.filter((f) => f.file === file && LEDGER_RULES.includes(f.rule));

describe('row 134: a file named like the ledger below the root is not a ledger', () => {
  test('a brief with two numbered lists in a topic folder gets no step-numbers finding', async () => {
    const found = await doctorOn({ 'seed-trays/HANDOFF.md': BRIEF });
    expect(ledgerFindings(found, 'seed-trays/HANDOFF.md')).toEqual([]);
  });

  test('a long brief in a topic folder gets no ceiling or fold finding', async () => {
    const found = await doctorOn({ 'bed-layout/HANDOFF.md': LONG_BRIEF });
    expect(ledgerFindings(found, 'bed-layout/HANDOFF.md')).toEqual([]);
  });

  test('a brief beside a root ledger: the root is checked, the brief is not', async () => {
    const found = await doctorOn({
      'HANDOFF.md': BOLD_DUPLICATE,
      'seed-trays/HANDOFF.md': BRIEF,
    });
    expect(ledgerFindings(found, 'HANDOFF.md').map((f) => f.rule)).toContain('step-numbers');
    expect(ledgerFindings(found, 'seed-trays/HANDOFF.md')).toEqual([]);
  });

  test('the prose rules still read the brief', async () => {
    const found = await doctorOn({
      'seed-trays/HANDOFF.md': `${BRIEF}\nWe moved the beds recently.\n`,
    });
    const rules = found.filter((f) => f.file === 'seed-trays/HANDOFF.md').map((f) => f.rule);
    expect(rules).toContain('relative-dates');
  });

  test('the same folder given as the root is a ledger again', async () => {
    const found = await doctorOn({ 'seed-trays/HANDOFF.md': BRIEF }, 'seed-trays');
    expect(found.map((f) => f.rule)).toContain('step-numbers');
  });

  test('a file with an adopted ledger name below the root is not a ledger either', async () => {
    const found = await doctorOn({
      '.personal-config.json': `${JSON.stringify({ ledgerFile: 'NOTES.md' })}\n`,
      'seed-trays/NOTES.md': BRIEF,
    });
    expect(ledgerFindings(found, 'seed-trays/NOTES.md')).toEqual([]);
  });
});

/** Each of these fails if the place rule grows wide enough to pass over the root's ledger. */
describe('row 134: the root ledger keeps every ledger rule', () => {
  test('a bold-form root ledger with a duplicate step is reported', async () => {
    const found = await doctorOn({ 'HANDOFF.md': BOLD_DUPLICATE });
    expect(ledgerFindings(found, 'HANDOFF.md').map((f) => f.rule)).toContain('step-numbers');
  });

  test('a list-form root ledger with a duplicate step is reported', async () => {
    const found = await doctorOn({ 'HANDOFF.md': LIST_DUPLICATE });
    expect(ledgerFindings(found, 'HANDOFF.md').map((f) => f.rule)).toContain('step-numbers');
  });

  test('a root ledger over the character ceiling is reported', async () => {
    const found = await doctorOn({ 'HANDOFF.md': LONG_BRIEF });
    expect(ledgerFindings(found, 'HANDOFF.md').map((f) => f.rule)).toContain(
      'ledger-fold-ceiling',
    );
  });

  test('a root ledger with an adopted name is reported', async () => {
    const found = await doctorOn({
      '.personal-config.json': `${JSON.stringify({ ledgerFile: 'NOTES.md' })}\n`,
      'NOTES.md': BOLD_DUPLICATE,
    });
    expect(ledgerFindings(found, 'NOTES.md').map((f) => f.rule)).toContain('step-numbers');
  });
});

describe('row 134: kindOf decides by place only when it knows the root', () => {
  test('without a root, the name alone still makes a ledger', () => {
    expect(kindOf('seed-trays/HANDOFF.md')).toBe('ledger');
  });

  test('collectDocs gives the root ledger and the brief different kinds', async () => {
    const dir = await tempDir();
    try {
      await Bun.write(join(dir, 'HANDOFF.md'), BOLD_DUPLICATE);
      await Bun.write(join(dir, 'seed-trays/HANDOFF.md'), BRIEF);
      const docs = await collectDocs(dir);
      const kindAt = (rel: string) => docs.find((d) => d.path === join(dir, rel))?.kind;
      expect(kindAt('HANDOFF.md')).toBe('ledger');
      expect(kindAt('seed-trays/HANDOFF.md')).toBe('ledger-namesake');
    } finally {
      await cleanup(dir);
    }
  });
});
