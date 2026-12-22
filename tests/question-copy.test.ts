import { describe, expect, test } from 'bun:test';
import { catalogPath } from '../src/lib/catalog.ts';
import type { Catalog, Question } from '../src/lib/types.ts';
import { ALL_QUESTIONS } from '../src/questions/index.ts';

function question(id: string): Question {
  const found = ALL_QUESTIONS.find((q) => q.id === id);
  if (!found) throw new Error(`no question ${id}`);
  return found;
}

function option(id: string, value: string) {
  const found = question(id).options?.find((o) => o.value === value);
  if (!found) throw new Error(`no option ${value} on ${id}`);
  return found;
}

describe('the four strings D21 unfroze', () => {
  test('`projects-dir` asks about projects, not repos', () => {
    expect(question('projects-dir').ask).toBe(
      'Which directory holds the projects you want to set up?',
    );
  });

  test('`work-profile` asks about this project, not this repo', () => {
    expect(question('work-profile').ask).toBe('How does work arrive in this project?');
  });

  test('`uses-git`’s two labels let a person with both answer truthfully (D20, warm)', () => {
    expect(option('uses-git', 'yes').label).toBe('Yes, some or all of it');
    expect(option('uses-git', 'yes').example).toBe(
      'commits and history, in at least one place',
    );
    expect(option('uses-git', 'no').label).toBe('No, none of it');
    expect(option('uses-git', 'no').example).toBe('the files live on disk and that’s it');
  });

  test('`hooks`’s first option names no git command it cannot promise (D25, plain)', () => {
    expect(option('hooks', 'commit-guard').label).toBe(
      'Yes — block the commands that can’t be undone',
    );
    expect(option('hooks', 'commit-guard').example).toBe(
      '`git commit` and `git push` in a repo, `rm` for other work; the hook refuses and says what to do instead',
    );
  });

  test('the values are untouched, so a stored profile reads as it did (DIAL-7)', () => {
    expect(question('uses-git').options?.map((o) => o.value)).toEqual(['yes', 'no']);
    expect(question('hooks').options?.map((o) => o.value)).toEqual([
      'commit-guard',
      'both',
      'none',
    ]);
  });

  test('the catalog the site reads carries the same four strings', async () => {
    const catalog = (await Bun.file(catalogPath()).json()) as Catalog;
    const find = (id: string) => catalog.questions.find((q) => q.id === id);
    expect(find('projects-dir')?.ask).toBe(question('projects-dir').ask);
    expect(find('work-profile')?.ask).toBe(question('work-profile').ask);
    expect(find('uses-git')?.options?.[0]?.label).toBe('Yes, some or all of it');
    expect(find('hooks')?.options?.[0]?.label).toBe(
      'Yes — block the commands that can’t be undone',
    );
  });
});
