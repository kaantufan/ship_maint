import { describe, expect, it } from 'vitest';
import { parsePositiveInteger } from './queryParams';

describe('parsePositiveInteger', () => {
  it.each([undefined, '', 'abc', '0', '-5', '1.5', '1e3', ['2']])('falls back for %j', (value) => {
    expect(parsePositiveInteger(value, 20, 100)).toBe(20);
  });

  it('keeps valid values and caps large ones', () => {
    expect(parsePositiveInteger('7', 20, 100)).toBe(7);
    expect(parsePositiveInteger('100000', 20, 100)).toBe(100);
  });
});
