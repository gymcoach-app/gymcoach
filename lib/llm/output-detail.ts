import type { ZodIssue } from 'zod';
import type { LlmErrorDetail } from './types';

// Field and rule of a structured answer that failed validation (issue #601),
// so the self-hoster sees which value the model got wrong ("restSec", "min:15")
// instead of a bare 502. Built from the schema's own names and limits only:
// the model's text never goes into it.

function limit(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'bigint') return value.toString();
  return null;
}

// Short rule name of one Zod issue: "min:15", "max:600", "type:number",
// "required", "enum", "integer", or the issue code.
export function ruleOfIssue(issue: ZodIssue): string {
  switch (issue.code) {
    case 'too_small': {
      const min = limit(issue.minimum);
      return min ? `min:${min}` : 'too_small';
    }
    case 'too_big': {
      const max = limit(issue.maximum);
      return max ? `max:${max}` : 'too_big';
    }
    case 'invalid_type':
      if (issue.received === 'undefined') return 'required';
      if (issue.expected === 'integer') return 'integer';
      return `type:${issue.expected}`;
    case 'invalid_enum_value':
      return 'enum';
    default:
      return issue.code;
  }
}

// Detail of the first issue: its path joined with dots
// ("workouts.0.exercises.2.restSec") and its rule. The path may be empty when
// the whole value is wrong (not an object).
export function detailOfIssue(issue: ZodIssue | undefined): LlmErrorDetail {
  if (!issue) return { rule: 'invalid' };
  const field = issue.path.map(String).join('.');
  return { ...(field ? { field } : {}), rule: ruleOfIssue(issue) };
}
