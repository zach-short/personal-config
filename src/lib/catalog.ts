import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { ALL_QUESTIONS, readMoreIds } from '../questions/index.ts';
import { exists, readText } from './disk.ts';
import { repoRoot } from './paths.ts';
import type { Catalog, CatalogChoice, Question } from './types.ts';
import { version } from './version.ts';

export async function buildCatalog(): Promise<Catalog> {
  const questions = ALL_QUESTIONS.map(catalogQuestion);
  const choices = await readChoices();
  return { catalogVersion: await catalogVersion(questions, choices), questions, choices };
}

export function catalogPath(): string {
  return join(repoRoot(), 'catalog.json');
}

export function serializeCatalog(catalog: Catalog): string {
  return `${JSON.stringify(catalog, null, 2)}\n`;
}

function catalogQuestion(question: Question): Question {
  return {
    id: question.id,
    phase: question.phase,
    kind: question.kind,
    ask: question.ask,
    ...(question.options ? { options: question.options } : {}),
    ...(question.placeholder ? { placeholder: question.placeholder } : {}),
    readMore: question.readMore,
    configKey: question.configKey,
    ...(question.when ? { when: question.when } : {}),
  };
}

async function readChoices(): Promise<CatalogChoice[]> {
  const ids = [...readMoreIds()].sort();
  return Promise.all(ids.map(readChoice));
}

async function readChoice(id: string): Promise<CatalogChoice> {
  const path = join(repoRoot(), 'docs', 'choices', `${id}.md`);
  if (!(await exists(path))) throw new Error(`No long form for "${id}" — expected ${path}`);
  return { id, body: await readText(path) };
}

/**
 * `<pkg version>+<sha256[:8]>` of the content. The hash is what makes a bump meaningful: the
 * site can tell an edited question from a released version that happened to move.
 */
async function catalogVersion(
  questions: Question[],
  choices: CatalogChoice[],
): Promise<string> {
  const stable = JSON.stringify({ questions, choices });
  const digest = createHash('sha256').update(stable).digest('hex');
  return `${await version()}+${digest.slice(0, 8)}`;
}
