import { z } from 'zod';

/**
 * Plain-language validation messages. The API returns the first validation message to the person
 * using the app (middleware/validate.ts), and zod 4's built-in wording is written for developers
 * ("Invalid input: expected string, received undefined") and never names the field.
 *
 * Applies only where a schema did not set its own message; a message written in a schema always wins.
 * Imported once, for its side effect, by middleware/validate.ts.
 */

/** "contactEmail" → "Contact email"; nested paths use the innermost named field. */
export function fieldLabel(path: readonly PropertyKey[] | undefined): string {
  const key = [...(path ?? [])].reverse().find((p): p is string => typeof p === 'string');
  if (!key) return 'This value';
  const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const TYPE_WORD: Record<string, string> = {
  string: 'text',
  number: 'a number',
  int: 'a whole number',
  boolean: 'true or false',
  array: 'a list',
  object: 'an object',
  date: 'a valid date',
};

const FORMAT_WORD: Record<string, string> = {
  email: 'a valid email address',
  url: 'a valid web address (https://…)',
  uuid: 'a valid id',
  guid: 'a valid id',
  datetime: 'a valid date and time',
  date: 'a valid date',
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

type Issue = {
  code: string;
  path?: PropertyKey[];
  input?: unknown;
  expected?: string;
  origin?: string;
  format?: string;
  minimum?: number | bigint;
  maximum?: number | bigint;
  inclusive?: boolean;
  keys?: string[];
  values?: unknown[];
};

export function friendlyMessage(issue: Issue): string | undefined {
  const field = fieldLabel(issue.path);
  switch (issue.code) {
    case 'invalid_type':
      if (issue.input === undefined) return `${field} is required.`;
      if (issue.expected === 'number' && typeof issue.input === 'number' && Number.isNaN(issue.input)) return `${field} must be a number.`;
      return `${field} must be ${TYPE_WORD[issue.expected ?? ''] ?? `a ${issue.expected}`}.`;
    case 'too_small': {
      const n = Number(issue.minimum);
      if (issue.origin === 'string') return n <= 1 ? `${field} is required.` : `${field} must be at least ${plural(n, 'character', 'characters')}.`;
      if (issue.origin === 'array' || issue.origin === 'set') return `${field} needs at least ${plural(n, 'item', 'items')}.`;
      return `${field} must be ${issue.inclusive === false ? 'more than' : 'at least'} ${n}.`;
    }
    case 'too_big': {
      const n = Number(issue.maximum);
      if (issue.origin === 'string') return `${field} must be at most ${plural(n, 'character', 'characters')}.`;
      if (issue.origin === 'array' || issue.origin === 'set') return `${field} can have at most ${plural(n, 'item', 'items')}.`;
      return `${field} must be ${issue.inclusive === false ? 'less than' : 'at most'} ${n}.`;
    }
    case 'invalid_format':
      return `${field} must be ${FORMAT_WORD[issue.format ?? ''] ?? 'in the expected format'}.`;
    case 'invalid_value':
      return issue.values && issue.values.length <= 8 ? `${field} must be one of: ${issue.values.map(String).join(', ')}.` : `${field} has an unsupported value.`;
    case 'unrecognized_keys':
      return `Unexpected ${issue.keys && issue.keys.length > 1 ? 'fields' : 'field'}: ${(issue.keys ?? []).join(', ')}.`;
    case 'not_multiple_of':
      return `${field} has an unsupported value.`;
    default:
      return undefined; // zod's own wording
  }
}

z.config({ customError: (issue) => friendlyMessage(issue as unknown as Issue) });
