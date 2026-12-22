import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { asConfigLayer, withoutIdentity } from './config-layer.ts';
import { exists, readJson } from './disk.ts';
import { configFile, contractHome, repoRoot } from './paths.ts';
import { loadProfileFrom } from './profile-source.ts';
import { findProfile, profilePath } from './profiles.ts';
import type { Answers, Cli, Config, ConfigLayer } from './types.ts';

/**
 * Merge order, lowest first: `starter` → `--profile <name>` → the user's saved config → the
 * repo's `.personal-config.json` → `--from` → CLI flags. A profile is therefore a *default
 * provider*, which is why `--profile` sits below the files: a saved answer outranks the profile
 * that suggested it.
 *
 * `--from` sits above them instead, and deliberately: it carries thirty answers the person gave
 * seconds ago on the site, and the failure worth preventing is those answers losing silently to
 * a saved config they have forgotten writing. The cost, accepted 2026-09-16: running it inside
 * an already-configured repo re-renders that repo to the new answers.
 *
 * **`identity` does not follow that order.** The three layers wrapped in `withoutIdentity`
 * below are documents rather than code, and a login decides where `setup` writes tracked
 * files; `config-layer.ts` has the whole reason. Only the two `readProfile` layers may name
 * one, because those ship inside the package that is running.
 */
export async function loadConfig(cli: Cli, repoDir: string | null): Promise<Config> {
  const layers = [
    await readProfile('starter'),
    cli.profile === 'starter' ? {} : await readProfile(cli.profile),
    withoutIdentity(await readLayer(configFile())),
    repoDir ? withoutIdentity(await readLayer(join(repoDir, '.personal-config.json'))) : {},
    cli.from ? withoutIdentity(await loadProfileFrom(cli.from)) : {},
    cliLayer(cli),
  ];
  return layers.reduce<Config>(mergeLayer, emptyConfig(cli.profile));
}

export function emptyConfig(profile: string): Config {
  return {
    profile,
    identity: { githubLogin: null },
    models: { deep: '', default: '', fast: '', light: '' },
    answers: {},
    projectsDir: '',
    archiveHome: '',
  };
}

async function readProfile(name: string): Promise<ConfigLayer> {
  const path = join(repoRoot(), 'profiles', `${name}.json`);
  const layer = await readLayer(path);
  if (Object.keys(layer).length > 0 || name === 'starter') return layer;
  const saved = await findProfile(name);
  if (saved !== null) return { answers: saved.answers };
  throw new Error(
    `No profile named "${name}" — looked in profiles/${name}.json and ${contractHome(profilePath(name))}`,
  );
}

async function readLayer(path: string): Promise<ConfigLayer> {
  if (!(await exists(path))) return {};
  return asConfigLayer(await readJson(path), path);
}

function cliLayer(cli: Cli): ConfigLayer {
  return cli.projectsDir ? { projectsDir: cli.projectsDir } : {};
}

function mergeLayer(base: Config, layer: ConfigLayer): Config {
  return {
    profile: layer.profile ?? base.profile,
    identity: { ...base.identity, ...layer.identity },
    models: { ...base.models, ...layer.models },
    answers: { ...base.answers, ...layer.answers },
    projectsDir: layer.projectsDir ?? base.projectsDir,
    archiveHome: layer.archiveHome ?? base.archiveHome,
  };
}

/**
 * Answers deliberately outside the hash, because they shape no rendered byte.
 *
 * `projectsDir` is where `setup` was pointed to look for repos — an input to the invocation,
 * not a configuration. Hashing it stamps identical files differently on two machines, and it
 * is the wrong thing to persist into a repo besides.
 *
 * The four `models.*` keys are already hashed as `models`, which `modelsFrom()` in
 * `commands/setup.ts` derives from exactly them. Hashing both counts one answer twice.
 *
 * `modelLightEnabled` is deliberately **not** in this set: unlike a model name, it is not
 * mirrored into `config.models`, and it shapes a real rendered byte on its own — flipping it
 * changes the tier table from three rows to four even if `models.light` never changes. Leaving
 * it out of `UNHASHED_ANSWERS` means it hashes normally, through `answers`.
 */
const UNHASHED_ANSWERS = new Set([
  'projectsDir',
  'models.deep',
  'models.default',
  'models.fast',
  'models.light',
]);

export function hashedAnswers(answers: Answers): Answers {
  return Object.fromEntries(
    Object.entries(answers)
      .filter(([key]) => !UNHASHED_ANSWERS.has(key))
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

const PERSONAL_ANSWERS = new Set([
  'attribution',
  'commitPolicy',
  'docsMcp',
  'hooks',
  'keepExistingGlobal',
  'modelLightEnabled',
  'models.deep',
  'models.default',
  'models.fast',
  'models.light',
  'modelRouting',
  'skills',
  'modelIds.default',
  'modelIds.mechanical',
  'modelIds.light',
]);

export function personalAnswers(answers: Answers): Answers {
  return Object.fromEntries(
    Object.entries(answers)
      .filter(([key]) => PERSONAL_ANSWERS.has(key))
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

export async function savedUserConfig(): Promise<ConfigLayer> {
  return withoutIdentity(await readLayer(configFile()));
}

export async function configHash(config: Config): Promise<string> {
  const stable = JSON.stringify({
    models: config.models,
    answers: hashedAnswers(config.answers),
    archiveHome: config.archiveHome,
  });
  const digest = createHash('sha256').update(stable).digest('hex');
  return digest.slice(0, 8);
}
