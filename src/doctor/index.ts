import { basename, dirname, join, resolve } from 'node:path';
import { loadConfig } from '../lib/config.ts';
import { today } from '../lib/date.ts';
import { exists, readdir, readText } from '../lib/disk.ts';
import { docRoots } from '../lib/doc-roots.ts';
import { isGitRepo } from '../lib/git.ts';
import { type ItemContext, loadItemContext } from '../lib/items.ts';
import { expandHome } from '../lib/paths.ts';
import { readDocNames } from '../lib/repo-config.ts';
import type { Cli, Config, Finding, PlannedFile } from '../lib/types.ts';
import { version } from '../lib/version.ts';
import { commitPlan, recordGuard, resolvePlan } from '../lib/write-plan.ts';
import { standardVersion } from '../render/standard.ts';
import { type Rerender, rerender } from './rerender.ts';
import { absenceEvidence } from './rules/absence-evidence.ts';
import { alwaysOnWeight } from './rules/always-on-weight.ts';
import { archiveIndex } from './rules/archive-index.ts';
import { archivedCitations } from './rules/archived-citations.ts';
import { boardCommits, boardStatusRule } from './rules/board-status.ts';
import { filesGrammar } from './rules/files-grammar.ts';
import { gateAgree } from './rules/gate-agree.ts';
import { ignoredFiles, ignoreFix, ignoreTarget } from './rules/ignored.ts';
import { itemFiles } from './rules/item-files.ts';
import { ledgerFoldCeiling } from './rules/ledger-fold-ceiling.ts';
import { placeholders } from './rules/placeholders.ts';
import { relativeDates } from './rules/relative-dates.ts';
import { rowCellCeiling } from './rules/row-cell-ceiling.ts';
import { settledSupersession } from './rules/settled-supersession.ts';
import { stampDrift } from './rules/stamp-drift.ts';
import { stepNumbers } from './rules/step-numbers.ts';
import { unfoldedRule } from './rules/unfolded.ts';
import { adaptationFix, unstampedAdaptation } from './rules/unstamped-adaptation.ts';
import { wkConfig } from './rules/wk-config.ts';
import { collectDocs, type Doc } from './scan.ts';

const DOC_RULES = [
  relativeDates,
  absenceEvidence,
  placeholders,
  stepNumbers,
  unstampedAdaptation,
  filesGrammar,
];

export type DoctorReport = { findings: Finding[]; checked: number };

export type DoctorExpectation = { standardVersion: string; config: Config };

export async function runDoctorOn(
  root: string,
  expectation: DoctorExpectation,
): Promise<DoctorReport> {
  const docs = await collectDocs(root);
  const itemsName = basename((await readDocNames(root)).items);
  const items = await loadItemContext(root, itemsName);
  const boards = await boardContexts(docs, itemsName);
  const commits = await boardCommits(docs);
  const answers = expectation.config.answers;
  const rulesWith = (context: ItemContext) => [
    ...DOC_RULES,
    boardStatusRule(context, commits),
    unfoldedRule(context),
    itemFiles(context),
    ledgerFoldCeiling(answers['doctor.ledgerCharCeiling']),
    rowCellCeiling(answers['doctor.rowCellCeiling']),
  ];
  const docRules = rulesWith(items);

  const fromDocs = docs
    .filter((doc) => !doc.isTemplate)
    .flatMap((doc) => {
      const board = doc.kind === 'board' ? boards.get(dirname(doc.path)) : undefined;
      const rules = board === undefined ? docRules : rulesWith(board);
      return rules.filter((rule) => rule.appliesTo(doc)).flatMap((rule) => rule.check(doc));
    });

  const fromArchive = (
    await Promise.all(docs.filter(archiveIndex.appliesTo).map((doc) => archiveIndex.check(doc)))
  ).flat();

  const configured = await exists(join(root, '.personal-config.json'));
  const fromStamps = await stampFindings(root, docs, expectation, configured);
  const fromCitations = archivedCitations(docs, await archivedInfo(docs, itemsName));
  const fromIgnore = configured && (await isGitRepo(root)) ? await ignoredFiles(root) : [];

  const fromSettled = await settledSupersession(root, docs);
  const fromWeight = await alwaysOnWeight(root, expectation.config.answers);
  const fromWk = configured ? await wkConfig(root, expectation.config.answers) : [];
  const fromGates = configured ? await gateAgree(root, expectation.config.answers) : [];

  return {
    findings: sort([
      ...fromDocs,
      ...fromArchive,
      ...fromStamps,
      ...fromCitations,
      ...fromIgnore,
      ...fromSettled,
      ...fromWeight,
      ...fromWk,
      ...fromGates,
    ]),
    checked: docs.length,
  };
}

async function stampFindings(
  root: string,
  docs: Doc[],
  expectation: DoctorExpectation,
  configured: boolean,
): Promise<Finding[]> {
  const render: Rerender = configured
    ? await rerender(root, expectation.config, docs)
    : () => null;
  return docs.flatMap((doc) => {
    const file = render(doc);
    return stampDrift(doc, {
      standardVersion: expectation.standardVersion,
      rendered: file?.contents ?? null,
      keptOnRerun: file !== null && keptOnRerun(file, doc.text),
      configured,
    });
  });
}

function keptOnRerun(file: PlannedFile, text: string): boolean {
  return recordGuard(file, text, () => file.contents) !== 'none';
}

async function boardContexts(
  docs: Doc[],
  itemsName: string,
): Promise<Map<string, ItemContext>> {
  const dirs = [...new Set(docs.filter((d) => d.kind === 'board').map((d) => dirname(d.path)))];
  return new Map(
    await Promise.all(
      dirs.map(async (dir) => [dir, await loadItemContext(dir, itemsName)] as const),
    ),
  );
}

async function archivedInfo(
  docs: Doc[],
  itemsName: string,
): Promise<{ names: string[]; dirs: string[] }> {
  const dirs = docs
    .filter((d) => d.kind === 'archive-index')
    .map((doc) => doc.path.slice(0, doc.path.lastIndexOf('/')));
  const names = await Promise.all(
    dirs.map(async (dir) => {
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      return entries.filter((e) => e.isDirectory() && e.name !== itemsName).map((e) => e.name);
    }),
  );
  return { names: names.flat(), dirs };
}

function sort(findings: Finding[]): Finding[] {
  return [...findings].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

export async function runDoctor(cli: Cli): Promise<number> {
  const given = cli.paths.length > 0 ? cli.paths.map(expandHome) : [process.cwd()];
  const roots = await withDocumentRoots(given);
  const standard = await standardVersion();

  let failing = 0;
  let advisory = 0;
  for (const root of roots) {
    const config = await loadConfig(cli, root);
    const report = await runDoctorOn(root, { standardVersion: standard, config });
    printReport(root, report);
    const fixed = await fixIfAsked(cli, root, report.findings);
    failing += report.findings.filter((f) => !f.advisory).length - fixed;
    advisory += report.findings.filter((f) => f.advisory).length;
  }

  console.log(`\n${summary(failing, advisory)}`);
  return failing === 0 ? 0 : 1;
}

function summary(failing: number, advisory: number): string {
  const tail = advisory > 0 ? `, ${advisory} advisory` : '';
  if (failing === 0 && advisory === 0) return 'doctor: no findings.';
  if (failing === 0) return `doctor: nothing failing; ${advisory} advisory finding(s).`;
  return `doctor: ${failing} finding(s)${tail}.`;
}

type Fix = { file: PlannedFile; clears: Finding[] };

async function fixIfAsked(cli: Cli, root: string, findings: Finding[]): Promise<number> {
  const fixable = findings.filter((finding) => finding.fixable);
  if (!cli.fix || fixable.length === 0) return 0;

  const fixes = await fixPlan(root, fixable);
  const described = fixes.map(describeFix).join(', ');
  if (cli.dryRun) {
    console.log(`  would fix ${fixable.length} — ${described}, but --dry-run writes nothing`);
    return 0;
  }

  const { written } = await commitPlan(await resolvePlan(fixes.map((fix) => fix.file)));
  const cleared = fixes
    .filter((fix) => written.includes(fix.file.path))
    .reduce((count, fix) => count + fix.clears.length, 0);
  if (cleared === 0) return 0;
  console.log(`  fixed ${cleared} — ${described}`);
  return cleared;
}

async function fixPlan(root: string, fixable: Finding[]): Promise<Fix[]> {
  const ignored = fixable.filter((f) => f.rule === 'ignored');
  const adapted = fixable.filter((f) => f.rule === unstampedAdaptation.id);
  const fixes: Fix[] = [];
  if (ignored.length > 0) {
    fixes.push({ file: ignoreFix(root, await ignoreTarget(root), ignored), clears: ignored });
  }
  const at = { version: await version(), date: today() };
  for (const finding of adapted) {
    const file = adaptationFix(finding.file, await readText(finding.file), at);
    fixes.push({ file, clears: [finding] });
  }
  return fixes;
}

function describeFix(fix: Fix): string {
  const what = fix.file.strategy === 'mark-adapted' ? 'adapted stamp' : 'ignore lines';
  return `${fix.file.path} (${what})`;
}

async function withDocumentRoots(given: string[]): Promise<string[]> {
  const roots: string[] = [];
  for (const root of given) {
    const { docs } = await docRoots(root);
    for (const each of [root, docs]) {
      if (!roots.some((seen) => resolve(seen) === resolve(each))) roots.push(each);
    }
  }
  return roots;
}

function printReport(root: string, report: DoctorReport): void {
  console.log(`\n${root} — ${report.checked} markdown file(s) checked`);
  for (const finding of report.findings) {
    const id = finding.standardId ? ` [${finding.standardId}]` : '';
    const tag = finding.advisory ? ' (advisory)' : '';
    console.log(
      `  ${finding.file}:${finding.line}  ${finding.rule}${id} — ${finding.message}${tag}`,
    );
  }
}
