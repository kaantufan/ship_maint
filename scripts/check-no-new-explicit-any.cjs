#!/usr/bin/env node

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REPOSITORY_ROOT = path.resolve(__dirname, '..');
const SOURCE_ROOTS = ['backend/src/', 'frontend/src/', 'shared/'];
const SOURCE_EXTENSION = /\.tsx?$/;

// Generated code is owned by its generator and cannot be remediated safely here.
const GENERATED_PATHS = /(^|\/)(?:generated|__generated__|dist|coverage)\//;
// Deliberately isolated third-party fixture declarations may mirror external `any`
// contracts. Ordinary *.test.ts files are not exempt.
const TEST_FIXTURE_PATHS = /(^|\/)(?:__fixtures__|fixtures)\//;

function git(args, options = {}) {
    return execFileSync('git', args, {
        cwd: REPOSITORY_ROOT,
        encoding: options.encoding ?? 'utf8',
        stdio: options.stdio ?? ['ignore', 'pipe', 'pipe'],
    });
}

function splitNullDelimited(output) {
    return output.split('\0').filter(Boolean);
}

function isScannedSource(relativePath) {
    return SOURCE_EXTENSION.test(relativePath)
        && SOURCE_ROOTS.some((root) => relativePath.startsWith(root))
        && !GENERATED_PATHS.test(relativePath)
        && !TEST_FIXTURE_PATHS.test(relativePath);
}

function parseArguments(argv) {
    let base;
    for (let index = 0; index < argv.length; index += 1) {
        if (argv[index] === '--base') {
            if (!argv[index + 1]) throw new Error('--base requires a git revision.');
            base = argv[index + 1];
            index += 1;
        } else {
            throw new Error(`Unknown argument: ${argv[index]}`);
        }
    }
    return { base };
}

function compareVersions(left, right) {
    const leftParts = left.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
    const rightParts = right.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
    const length = Math.max(leftParts.length, rightParts.length);
    for (let index = 0; index < length; index += 1) {
        const difference = (leftParts[index] || 0) - (rightParts[index] || 0);
        if (difference !== 0) return difference;
    }
    return 0;
}

function installedTypeScriptCandidates() {
    return ['frontend', 'backend'].flatMap((application) => {
        const modulePath = path.join(REPOSITORY_ROOT, application, 'node_modules/typescript');
        try {
            const packageMetadata = require(path.join(modulePath, 'package.json'));
            return [{ application, modulePath, version: packageMetadata.version }];
        } catch (error) {
            if (error && error.code === 'MODULE_NOT_FOUND') return [];
            throw error;
        }
    });
}

function resolveTypeScript() {
    const candidates = installedTypeScriptCandidates()
        .sort((left, right) => compareVersions(right.version, left.version));
    if (candidates.length > 0) {
        return require(candidates[0].modulePath);
    }
    throw new Error('TypeScript is not installed under frontend/ or backend/. Run npm run install:all first.');
}

function refExists(ref) {
    try {
        git(['rev-parse', '--verify', `${ref}^{commit}`]);
        return true;
    } catch {
        return false;
    }
}

function resolveBase(requestedBase, environment = process.env) {
    if (requestedBase) return requestedBase;
    if (environment.NO_NEW_ANY_BASE) return environment.NO_NEW_ANY_BASE;

    // CI may provide a target branch. Comparing against its merge-base covers
    // every commit in the change set rather than only the checkout's last commit.
    if (environment.GITHUB_BASE_REF) {
        const remoteBase = `origin/${environment.GITHUB_BASE_REF}`;
        if (refExists(remoteBase)) {
            return git(['merge-base', 'HEAD', remoteBase]).trim();
        }
    }

    throw new Error(
        'Comparison base is required. Use --base <revision>, set NO_NEW_ANY_BASE, '
        + 'or run in GitHub Actions with a verified GITHUB_BASE_REF.',
    );
}

function addedLineNumbers(base, relativePath, isUntracked) {
    const absolutePath = path.join(REPOSITORY_ROOT, relativePath);
    if (isUntracked) {
        const lineCount = fs.readFileSync(absolutePath, 'utf8').split('\n').length;
        return new Set(Array.from({ length: lineCount }, (_unused, index) => index + 1));
    }

    const diff = git(['diff', '--unified=0', '--no-color', base, '--', relativePath]);
    const added = new Set();
    for (const line of diff.split('\n')) {
        const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
        if (!match) continue;
        const start = Number(match[1]);
        const count = match[2] === undefined ? 1 : Number(match[2]);
        for (let offset = 0; offset < count; offset += 1) added.add(start + offset);
    }
    return added;
}

function collectChangedSources(base) {
    const tracked = splitNullDelimited(git([
        'diff',
        '--name-only',
        '--diff-filter=ACMR',
        '-z',
        base,
        '--',
    ])).filter(isScannedSource);
    const untracked = splitNullDelimited(git([
        'ls-files',
        '--others',
        '--exclude-standard',
        '-z',
        '--',
    ])).filter(isScannedSource);

    const entries = new Map();
    for (const relativePath of tracked) entries.set(relativePath, { relativePath, isUntracked: false });
    for (const relativePath of untracked) entries.set(relativePath, { relativePath, isUntracked: true });
    return [...entries.values()].sort((left, right) => left.relativePath.localeCompare(right.relativePath));
}

function collectNewExplicitAny(base) {
    git(['rev-parse', '--verify', `${base}^{commit}`]);
    const typeScript = resolveTypeScript();
    const findings = [];

    for (const entry of collectChangedSources(base)) {
        const absolutePath = path.join(REPOSITORY_ROOT, entry.relativePath);
        const sourceText = fs.readFileSync(absolutePath, 'utf8');
        const addedLines = addedLineNumbers(base, entry.relativePath, entry.isUntracked);
        if (addedLines.size === 0) continue;

        const scriptKind = entry.relativePath.endsWith('.tsx')
            ? typeScript.ScriptKind.TSX
            : typeScript.ScriptKind.TS;
        const sourceFile = typeScript.createSourceFile(
            entry.relativePath,
            sourceText,
            typeScript.ScriptTarget.Latest,
            true,
            scriptKind,
        );

        function visit(node) {
            if (node.kind === typeScript.SyntaxKind.AnyKeyword) {
                const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
                const line = position.line + 1;
                if (addedLines.has(line)) {
                    findings.push({
                        file: entry.relativePath,
                        line,
                        column: position.character + 1,
                        text: sourceText.split('\n')[position.line].trim(),
                    });
                }
            }
            typeScript.forEachChild(node, visit);
        }
        visit(sourceFile);
    }

    return findings;
}

if (require.main === module) {
    try {
        const parsed = parseArguments(process.argv.slice(2));
        const base = resolveBase(parsed.base);
        const findings = collectNewExplicitAny(base);
        if (findings.length > 0) {
            console.error(`No-new-explicit-any check failed (${findings.length} new occurrence(s) against ${base}):`);
            for (const item of findings) {
                console.error(`- ${item.file}:${item.line}:${item.column} ${item.text}`);
            }
            process.exitCode = 1;
        } else {
            console.log(`No-new-explicit-any check passed against ${base}.`);
        }
    } catch (error) {
        console.error(`No-new-explicit-any check could not run: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 2;
    }
}

module.exports = {
    collectNewExplicitAny,
    installedTypeScriptCandidates,
    isScannedSource,
    parseArguments,
    resolveBase,
};
