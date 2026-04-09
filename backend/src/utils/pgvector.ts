/**
 * pgvector Helper Utilities
 * 
 * Provides utilities for vector conversion, validation, and manipulation
 * for use with PostgreSQL pgvector extension.
 * 
 * @module pgvector
 */

import { Prisma } from '@prisma/client';

/**
 * Default vector dimensions for OpenAI text-embedding-3-small
 */
export const DEFAULT_DIMENSIONS = 1536;

/**
 * Maximum vector dimensions supported by pgvector
 */
export const MAX_DIMENSIONS = 16000;

/**
 * Converts a number array to PostgreSQL vector string format
 * 
 * @param vector - Array of numbers representing the embedding
 * @returns PostgreSQL vector string format (e.g., '[1.0,2.0,3.0]')
 * @throws Error if vector is invalid
 * 
 * @example
 * ```typescript
 * const pgVector = toSqlVector([0.1, 0.2, 0.3]);
 * // Returns: '[0.1,0.2,0.3]'
 * ```
 */
export function toSqlVector(vector: number[]): string {
  if (!Array.isArray(vector)) {
    throw new Error('Input must be an array of numbers');
  }
  
  if (vector.length === 0) {
    throw new Error('Vector cannot be empty');
  }
  
  if (vector.length > MAX_DIMENSIONS) {
    throw new Error(`Vector dimensions (${vector.length}) exceed maximum (${MAX_DIMENSIONS})`);
  }
  
  // Validate all elements are numbers
  for (let i = 0; i < vector.length; i++) {
    const val = vector[i];
    if (typeof val !== 'number' || isNaN(val) || !isFinite(val)) {
      throw new Error(`Vector element at index ${i} is not a valid number: ${val}`);
    }
  }
  
  return `[${vector.join(',')}]`;
}

/**
 * Parses a PostgreSQL vector string back to number array
 * 
 * @param vectorString - PostgreSQL vector string format
 * @returns Array of numbers
 * @throws Error if string format is invalid
 * 
 * @example
 * ```typescript
 * const vector = fromSqlVector('[0.1,0.2,0.3]');
 * // Returns: [0.1, 0.2, 0.3]
 * ```
 */
export function fromSqlVector(vectorString: string): number[] {
  if (typeof vectorString !== 'string') {
    throw new Error('Input must be a string');
  }
  
  // Remove brackets and whitespace
  const cleaned = vectorString.replace(/[\[\]\s]/g, '');
  
  if (cleaned === '') {
    return [];
  }
  
  const parts = cleaned.split(',');
  const result: number[] = [];
  
  for (const part of parts) {
    const num = parseFloat(part);
    if (isNaN(num)) {
      throw new Error(`Invalid number in vector string: ${part}`);
    }
    result.push(num);
  }
  
  return result;
}

/**
 * Validates vector dimensions against expected count
 * 
 * @param vector - Vector to validate
 * @param expectedDimensions - Expected number of dimensions
 * @throws Error if dimensions don't match
 */
export function validateDimensions(
  vector: number[],
  expectedDimensions: number = DEFAULT_DIMENSIONS
): void {
  if (!Array.isArray(vector)) {
    throw new Error('Vector must be an array');
  }
  
  if (vector.length !== expectedDimensions) {
    throw new Error(
      `Invalid vector dimensions: expected ${expectedDimensions}, got ${vector.length}`
    );
  }
}

/**
 * Normalizes a vector to unit length (L2 norm = 1)
 * Required for cosine similarity calculations when vectors aren't pre-normalized
 * 
 * @param vector - Input vector
 * @returns Normalized vector
 * 
 * @example
 * ```typescript
 * const normalized = normalizeVector([3, 4]);
 * // Returns: [0.6, 0.8] (unit vector)
 * ```
 */
export function normalizeVector(vector: number[]): number[] {
  if (!Array.isArray(vector) || vector.length === 0) {
    throw new Error('Vector must be a non-empty array');
  }
  
  // Calculate L2 norm (magnitude)
  const squaredSum = vector.reduce((sum, val) => sum + val * val, 0);
  const magnitude = Math.sqrt(squaredSum);
  
  if (magnitude === 0) {
    throw new Error('Cannot normalize zero vector');
  }
  
  return vector.map(val => val / magnitude);
}

/**
 * Calculates cosine similarity between two vectors
 * 
 * @param a - First vector
 * @param b - Second vector
 * @returns Cosine similarity (-1 to 1, where 1 is identical)
 * 
 * @example
 * ```typescript
 * const similarity = cosineSimilarity([1, 0], [1, 0]);
 * // Returns: 1 (identical vectors)
 * ```
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new Error(`Vector dimension mismatch: ${a.length} vs ${b.length}`);
  }
  
  let dotProduct = 0;
  let aMagnitude = 0;
  let bMagnitude = 0;
  
  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i];
    aMagnitude += a[i] * a[i];
    bMagnitude += b[i] * b[i];
  }
  
  aMagnitude = Math.sqrt(aMagnitude);
  bMagnitude = Math.sqrt(bMagnitude);
  
  if (aMagnitude === 0 || bMagnitude === 0) {
    throw new Error('Cannot calculate similarity for zero vectors');
  }
  
  return dotProduct / (aMagnitude * bMagnitude);
}

/**
 * Calculates Euclidean distance between two vectors
 * 
 * @param a - First vector
 * @param b - Second vector
 * @returns Euclidean distance (0 is identical)
 */
export function euclideanDistance(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new Error(`Vector dimension mismatch: ${a.length} vs ${b.length}`);
  }
  
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = a[i] - b[i];
    sum += diff * diff;
  }
  
  return Math.sqrt(sum);
}

/**
 * Creates a Prisma raw query parameter for vector insertion
 * 
 * @param vector - Vector array
 * @returns Prisma raw query fragment
 * 
 * @example
 * ```typescript
 * await prisma.$executeRaw`
 *   INSERT INTO "document_embeddings" (id, embedding)
 *   VALUES (${id}, ${vectorToPrisma([0.1, 0.2])})
 * `;
 * ```
 */
export function vectorToPrisma(vector: number[]): Prisma.Sql {
  const vectorString = toSqlVector(vector);
  return Prisma.raw(`'${vectorString}'::vector`);
}

/**
 * Type guard to check if value is a valid vector array
 */
export function isVectorArray(value: unknown): value is number[] {
  if (!Array.isArray(value)) return false;
  if (value.length === 0) return false;
  if (value.length > MAX_DIMENSIONS) return false;
  return value.every(v => typeof v === 'number' && !isNaN(v) && isFinite(v));
}

/**
 * Truncates or pads a vector to match target dimensions
 * 
 * @param vector - Input vector
 * @param targetDimensions - Desired dimensions
 * @returns Resized vector
 */
export function resizeVector(vector: number[], targetDimensions: number): number[] {
  if (vector.length === targetDimensions) {
    return [...vector];
  }
  
  if (vector.length > targetDimensions) {
    // Truncate
    return vector.slice(0, targetDimensions);
  }
  
  // Pad with zeros
  const result = [...vector];
  while (result.length < targetDimensions) {
    result.push(0);
  }
  return result;
}

/**
 * Zero vector of specified dimensions
 * Useful for testing or default values
 */
export function zeroVector(dimensions: number = DEFAULT_DIMENSIONS): number[] {
  return new Array(dimensions).fill(0);
}

/**
 * Random unit vector of specified dimensions
 * Useful for testing similarity search
 */
export function randomUnitVector(dimensions: number = DEFAULT_DIMENSIONS): number[] {
  const vector = Array.from({ length: dimensions }, () => Math.random() * 2 - 1);
  return normalizeVector(vector);
}
