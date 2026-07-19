import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { queryRaw, logger } = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  logger: { error: vi.fn() },
}));

vi.mock('../../config/logger', () => ({ default: logger }));

import {
  forecastCosts,
  type CostForecastDatabase,
} from './costForecast';

const db = { $queryRaw: queryRaw } as unknown as CostForecastDatabase;

function queryContract(call: unknown[]): { sql: string; values: unknown[] } {
  const [strings, ...values] = call as [TemplateStringsArray, ...unknown[]];
  return { sql: Array.from(strings).join('$PARAM'), values };
}

function isModuleSpecifier(node: ts.Expression): node is ts.StringLiteralLike {
  return ts.isStringLiteralLike(node);
}

function normaliseModuleSpecifier(specifier: string): string {
  return specifier.replace(/\\/g, '/').replace(/\.(?:[cm]?[jt]sx?)$/, '');
}

function isModulePath(specifier: string, path: string): boolean {
  const normalised = normaliseModuleSpecifier(specifier);
  return normalised === path || normalised.endsWith(`/${path}`);
}

function isExpectedTenantTypeImport(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause;
  if (!clause?.isTypeOnly || clause.name || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) {
    return false;
  }

  const [tenantPrismaClient] = clause.namedBindings.elements;
  return clause.namedBindings.elements.length === 1
    && tenantPrismaClient.name.text === 'TenantPrismaClient'
    && (tenantPrismaClient.propertyName?.text ?? tenantPrismaClient.name.text) === 'TenantPrismaClient';
}

function validateCostForecastSource(source: string): string[] {
  const issues: string[] = [];
  const sourceFile = ts.createSourceFile('costForecast.ts', source, ts.ScriptTarget.Latest, true);

  const recordForbiddenModule = (specifier: string, kind: string): void => {
    if (isModulePath(specifier, 'config/database')) {
      issues.push(`global database ${kind}: ${specifier}`);
    }
    if (specifier === '@prisma/client' || specifier.startsWith('@prisma/client/')) {
      issues.push(`Prisma client ${kind}: ${specifier}`);
    }
  };

  const recordRuntimeTenantPrisma = (specifier: string, kind: string): void => {
    if (isModulePath(specifier, 'config/tenantPrisma')) {
      issues.push(`tenant Prisma runtime ${kind}: ${specifier}`);
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && isModuleSpecifier(node.moduleSpecifier)) {
      const specifier = node.moduleSpecifier.text;
      recordForbiddenModule(specifier, 'import');
      if (isModulePath(specifier, 'config/tenantPrisma') && !isExpectedTenantTypeImport(node)) {
        issues.push(`tenant Prisma import must be import type TenantPrismaClient: ${specifier}`);
      }
    }

    if (ts.isImportEqualsDeclaration(node)
      && ts.isExternalModuleReference(node.moduleReference)
      && node.moduleReference.expression
      && isModuleSpecifier(node.moduleReference.expression)) {
      recordForbiddenModule(node.moduleReference.expression.text, 'import equals');
      recordRuntimeTenantPrisma(node.moduleReference.expression.text, 'import equals');
    }

    if (ts.isCallExpression(node)) {
      const [firstArgument] = node.arguments;
      if (firstArgument && isModuleSpecifier(firstArgument)) {
        if (ts.isIdentifier(node.expression) && node.expression.text === 'require') {
          recordForbiddenModule(firstArgument.text, 'require');
          recordRuntimeTenantPrisma(firstArgument.text, 'require');
        }
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          recordForbiddenModule(firstArgument.text, 'dynamic import');
          recordRuntimeTenantPrisma(firstArgument.text, 'dynamic import');
        }
      }
    }

    if (ts.isNewExpression(node)
      && ((ts.isIdentifier(node.expression) && node.expression.text === 'PrismaClient')
        || (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'PrismaClient'))) {
      issues.push('PrismaClient construction');
    }

    if (ts.isIdentifier(node) && node.text === 'getTenantPrisma') {
      issues.push('forbidden executable identifier: getTenantPrisma');
    }

    if (ts.isIdentifier(node) && node.text === 'prisma') {
      const isPropertyName = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;
      if (!isPropertyName) {
        issues.push('forbidden executable identifier: prisma');
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);

  const forecast = sourceFile.statements.find(
    (statement): statement is ts.FunctionDeclaration => ts.isFunctionDeclaration(statement)
      && statement.name?.text === 'forecastCosts',
  );
  if (!forecast || forecast.parameters[0]?.name.getText(sourceFile) !== 'db') {
    issues.push('forecastCosts must receive db as its first parameter');
  }

  return issues;
}

describe('forecastCosts SQL contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryRaw.mockResolvedValue([]);
  });

  it('uses the baseline camelCase columns and mandatory tenant/facility predicates', async () => {
    const result = await forecastCosts(db, 'company-a', 'facility-a', 3);

    expect(result).toMatchObject({ prediction: null, isSufficient: false });
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);

    const { sql, values } = queryContract(queryRaw.mock.calls[0]);
    expect(sql).toContain('DATE_TRUNC(\'month\', "completedDate")');
    expect(sql).toContain('SUM(COALESCE("totalCost", 0))');
    expect(sql).toContain('FROM work_orders');
    expect(sql).toMatch(/WHERE\s+"companyId"\s*=\s*\$PARAM/);
    expect(sql).toMatch(/AND\s+"facilityId"\s*=\s*\$PARAM/);
    expect(sql).toContain('AND "deletedAt" IS NULL');
    expect(sql).not.toMatch(/\b(?:company_id|facility_id|completed_date|total_cost)\b/);
    expect(values).toEqual(['company-a', 'facility-a']);
  });

  it('rethrows unexpected database failures instead of disguising them as insufficient data', async () => {
    const databaseError = new Error('column contract failure');
    queryRaw.mockRejectedValue(databaseError);

    await expect(forecastCosts(db, 'company-a', 'facility-a', 3)).rejects.toBe(databaseError);
    expect(logger.error).toHaveBeenCalledWith(
      'Cost forecast error',
      expect.objectContaining({ error: databaseError, companyId: 'company-a', facilityId: 'facility-a' })
    );
  });

  it('allows only a type-only tenant client import and no global Prisma escape hatch', () => {
    const source = readFileSync(resolve(__dirname, 'costForecast.ts'), 'utf8');

    expect(validateCostForecastSource(source)).toEqual([]);
  });

  it.each([
    ['static global database import', "import { prisma } from '../../config/database';", ['global database import']],
    ['aliased global database import', "import { prisma as db } from '@/config/database';", ['global database import']],
    ['require global database import', "const db = require('../../config/database');", ['global database require']],
    ['dynamic global database import', "async function load() { return import('../../config/database'); }", ['global database dynamic import']],
    ['global database JavaScript import', "import { prisma } from '../../../config/database.js';", ['global database import']],
    ['Prisma client construction', "import { PrismaClient } from '@prisma/client'; new PrismaClient();", ['Prisma client import', 'PrismaClient construction']],
    ['tenant client construction', 'getTenantPrisma(companyId);', ['forbidden executable identifier: getTenantPrisma']],
    ['tenant client property access', 'tenant.getTenantPrisma(companyId);', ['forbidden executable identifier: getTenantPrisma']],
    ['global Prisma identifier', 'prisma.$queryRaw`SELECT 1`;', ['forbidden executable identifier: prisma']],
    ['runtime tenant Prisma import', "import { TenantPrismaClient } from '../../config/tenantPrisma';", ['tenant Prisma import must be import type TenantPrismaClient']],
    ['runtime tenant Prisma require', "const tenant = require('../../config/tenantPrisma');", ['tenant Prisma runtime require']],
  ])('rejects %s', (_name, fixture, expectedIssues) => {
    expect(validateCostForecastSource(fixture)).toEqual(expect.arrayContaining(
      expectedIssues.map((issue) => expect.stringContaining(issue)),
    ));
  });
});
