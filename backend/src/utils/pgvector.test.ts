import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_DIMENSIONS,
  MAX_DIMENSIONS,
  cosineSimilarity,
  euclideanDistance,
  fromSqlVector,
  isVectorArray,
  normalizeVector,
  randomUnitVector,
  resizeVector,
  toSqlVector,
  validateDimensions,
  vectorToPrisma,
  zeroVector,
} from './pgvector';

describe('pgvector utilities', () => {
  it('round-trips valid vectors and builds a Prisma vector fragment', () => {
    expect(toSqlVector([0.1, -2, 3])).toBe('[0.1,-2,3]');
    expect(fromSqlVector(' [ 0.1, -2, 3 ] ')).toEqual([0.1, -2, 3]);
    expect(vectorToPrisma([1, 2])).toMatchObject({
      values: [],
      strings: ["'[1,2]'::vector"],
    });
  });

  it.each([
    [null, 'Input must be an array'],
    [[], 'Vector cannot be empty'],
    [[Number.NaN], 'index 0'],
    [[Number.POSITIVE_INFINITY], 'index 0'],
    [['1'], 'index 0'],
  ])('rejects unsafe SQL vector input %#', (value, message) => {
    expect(() => toSqlVector(value as number[])).toThrow(message);
  });

  it('rejects vectors beyond the pgvector maximum', () => {
    expect(() => toSqlVector(new Array(MAX_DIMENSIONS + 1).fill(0))).toThrow('exceed maximum');
  });

  it.each([
    [null, 'Input must be a string'],
    ['[1,nope]', 'Invalid number'],
  ])('rejects malformed SQL vector strings %#', (value, message) => {
    expect(() => fromSqlVector(value as string)).toThrow(message);
  });

  it('supports empty vector syntax', () => {
    expect(fromSqlVector('[]')).toEqual([]);
  });

  it('validates dimensions with explicit and default dimensions', () => {
    expect(() => validateDimensions([1, 2], 2)).not.toThrow();
    expect(() => validateDimensions(null as unknown as number[], 2)).toThrow('must be an array');
    expect(() => validateDimensions([1], 2)).toThrow('expected 2, got 1');
    expect(() => validateDimensions(new Array(DEFAULT_DIMENSIONS).fill(0))).not.toThrow();
  });

  it('normalizes non-zero vectors and rejects invalid/zero vectors', () => {
    expect(normalizeVector([3, 4])).toEqual([0.6, 0.8]);
    expect(() => normalizeVector([])).toThrow('non-empty');
    expect(() => normalizeVector(null as unknown as number[])).toThrow('non-empty');
    expect(() => normalizeVector([0, 0])).toThrow('zero vector');
  });

  it('calculates cosine similarity and rejects mismatched or zero vectors', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBe(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBe(0);
    expect(() => cosineSimilarity([1], [1, 2])).toThrow('dimension mismatch');
    expect(() => cosineSimilarity([0, 0], [1, 0])).toThrow('zero vectors');
    expect(() => cosineSimilarity([1, 0], [0, 0])).toThrow('zero vectors');
  });

  it('calculates Euclidean distance and rejects mismatched vectors', () => {
    expect(euclideanDistance([0, 0], [3, 4])).toBe(5);
    expect(() => euclideanDistance([1], [1, 2])).toThrow('dimension mismatch');
  });

  it.each([
    [[1, 2], true],
    [[], false],
    [null, false],
    [[Number.NaN], false],
    [[Number.POSITIVE_INFINITY], false],
    [['1'], false],
  ])('identifies valid vector arrays %#', (value, expected) => {
    expect(isVectorArray(value)).toBe(expected);
  });

  it('rejects vector arrays beyond the maximum', () => {
    expect(isVectorArray(new Array(MAX_DIMENSIONS + 1).fill(0))).toBe(false);
  });

  it('copies, truncates, and pads resized vectors without mutating input', () => {
    const original = [1, 2];
    expect(resizeVector(original, 2)).toEqual([1, 2]);
    expect(resizeVector(original, 1)).toEqual([1]);
    expect(resizeVector(original, 4)).toEqual([1, 2, 0, 0]);
    expect(original).toEqual([1, 2]);
  });

  it('creates default and explicit zero vectors', () => {
    expect(zeroVector(3)).toEqual([0, 0, 0]);
    expect(zeroVector()).toHaveLength(DEFAULT_DIMENSIONS);
  });

  it('creates a deterministic unit vector from random values', () => {
    vi.spyOn(Math, 'random').mockReturnValueOnce(1).mockReturnValueOnce(0.5);
    expect(randomUnitVector(2)).toEqual([1, 0]);
  });
});
