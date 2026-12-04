import { z } from 'zod';

/**
 * Plain-language form messages. Shown under the field, so they do not repeat its name. Applies only
 * where a schema did not set its own message (the schema's message always wins). Loaded once by main.tsx.
 */
type Issue = { code: string; input?: unknown; expected?: string; origin?: string; format?: string; minimum?: number | bigint; maximum?: number | bigint; inclusive?: boolean; values?: unknown[] };

const FORMAT: Record<string, string> = { email: 'Enter a valid email address.', url: 'Enter a full web address (https://…).' };
const s = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function message(issue: Issue): string | undefined {
  switch (issue.code) {
    case 'invalid_type':
      if (issue.input === undefined || issue.input === '') return 'Required.';
      return issue.expected === 'number' ? 'Enter a number.' : 'Enter a valid value.';
    case 'too_small': {
      const n = Number(issue.minimum);
      if (issue.origin === 'string') return n <= 1 ? 'Required.' : `Use at least ${s(n, 'character')}.`;
      if (issue.origin === 'array') return `Choose at least ${n}.`;
      return `Must be ${issue.inclusive === false ? 'more than' : 'at least'} ${n}.`;
    }
    case 'too_big': {
      const n = Number(issue.maximum);
      if (issue.origin === 'string') return `Use at most ${s(n, 'character')}.`;
      if (issue.origin === 'array') return `Choose at most ${n}.`;
      return `Must be ${issue.inclusive === false ? 'less than' : 'at most'} ${n}.`;
    }
    case 'invalid_format':
      return FORMAT[issue.format ?? ''] ?? 'Check the format.';
    case 'invalid_value':
      return 'Choose one of the options.';
    default:
      return undefined;
  }
}

z.config({ customError: (issue) => message(issue as unknown as Issue) });
