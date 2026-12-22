import { join } from 'node:path';
import { readText } from '../lib/disk.ts';
import { repoRoot } from '../lib/paths.ts';
import { fill } from '../lib/template.ts';
import type { PlannedFile } from '../lib/types.ts';
import {
  boardFile,
  hasBoard,
  ledgerFile,
  planned,
  projectName,
  proofLine,
  type RenderContext,
  routerFile,
  standardPath,
} from './context.ts';
import { COMMIT_POLICY_KEY, OWNER_IS_INTERACTIVE, policyParagraphs } from './standard.ts';
import { targetUsesGit } from './target-git.ts';

async function shortBoilerplate(): Promise<string> {
  return readText(join(repoRoot(), 'standard', 'AGENT-PRACTICES.short.md'));
}

export async function renderShortStandard(ctx: RenderContext): Promise<PlannedFile | null> {
  const root = ctx.repo?.scan.path;
  if (!root) return null;

  const body = pipeline(await shortBoilerplate(), ctx);
  return planned(ctx, join(root, standardPath(ctx)), 'the working standard, short form', body, {
    replace: 'if-unedited',
  });
}

const WHAT_IS_NEXT = '## What is next';
const IN_GIT = '## If this work is in git';
const PREFERENCES = '## Preferences';

function pipeline(text: string, ctx: RenderContext): string {
  const withBoard = hasBoard(ctx) ? text : cutSection(text, WHAT_IS_NEXT);
  const withGit = targetUsesGit(ctx) ? withBoard : cutSection(withBoard, IN_GIT);
  const withPolicy = replaceSectionBody(withGit, PREFERENCES, preferences(ctx));
  return `${fill(withPolicy, placeholders(ctx)).replace(/\n+$/, '')}\n`;
}

function placeholders(ctx: RenderContext): Record<string, string> {
  const line = proofLine(ctx);
  const commit = policyParagraphs(ctx).find((p) => p.configKey === COMMIT_POLICY_KEY);
  return {
    DATE: ctx.date,
    PROJECT_NAME: projectName(ctx),
    LEDGER_FILE: ledgerFile(ctx),
    BOARD_FILE: boardFile(ctx),
    ROUTER_FILE: routerFile(ctx),
    MODEL: ctx.config.models.default || 'your default model',
    PROOF_BLOCK: line ? `> ${line}` : '> *(not yet written — see below)*',
    COMMIT_POLICY: commit?.text ?? '',
  };
}

function preferences(ctx: RenderContext): string {
  const paragraphs = policyParagraphs(ctx)
    .filter((p) => p.configKey !== COMMIT_POLICY_KEY)
    .map((p) => p.text);
  return [
    `Written from the answers given to \`personal-config\` on ${ctx.date}; edit freely — it is yours.`,
    '',
    OWNER_IS_INTERACTIVE,
    ...paragraphs.flatMap((p) => ['', p]),
  ].join('\n');
}

function sectionLines(lines: string[], heading: string): { start: number; end: number } | null {
  const start = lines.findIndex((line) => line === heading || line.startsWith(`${heading} `));
  if (start === -1) return null;
  const next = lines.slice(start + 1).findIndex((line) => line.startsWith('## '));
  return { start, end: next === -1 ? lines.length : start + 1 + next };
}

function cutSection(text: string, heading: string): string {
  const lines = text.split('\n');
  const range = sectionLines(lines, heading);
  if (!range) return text;
  return [...lines.slice(0, range.start), ...lines.slice(range.end)].join('\n');
}

function replaceSectionBody(text: string, heading: string, body: string): string {
  const lines = text.split('\n');
  const range = sectionLines(lines, heading);
  if (!range) return text;
  return [
    ...lines.slice(0, range.start),
    heading,
    '',
    body,
    '',
    ...lines.slice(range.end),
  ].join('\n');
}
