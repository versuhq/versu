import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { parseWithSchema } from '../src/utils/schema.js';

describe('parseWithSchema', () => {
  const schema = z.object({ name: z.string(), count: z.number().default(1) });

  it('returns the parsed value, defaults applied', () => {
    expect(parseWithSchema(schema, { name: 'demo' }, 'Invalid thing:')).toEqual({ name: 'demo', count: 1 });
  });

  it('throws the message followed by each problem and its path', () => {
    expect(() => parseWithSchema(schema, { name: 42 }, 'Invalid thing:')).toThrow(
      /^Invalid thing:\n[\s\S]*name/,
    );
  });

  it('keeps the Zod error as the cause', () => {
    try {
      parseWithSchema(schema, {}, 'Invalid thing:');
      expect.unreachable();
    } catch (error) {
      expect((error as Error).cause).toBeInstanceOf(z.ZodError);
    }
  });
});
