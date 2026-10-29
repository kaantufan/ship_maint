export interface DifferentialSeed {
  schema: string;
  input: unknown;
  exhaustive?: boolean;
}

export interface DifferentialCase {
  schema: string;
  label: string;
  input: unknown;
}

export interface DifferentialVerdicts {
  cases: number;
  verdicts: string;
  outputs: Record<string, string>;
}

export interface SafeParseable {
  safeParse(input: unknown): { success: true; data: unknown } | { success: false };
}

export function encodeValue(value: unknown): unknown;
export function decodeValue(value: unknown): unknown;
export function digest(value: unknown): string;
export function buildCases(seeds: readonly DifferentialSeed[], options?: { sampledPerSeed?: number }): DifferentialCase[];
export function computeVerdicts(
  cases: readonly DifferentialCase[],
  resolveSchema: (name: string) => SafeParseable,
): DifferentialVerdicts;
export function schemaResolver(schemas: Record<string, unknown>): (name: string) => SafeParseable;
