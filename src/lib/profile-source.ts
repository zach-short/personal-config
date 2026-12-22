import { join } from 'node:path';
import { asConfigLayer } from './config-layer.ts';
import { exists, readJson } from './disk.ts';
import { expandHome, repoRoot } from './paths.ts';
import type { ConfigLayer } from './types.ts';

const SHORT_ID = /^[a-z0-9]{8}$/;

export type ProfileSource = 'id' | 'url' | 'path';

export function classifySource(value: string): ProfileSource {
  if (SHORT_ID.test(value) && !value.includes('/') && !value.includes('.')) return 'id';
  return /^[a-z][a-z0-9+.-]*:/i.test(value) ? 'url' : 'path';
}

export async function profileUrl(id: string): Promise<string> {
  return new URL(`/p/${id}`, await origin()).toString();
}

export async function loadProfileFrom(value: string): Promise<ConfigLayer> {
  const kind = classifySource(value);
  if (kind === 'path') return readProfileFile(expandHome(value));
  return fetchProfile(kind === 'id' ? await profileUrl(value) : value, value);
}

async function readProfileFile(path: string): Promise<ConfigLayer> {
  if (!(await exists(path))) throw new Error(`No profile at ${path} — --from found no file`);
  return asConfigLayer(await readJson(path), path);
}

const FETCH_TIMEOUT_MS = 10_000;

const MAX_REDIRECTS = 5;

async function fetchProfile(url: string, given: string): Promise<ConfigLayer> {
  const { response, from } = await followSecurely(url, given);
  if (!response.ok) throw new Error(`--from ${given} → HTTP ${response.status} from ${from}`);
  return asConfigLayer(await response.json(), from);
}

async function followSecurely(
  start: string,
  given: string,
): Promise<{ response: Response; from: string }> {
  let from = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    requireSecure(from, given);
    const response = await get(from, given);
    const next = redirectTarget(response, from);
    if (next === null) return { response, from };
    from = next;
  }
  throw new Error(`--from ${given} redirected more than ${MAX_REDIRECTS} times`);
}

function requireSecure(url: string, given: string): void {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' && !isLoopback(parsed.hostname)) {
    throw new Error(`--from ${given} is not https — a profile is only fetched over https`);
  }
}

/**
 * The carve-out is an address, not a spelling. It exists for developing the site that hands out
 * ids — "my own machine, not the network" — and comparing against the literal `localhost` read
 * that rule as a string, so `127.0.0.1` was refused while `localhost` was allowed. Widened to
 * every loopback form by owner decision, 2026-09-17.
 *
 * `0.0.0.0` is deliberately not loopback: it is the unspecified address, and so is outside what
 * was decided. Private and internal ranges are a materially larger trust call, ruled out here.
 *
 * `new URL` has already canonicalized the host, which is why matching is this plain: `127.1` and
 * a bare decimal both arrive as a dotted quad whose octets parsed in range, and every spelling
 * of the IPv6 loopback arrives as `[::1]`, brackets included.
 */
function isLoopback(hostname: string): boolean {
  const host = hostname.startsWith('[') ? hostname.slice(1, -1) : hostname;
  return host === 'localhost' || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host);
}

async function get(url: string, given: string): Promise<Response> {
  try {
    return await fetch(url, {
      headers: { accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    const reason = timedOut ? `no answer in ${FETCH_TIMEOUT_MS / 1000}s` : 'the request failed';
    throw new Error(`--from ${given} → ${reason} (${url})`);
  }
}

function redirectTarget(response: Response, from: string): string | null {
  if (response.status < 300 || response.status >= 400) return null;
  const location = response.headers.get('location');
  return location === null ? null : new URL(location, from).toString();
}

async function origin(): Promise<string> {
  const pkg = (await readJson(join(repoRoot(), 'package.json'))) as {
    homepage?: string;
  };
  if (pkg.homepage === undefined)
    throw new Error('package.json has no "homepage" to resolve an id against');
  return pkg.homepage;
}
