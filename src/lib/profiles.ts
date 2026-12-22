import { join } from 'node:path';
import { DISCOVER_QUESTIONS, PRACTICE_QUESTIONS, YOU_QUESTIONS } from '../questions/index.ts';
import { exists, readdir, readJson } from './disk.ts';
import { contractHome, expandHome, profilesDir, repoRoot } from './paths.ts';
import type { Answers, AnswerValue, Question } from './types.ts';

export type UserProfile = {
  name: string;
  description: string;
  answers: Answers;
  /** Every folder this profile was applied to, with `~`, so an edit can offer to re-apply. */
  folders: string[];
};

export const TRACK_IDS = ['work-kind', 'config-weight', 'uses-git'];

export const FOLDER_ONLY_IDS = ['projects-dir', 'proof-line', 'off-limits'];

export const CEILING_IDS = [
  'tier-ceiling',
  'model-ids-default',
  'model-ids-default-other',
  'model-ids-mechanical',
  'model-ids-mechanical-other',
  'model-ids-light',
  'model-ids-light-other',
];

export function ceilingOf(answers: Answers): string {
  if (answers.workKind === 'non-code') return 'no model ceiling';
  const ceiling = answers.tierCeiling ?? 'deep';
  if (ceiling === 'mechanical')
    return `up to ${String(answers['modelIds.mechanical'] ?? 'Mechanical')}`;
  if (ceiling === 'default') return `up to ${String(answers['modelIds.default'] ?? 'Default')}`;
  return 'any model';
}

export function profileQuestions(): Question[] {
  return [
    ...YOU_QUESTIONS.filter((q) => TRACK_IDS.includes(q.id)),
    ...DISCOVER_QUESTIONS.filter((q) => !FOLDER_ONLY_IDS.includes(q.id)),
    ...PRACTICE_QUESTIONS,
  ];
}

export function profileKeys(): Set<string> {
  return new Set(profileQuestions().map((q) => q.configKey));
}

export function profileAnswers(answers: Answers): Answers {
  const keys = profileKeys();
  return Object.fromEntries(
    Object.entries(answers)
      .filter(([key]) => keys.has(key))
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

export function slugOf(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function profilePath(name: string): string {
  return join(profilesDir(), `${slugOf(name)}.json`);
}

export async function nameProblem(name: string, taken: string[]): Promise<string | null> {
  const slug = slugOf(name);
  if (name.trim() === '' || slug === '')
    return 'Give the profile a name with a letter or digit.';
  if (name.length > 40) return 'Keep the name to 40 characters.';
  if (taken.includes(slug)) return `A profile named "${slug}" exists. Pick another name.`;
  if (await exists(join(repoRoot(), 'profiles', `${slug}.json`))) {
    return `"${slug}" is a built-in profile's name. Pick another name.`;
  }
  return null;
}

export type ProfileList = { profiles: UserProfile[]; problems: string[] };

export async function listProfiles(): Promise<ProfileList> {
  const names = await readdir(profilesDir()).catch(() => []);
  const files = names.filter((f) => f.endsWith('.json')).sort();
  const profiles: UserProfile[] = [];
  const problems: string[] = [];
  for (const file of files) {
    const path = join(profilesDir(), file);
    try {
      profiles.push(asProfile(await readJson(path), path));
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }
  return { profiles, problems };
}

export async function findProfile(name: string): Promise<UserProfile | null> {
  const path = profilePath(name);
  if (!(await exists(path))) return null;
  return asProfile(await readJson(path), path);
}

export function asProfile(parsed: unknown, from: string): UserProfile {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${contractHome(from)} is not a profile: expected a JSON object`);
  }
  const raw = parsed as Record<string, unknown>;
  if (typeof raw.name !== 'string' || raw.name === '') {
    throw new Error(`${contractHome(from)}: "name" must be a non-empty string`);
  }
  return {
    name: raw.name,
    description: typeof raw.description === 'string' ? raw.description : '',
    answers: answersOf(raw.answers, from),
    folders: foldersOf(raw.folders, from),
  };
}

function answersOf(value: unknown, from: string): Answers {
  if (value === undefined) return {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${contractHome(from)}: "answers" must be an object`);
  }
  const entries = Object.entries(value as Record<string, unknown>);
  const bad = entries.find(([, v]) => !isAnswer(v));
  if (bad) throw new Error(`${contractHome(from)}: answer "${bad[0]}" is not a string or list`);
  return Object.fromEntries(entries) as Answers;
}

function isAnswer(value: unknown): value is AnswerValue {
  if (typeof value === 'string' || typeof value === 'boolean') return true;
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

function foldersOf(value: unknown, from: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) {
    throw new Error(`${contractHome(from)}: "folders" must be a list of paths`);
  }
  return value;
}

export function profileText(profile: UserProfile): string {
  const body = {
    name: profile.name,
    description: profile.description,
    answers: profileAnswers(profile.answers),
    folders: [...new Set(profile.folders.map((f) => contractHome(expandHome(f))))].sort(),
  };
  return `${JSON.stringify(body, null, 2)}\n`;
}

export function withFolders(profile: UserProfile, folders: string[]): UserProfile {
  return { ...profile, folders: [...profile.folders, ...folders] };
}
