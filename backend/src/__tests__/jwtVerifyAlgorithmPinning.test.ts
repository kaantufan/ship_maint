/**
 * Source-scanning guard: every `jsonwebtoken` verify call in production
 * backend code must pin an explicit, non-`none` algorithm allow-list inline.
 *
 * Without `algorithms`, jsonwebtoken derives the accepted algorithm from the
 * key type, which is the root cause of algorithm-confusion bugs. The scan uses
 * the TypeScript parser (not regexes), so formatting, aliasing of the module
 * import, named `verify` imports and `require()` bindings are all covered.
 */
import fs from 'fs';
import path from 'path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC_ROOT = path.resolve(__dirname, '..');
const ALGORITHM_PATTERN = /^(HS|RS|ES|PS)(256|384|512)$/;

interface Finding {
    file: string;
    line: number;
    problem: string;
}

interface ScanResult {
    verifyCalls: number;
    findings: Finding[];
}

function isProductionSource(filePath: string): boolean {
    const relative = path.relative(SRC_ROOT, filePath).split(path.sep);
    const base = relative[relative.length - 1];
    return base.endsWith('.ts')
        && !base.endsWith('.d.ts')
        && !base.endsWith('.test.ts')
        && !base.endsWith('.spec.ts')
        && !relative.includes('__tests__')
        && !relative.includes('__mocks__');
}

function listSourceFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name === 'node_modules') continue;
            out.push(...listSourceFiles(full));
        } else if (isProductionSource(full)) {
            out.push(full);
        }
    }
    return out;
}

function isJsonwebtokenRequire(node: ts.Node | undefined): boolean {
    return !!node
        && ts.isCallExpression(node)
        && ts.isIdentifier(node.expression)
        && node.expression.text === 'require'
        && node.arguments.length === 1
        && ts.isStringLiteralLike(node.arguments[0])
        && node.arguments[0].text === 'jsonwebtoken';
}

function propertyName(name: ts.PropertyName): string | null {
    if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
    return null;
}

function checkOptions(arg: ts.Expression | undefined): string | null {
    if (!arg) return 'missing options argument with `algorithms`';
    if (!ts.isObjectLiteralExpression(arg)) {
        return 'options must be an inline object literal so the algorithm allow-list is auditable';
    }
    const prop = arg.properties.find((candidate) => (
        ts.isPropertyAssignment(candidate)
        && propertyName(candidate.name) === 'algorithms'
    )) as ts.PropertyAssignment | undefined;
    if (!prop) return 'options object has no `algorithms` property';
    if (!ts.isArrayLiteralExpression(prop.initializer) || prop.initializer.elements.length === 0) {
        return '`algorithms` must be a non-empty inline array literal';
    }
    for (const element of prop.initializer.elements) {
        if (!ts.isStringLiteralLike(element)) return '`algorithms` entries must be string literals';
        if (!ALGORITHM_PATTERN.test(element.text)) {
            return `\`algorithms\` contains disallowed value "${element.text}"`;
        }
    }
    return null;
}

function scanSource(fileName: string, text: string): ScanResult {
    const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const moduleBindings = new Set<string>();
    const verifyBindings = new Set<string>();
    const findings: Finding[] = [];
    let verifyCalls = 0;

    const report = (node: ts.Node, problem: string) => {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
        findings.push({ file: fileName, line: line + 1, problem });
    };

    const collectBindings = (node: ts.Node) => {
        if (
            ts.isImportDeclaration(node)
            && ts.isStringLiteral(node.moduleSpecifier)
            && node.moduleSpecifier.text === 'jsonwebtoken'
            && node.importClause
        ) {
            const clause = node.importClause;
            if (clause.name) moduleBindings.add(clause.name.text);
            const bindings = clause.namedBindings;
            if (bindings && ts.isNamespaceImport(bindings)) moduleBindings.add(bindings.name.text);
            if (bindings && ts.isNamedImports(bindings)) {
                for (const element of bindings.elements) {
                    const imported = (element.propertyName ?? element.name).text;
                    if (imported === 'verify') verifyBindings.add(element.name.text);
                    if (imported === 'default') moduleBindings.add(element.name.text);
                }
            }
        }
        if (
            ts.isImportEqualsDeclaration(node)
            && ts.isExternalModuleReference(node.moduleReference)
            && ts.isStringLiteral(node.moduleReference.expression)
            && node.moduleReference.expression.text === 'jsonwebtoken'
        ) {
            moduleBindings.add(node.name.text);
        }
        if (ts.isVariableDeclaration(node) && isJsonwebtokenRequire(node.initializer)) {
            if (ts.isIdentifier(node.name)) moduleBindings.add(node.name.text);
            if (ts.isObjectBindingPattern(node.name)) {
                for (const element of node.name.elements) {
                    const imported = element.propertyName && ts.isIdentifier(element.propertyName)
                        ? element.propertyName.text
                        : ts.isIdentifier(element.name) ? element.name.text : null;
                    if (imported === 'verify' && ts.isIdentifier(element.name)) {
                        verifyBindings.add(element.name.text);
                    }
                }
            }
        }
        ts.forEachChild(node, collectBindings);
    };
    collectBindings(source);

    const isModuleVerifyAccess = (node: ts.Node): boolean => {
        if (ts.isPropertyAccessExpression(node)) {
            return ts.isIdentifier(node.expression)
                && moduleBindings.has(node.expression.text)
                && node.name.text === 'verify';
        }
        if (ts.isElementAccessExpression(node)) {
            return ts.isIdentifier(node.expression)
                && moduleBindings.has(node.expression.text)
                && ts.isStringLiteralLike(node.argumentExpression)
                && node.argumentExpression.text === 'verify';
        }
        return false;
    };

    const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node)) {
            const callee = node.expression;
            const isVerifyCall = isModuleVerifyAccess(callee)
                || (ts.isIdentifier(callee) && verifyBindings.has(callee.text));
            if (isVerifyCall) {
                verifyCalls += 1;
                const problem = checkOptions(node.arguments[2]);
                if (problem) report(node, problem);
                // Arguments may contain nested calls; the callee itself is done.
                node.arguments.forEach(visit);
                return;
            }
        }
        // Any other use of `jwt.verify` (aliasing, passing it as a callback,
        // `.call/.apply`) would escape this scan, so it is rejected outright.
        if (isModuleVerifyAccess(node)) {
            report(node, 'jsonwebtoken verify must be called directly, not aliased or passed around');
            return;
        }
        if (
            ts.isIdentifier(node)
            && verifyBindings.has(node.text)
            && !(ts.isImportSpecifier(node.parent) || ts.isBindingElement(node.parent))
            && !(ts.isCallExpression(node.parent) && node.parent.expression === node)
        ) {
            report(node, 'imported jsonwebtoken verify must be called directly, not aliased or passed around');
        }
        ts.forEachChild(node, visit);
    };
    visit(source);

    return { verifyCalls, findings };
}

describe('jsonwebtoken verify algorithm pinning (N-8)', () => {
    describe('scanner self-test', () => {
        it('accepts a pinned default-import call regardless of formatting', () => {
            const result = scanSource('ok.ts', [
                "import jwt from 'jsonwebtoken';",
                'const a = jwt.verify(t, s, {',
                "    algorithms: ['HS256'], issuer: 'x',",
                '});',
            ].join('\n'));
            expect(result).toEqual({ verifyCalls: 1, findings: [] });
        });

        it.each([
            ["import jwt from 'jsonwebtoken';\njwt.verify(t, s);", 'missing options'],
            ["import jwt from 'jsonwebtoken';\njwt.verify(t, s, { issuer: 'x' });", 'no `algorithms`'],
            ["import jwt from 'jsonwebtoken';\njwt.verify(t, s, opts);", 'inline object literal'],
            ["import jwt from 'jsonwebtoken';\njwt.verify(t, s, { algorithms: [] });", 'non-empty'],
            ["import jwt from 'jsonwebtoken';\njwt.verify(t, s, { algorithms: ['none'] });", 'disallowed value'],
            ["import jwt from 'jsonwebtoken';\njwt.verify(t, s, { algorithms: ALGS });", 'non-empty inline array'],
            ["import * as token from 'jsonwebtoken';\ntoken.verify(t, s);", 'missing options'],
            ["import { verify as check } from 'jsonwebtoken';\ncheck(t, s, {});", 'no `algorithms`'],
            ["const jwt = require('jsonwebtoken');\njwt['verify'](t, s);", 'missing options'],
            ["const { verify } = require('jsonwebtoken');\nverify(t, s, (e, p) => p);", 'inline object literal'],
            ["import jwt from 'jsonwebtoken';\nconst v = jwt.verify;\nv(t, s);", 'not aliased'],
            ["import { verify } from 'jsonwebtoken';\nrun(verify);", 'not aliased'],
        ])('rejects %j', (code, expected) => {
            const result = scanSource('bad.ts', code);
            expect(result.findings).toHaveLength(1);
            expect(result.findings[0].problem).toContain(expected);
        });

        it('ignores verify methods that do not come from jsonwebtoken', () => {
            const result = scanSource('other.ts', [
                "import crypto from 'crypto';",
                'crypto.verify(null, data, key, sig);',
                'cursorCodec.verify(cursor, {});',
            ].join('\n'));
            expect(result).toEqual({ verifyCalls: 0, findings: [] });
        });
    });

    it('every jsonwebtoken verify call in backend/src pins algorithms', () => {
        const files = listSourceFiles(SRC_ROOT);
        expect(files.length).toBeGreaterThan(100);

        let verifyCalls = 0;
        const findings: Finding[] = [];
        for (const file of files) {
            const text = fs.readFileSync(file, 'utf8');
            if (!text.includes('jsonwebtoken')) continue;
            const result = scanSource(path.relative(SRC_ROOT, file), text);
            verifyCalls += result.verifyCalls;
            findings.push(...result.findings);
        }

        // Guards against the scan silently matching nothing (e.g. a refactor
        // to a different import shape). Known call sites: tenant auth
        // middleware, logout, set-password, socket auth, admin auth, admin MFA,
        // invitation routing, mobile tokens, release load profile.
        expect(verifyCalls).toBeGreaterThanOrEqual(9);
        expect(findings.map((f) => `${f.file}:${f.line} ${f.problem}`)).toEqual([]);
    });
});
