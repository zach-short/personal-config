import { describe, expect, test } from 'bun:test';
import { checkpointing, defaultsPrompter, type Prompter } from '../src/lib/ask.ts';
import type { RepoScan } from '../src/lib/types.ts';
import { pickAll, testScan } from './helpers.ts';

const SCANS: RepoScan[] = [
  testScan({ path: '/tmp/alpha', name: 'alpha' }),
  testScan({ path: '/tmp/beta', name: 'beta' }),
  testScan({ path: '/tmp/gamma', name: 'gamma', kind: 'folder' }),
];

function names(scans: RepoScan[]): string[] {
  return scans.map((s) => s.name);
}

describe('what --yes picks', () => {
  test('every target found, not the first one alphabetically', async () => {
    const picked = await defaultsPrompter().pick(SCANS);
    expect(names(picked)).toEqual(['alpha', 'beta', 'gamma']);
  });

  test('a three-target scan does not collapse to one', async () => {
    const picked = await defaultsPrompter().pick(SCANS);
    expect(picked).toHaveLength(3);
    expect(names(picked)).not.toEqual(['alpha']);
  });

  test('an empty scan stays empty — global rules only', async () => {
    expect(await defaultsPrompter().pick([])).toEqual([]);
  });

  test('folders are picked on the same terms as repos', async () => {
    const picked = await defaultsPrompter().pick(SCANS);
    expect(picked.some((s) => s.kind === 'folder')).toBe(true);
  });
});

describe('the seam itself', () => {
  test('a prompter that picks a subset is honoured', async () => {
    const onlyBeta: Prompter = {
      ...defaultsPrompter(),
      async pick(scans) {
        return scans.filter((s) => s.name === 'beta');
      },
    };
    expect(names(await onlyBeta.pick(SCANS))).toEqual(['beta']);
  });

  test('checkpointing forwards the pick to its inner prompter', async () => {
    let asked = 0;
    const inner: Prompter = {
      ...defaultsPrompter(),
      async pick(scans) {
        asked += 1;
        return pickAll(scans);
      },
    };
    const picked = await checkpointing(inner).pick(SCANS);
    expect(asked).toBe(1);
    expect(names(picked)).toEqual(['alpha', 'beta', 'gamma']);
  });
});
