import type { Answers, AnswerValue, WhenSpec } from './types.ts';

export function matchesWhen(spec: WhenSpec | undefined, answers: Answers): boolean {
  if (spec === undefined) return true;
  if ('never' in spec) return false;
  if ('all' in spec) return spec.all.every((inner) => matchesWhen(inner, answers));
  const actual = answers[spec.key];
  return 'is' in spec ? sameAnswer(actual, spec.is) : !sameAnswer(actual, spec.isNot);
}

function sameAnswer(actual: AnswerValue | undefined, expected: AnswerValue): boolean {
  if (Array.isArray(expected) || Array.isArray(actual)) {
    if (!Array.isArray(expected) || !Array.isArray(actual)) return false;
    return actual.length === expected.length && actual.every((v, i) => v === expected[i]);
  }
  return actual === expected;
}
