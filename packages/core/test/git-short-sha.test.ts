import { describe, it, expect } from 'vitest';
import { getShortSha, SHORT_SHA_LENGTH } from '../src/git/index.js';

describe('getShortSha', () => {
  it('keeps the first 7 characters of a full SHA', () => {
    expect(getShortSha('92af4c1d0e5b7a3f4c2e1d0b9a8f7e6d5c4b3a21')).toBe('92af4c1');
    expect(SHORT_SHA_LENGTH).toBe(7);
  });

  it('leaves an already short value unchanged', () => {
    expect(getShortSha('92af4')).toBe('92af4');
  });
});
