import { basename, join } from 'node:path';
import { exists, readText } from '../../lib/disk.ts';
import { contractHome } from '../../lib/paths.ts';
import { readGateCommand } from '../../lib/repo-config.ts';
import type { Answers, Finding } from '../../lib/types.ts';
import { wkConfigFile } from './wk-config.ts';

export async function gateAgree(root: string, answers: Answers): Promise<Finding[]> {
  if (answers.landStep !== 'wk') return [];
  const command = (await readGateCommand(root))?.trim() ?? '';
  const file = await wkConfigFile(root);
  if (command === '' || !(await exists(file))) return [];
  const gates = readGates(await readText(file));
  if (gates.length === 0) return [];
  const configFile = join(root, '.personal-config.json');
  const configLine = lineOf(await readText(configFile), '"gateCommand"');
  const steps = scriptSignatures(command);
  const wkWords = gates.flatMap((gate) => gate.signatures);
  return [
    ...gates.flatMap((gate) => wkOnly(gate, steps, file)),
    ...unmatched(steps, wkWords).map((words) =>
      advisory(
        configFile,
        configLine,
        `gateCommand runs \`${words}\`, which no [[gates.run]] in ${contractHome(file)} runs`,
      ),
    ),
  ];
}

type Gate = { name: string; line: number; signatures: string[] };

function wkOnly(gate: Gate, steps: string[], file: string): Finding[] {
  return unmatched(gate.signatures, steps).map((words) =>
    advisory(
      file,
      gate.line,
      `wk gate "${gate.name}" runs \`${words}\`, which gateCommand in .personal-config.json does not`,
    ),
  );
}

function unmatched(mine: string[], theirs: string[]): string[] {
  return [...new Set(mine)].filter(
    (words) => !theirs.some((other) => sameCommand(words, other)),
  );
}

function sameCommand(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return long === short || long.startsWith(`${short} `);
}

function advisory(file: string, line: number, message: string): Finding {
  return {
    rule: 'gate-agree',
    standardId: null,
    file,
    line,
    message,
    fixable: false,
    advisory: true,
  };
}

function lineOf(text: string, needle: string): number {
  const index = text.split('\n').findIndex((line) => line.includes(needle));
  return index === -1 ? 1 : index + 1;
}

function readGates(text: string): Gate[] {
  const state: Reading = { gates: [], current: null, pending: null };
  for (const [index, raw] of text.split('\n').entries()) readLine(state, raw, index + 1);
  return state.gates;
}

type Reading = { gates: Gate[]; current: Gate | null; pending: string | null };

function readLine(state: Reading, raw: string, line: number): void {
  if (state.current && state.pending !== null) {
    state.pending = gatherRun(state.current, `${state.pending}\n${raw}`);
    return;
  }
  const header = /^\s*(\[\[?)\s*([^\]]+?)\s*\]/.exec(raw);
  if (header) {
    state.current = header[1] === '[[' && header[2] === 'gates.run' ? newGate(line) : null;
    if (state.current) state.gates.push(state.current);
  } else if (state.current) state.pending = readKey(state.current, raw);
}

function newGate(line: number): Gate {
  return { name: `line ${line}`, line, signatures: [] };
}

function readKey(gate: Gate, raw: string): string | null {
  const name = /^\s*name\s*=\s*(["'])(.*?)\1/.exec(raw);
  if (name) gate.name = name[2] ?? gate.name;
  const run = /^\s*run\s*=\s*\[(.*)$/.exec(raw);
  return run ? gatherRun(gate, run[1] ?? '') : null;
}

function gatherRun(gate: Gate, text: string): string | null {
  const { items, closed } = scanArray(text);
  if (!closed) return text;
  gate.signatures = signatures(items);
  return null;
}

function scanArray(text: string): { items: string[]; closed: boolean } {
  const items: string[] = [];
  for (let i = 0; i < text.length; ) {
    const ch = text[i];
    if (ch === ']') return { items, closed: true };
    if (ch === '#') i = endOfLine(text, i);
    else if (ch === '"' || ch === "'") {
      const [value, next] = quoted(text, i);
      items.push(value);
      i = next;
    } else i += 1;
  }
  return { items, closed: false };
}

function endOfLine(text: string, from: number): number {
  const end = text.indexOf('\n', from);
  return end === -1 ? text.length : end;
}

function quoted(text: string, start: number): [string, number] {
  const quote = text[start] ?? '';
  if (text.startsWith(quote.repeat(3), start)) return tripleQuoted(text, start);
  let value = '';
  let i = start + 1;
  while (i < text.length && text[i] !== quote) {
    const escaped = quote === '"' && text[i] === '\\' && i + 1 < text.length;
    value += escaped ? escapedChar(text[i + 1] ?? '') : (text[i] ?? '');
    i += escaped ? 2 : 1;
  }
  return [value, i + 1];
}

function escapedChar(ch: string): string {
  return ch === 'n' ? '\n' : ch === 't' ? '\t' : ch;
}

function tripleQuoted(text: string, start: number): [string, number] {
  const triple = (text[start] ?? '').repeat(3);
  const end = text.indexOf(triple, start + 3);
  const close = end === -1 ? text.length : end;
  return [text.slice(start + 3, close), close + 3];
}

const OPERATORS = ['&&', '||', ';', '|', '\n'];

function tokenize(text: string): string[] {
  const tokens: string[] = [];
  let word = '';
  for (let i = 0; i < text.length; ) {
    const gap = gapAt(text, i);
    if (gap === null) {
      const [piece, next] = pieceAt(text, i);
      word += piece;
      i = next;
      continue;
    }
    if (word !== '') tokens.push(word);
    if (gap.op !== null) tokens.push(gap.op);
    word = '';
    i += gap.length;
  }
  if (word !== '') tokens.push(word);
  return tokens;
}

function gapAt(text: string, i: number): { op: string | null; length: number } | null {
  const op = OPERATORS.find((each) => text.startsWith(each, i));
  if (op !== undefined) return { op, length: op.length };
  return /\s/.test(text[i] ?? '') ? { op: null, length: 1 } : null;
}

function pieceAt(text: string, i: number): [string, number] {
  const ch = text[i] ?? '';
  if (ch === '"' || ch === "'") return quoted(text, i);
  if (text.startsWith('$(', i)) {
    const end = closingParen(text, i + 2);
    return [text.slice(i, end + 1), end + 1];
  }
  if (ch === '\\') return [text[i + 1] ?? '', i + 2];
  return [ch, i + 1];
}

function closingParen(text: string, from: number): number {
  let depth = 1;
  for (let i = from; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    if (text[i] === ')') depth -= 1;
    if (depth === 0) return i;
  }
  return text.length;
}

function steps(tokens: string[]): string[][] {
  const result: string[][] = [[]];
  for (const token of tokens) {
    if (OPERATORS.includes(token)) result.push([]);
    else result.at(-1)?.push(token);
  }
  return result.filter((step) => step.length > 0);
}

function scriptSignatures(script: string): string[] {
  return steps(tokenize(script)).flatMap(signatures);
}

function signatures(words: string[]): string[] {
  const nested = words.flatMap(substitutions).flatMap(scriptSignatures);
  return [...new Set([...nested, ...ownSignature(words)])];
}

function substitutions(word: string): string[] {
  const found: string[] = [];
  for (let at = word.indexOf('$('); at !== -1; at = word.indexOf('$(', at + 2)) {
    found.push(word.slice(at + 2, closingParen(word, at + 2)));
  }
  return found;
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const CARRIERS = new Set([
  'env',
  'command',
  'exec',
  'time',
  'nohup',
  '!',
  'if',
  'then',
  'else',
  'elif',
  'while',
  'until',
  'do',
  '{',
  '(',
]);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);
const NOISE = new Set([
  'test',
  '[',
  '[[',
  'printf',
  'echo',
  'true',
  'false',
  ':',
  'cd',
  'exit',
  'set',
  'export',
  'tee',
  'cat',
  'fi',
  'done',
  '}',
  ')',
  'head',
  'tail',
  'grep',
]);

function ownSignature(words: string[]): string[] {
  const rest = unwrap(words);
  const program = basename(rest[0] ?? '');
  if (program === '' || NOISE.has(program)) return [];
  const shellScript = SHELLS.has(program) ? scriptAfterC(rest) : null;
  if (shellScript !== null) return scriptSignatures(shellScript);
  return [[program, ...subcommands(rest.slice(1))].join(' ')];
}

function unwrap(words: string[]): string[] {
  let rest = words;
  while (rest.length > 0) {
    const first = rest[0] ?? '';
    if (ASSIGNMENT.test(first) || first.startsWith('-') || CARRIERS.has(basename(first))) {
      rest = rest.slice(1);
    } else if (basename(first) === 'wk' && rest[1] === 'run' && rest.includes('--')) {
      rest = rest.slice(rest.indexOf('--') + 1);
    } else break;
  }
  return rest;
}

function scriptAfterC(words: string[]): string | null {
  const flag = words.findIndex((word) => /^-[a-z]*c$/.test(word));
  return flag === -1 ? null : (words[flag + 1] ?? null);
}

function subcommands(args: string[]): string[] {
  const end = args.findIndex((arg) => !/^[A-Za-z][\w:-]*$/.test(arg));
  return args.slice(0, end === -1 ? 2 : Math.min(end, 2));
}
