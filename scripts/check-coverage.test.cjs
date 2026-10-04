'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { afterEach, test } = require('node:test');

const checker = path.resolve(__dirname, 'check-coverage.cjs');
const temporaryDirectories = [];

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

function write(root, relativePath, contents) {
    const target = path.join(root, relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
}

function git(root, ...args) {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
}

function commit(root, message) {
    git(root, 'add', '.');
    git(
        root,
        '-c',
        'user.name=Coverage Gate Test',
        '-c',
        'user.email=coverage-gate@example.invalid',
        'commit',
        '-qm',
        message,
    );
    return git(root, 'rev-parse', 'HEAD');
}

function fixture({ lineBaseline = 100, coverageExemptPaths = [] } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-coverage-gate-'));
    temporaryDirectories.push(root);
    git(root, 'init', '-q');

    write(root, 'backend/src/math.ts', 'export const existing = () => 1;\n');

    const config = {
        version: 1,
        roundingDecimals: 2,
        minimumLongTermTarget: 80,
        projects: {
            backend: {
                root: 'backend',
                sourceRoot: 'backend/src',
                lcov: 'backend/coverage/lcov.info',
                extensions: ['.ts'],
                excludedSource: [
                    {
                        regex: '\\.(?:test|spec)\\.ts$',
                        reason: 'test source',
                    },
                ],
                newSourceFilesMustAppearInLcov: true,
                ratchetMetrics: ['lines'],
                baseline: { lines: lineBaseline, functions: 100, branches: 100 },
                target: { lines: 80, functions: 80, branches: 80 },
                patch: {
                    lines: 80,
                    newFiles: 90,
                    changedFiles: { minimumInstrumentedLines: 10, lines: 70 },
                    critical: [],
                },
            },
        },
        changePolicy: {
            failOnUnclassifiedExecutablePaths: true,
            executableExtensions: ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'],
            antiGaming: {
                scanRoots: ['backend/src'],
                extensions: ['.ts'],
                testFileRegex: '\\.(?:test|spec)\\.ts$',
            },
            coverageExemptPaths,
        },
    };
    write(root, 'coverage-governance.json', `${JSON.stringify(config, null, 2)}\n`);
    const base = commit(root, 'base');
    return { root, base };
}

function writeLcov(root, { addedHits = 1 } = {}) {
    write(
        root,
        'backend/coverage/lcov.info',
        [
            'TN:',
            'SF:src/math.ts',
            'FN:1,existing',
            'FN:2,added',
            'FNDA:1,existing',
            `FNDA:${addedHits},added`,
            'FNF:2',
            `FNH:${addedHits > 0 ? 2 : 1}`,
            'DA:1,1',
            `DA:2,${addedHits}`,
            'LF:2',
            `LH:${addedHits > 0 ? 2 : 1}`,
            'end_of_record',
            '',
        ].join('\n'),
    );
}

function runChecker(root, base, head, extra = []) {
    return spawnSync(
        process.execPath,
        [checker, '--repo', root, '--base', base, '--head', head, '--project', 'backend', ...extra],
        { cwd: root, encoding: 'utf8' },
    );
}

test('CLI passes an unchanged global ratchet and fully covered patch', () => {
    const { root, base } = fixture();
    write(
        root,
        'backend/src/math.ts',
        'export const existing = () => 1;\nexport const added = () => 2;\n',
    );
    const head = commit(root, 'covered change');
    writeLcov(root);

    const result = runChecker(root, base, head);

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /changed lines: 1\/1 \(100%; minimum 80%\)/);
    assert.match(result.stdout, /Coverage gate: PASS/);
});

test('CLI blocks changed-line regression', () => {
    const { root, base } = fixture();
    write(
        root,
        'backend/src/math.ts',
        'export const existing = () => 1;\nexport const added = () => 2;\n',
    );
    const head = commit(root, 'uncovered change');
    writeLcov(root, { addedHits: 0 });

    const result = runChecker(root, base, head);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /changed-line coverage is 0% \(0\/1\); minimum is 80%/);
    assert.match(result.stderr, /lines coverage regressed/);
});

test('CLI reports function debt without treating unstable V8 totals as a global blocker', () => {
    const { root, base } = fixture();
    write(
        root,
        'backend/src/math.ts',
        'export const existing = () => 1;\nexport const added = () => 2;\n',
    );
    const head = commit(root, 'covered line with newly observed function');
    write(
        root,
        'backend/coverage/lcov.info',
        [
            'TN:',
            'SF:src/math.ts',
            'FN:1,existing',
            'FN:2,added',
            'FNDA:1,existing',
            'FNDA:0,added',
            'DA:1,1',
            'DA:2,1',
            'end_of_record',
            '',
        ].join('\n'),
    );

    const result = runChecker(root, base, head);

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /functions: 1\/2 \(50%; observed reference 100%; non-blocking\)/);
});

test('CLI blocks newly focused tests and coverage-ignore directives', () => {
    const { root, base } = fixture();
    write(
        root,
        'backend/src/math.ts',
        'export const existing = () => 1;\nexport const added = () => 2;\n',
    );
    write(
        root,
        'backend/src/math.test.ts',
        'test.only(\'focused\', () => {});\ndescribe.skipIf(true)(\'masked\', () => {});\n/* c8 ignore next */\n',
    );
    const head = commit(root, 'coverage gaming');
    writeLcov(root);

    const result = runChecker(root, base, head);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /focused-or-skipped-test added at backend\/src\/math\.test\.ts:1/);
    assert.match(result.stderr, /focused-or-skipped-test added at backend\/src\/math\.test\.ts:2/);
    assert.match(result.stderr, /coverage-ignore added at backend\/src\/math\.test\.ts:3/);
});

test('CLI ignores skip-like CSS selectors in browser tests', () => {
    const { root, base } = fixture();
    write(
        root,
        'backend/src/math.ts',
        'export const existing = () => 1;\nexport const added = () => 2;\n',
    );
    write(
        root,
        'backend/src/math.test.ts',
        "await expect(page.locator('.skip-link')).toHaveAttribute('href', '#main-content');\n",
    );
    const head = commit(root, 'browser selector');
    writeLcov(root);

    const result = runChecker(root, base, head);

    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Coverage gate: PASS/);
});

test('CLI blocks changed production source absent from LCOV', () => {
    const { root, base } = fixture();
    write(root, 'backend/src/unreported.ts', 'export const hidden = () => 42;\n');
    const head = commit(root, 'unreported source');
    write(
        root,
        'backend/coverage/lcov.info',
        ['TN:', 'SF:src/math.ts', 'FN:1,existing', 'FNDA:1,existing', 'DA:1,1', 'end_of_record', ''].join(
            '\n',
        ),
    );

    const result = runChecker(root, base, head);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /changed production source missing from LCOV: backend\/src\/unreported\.ts/);
});

test('CLI enforces the stricter per-file threshold for new production source', () => {
    const { root, base } = fixture({ lineBaseline: 0 });
    write(
        root,
        'backend/src/new-module.ts',
        Array.from({ length: 10 }, (_, index) => `export const value${index} = ${index};`).join('\n') +
            '\n',
    );
    const head = commit(root, 'new source below new-file threshold');
    write(
        root,
        'backend/coverage/lcov.info',
        [
            'TN:',
            'SF:src/math.ts',
            'FN:1,existing',
            'FNDA:1,existing',
            'DA:1,1',
            'end_of_record',
            'TN:',
            'SF:src/new-module.ts',
            'FN:1,newModule',
            'FNDA:1,newModule',
            ...Array.from({ length: 10 }, (_, index) => `DA:${index + 1},${index < 8 ? 1 : 0}`),
            'end_of_record',
            '',
        ].join('\n'),
    );

    const result = runChecker(root, base, head);

    assert.equal(result.status, 1, result.stdout);
    assert.match(
        result.stderr,
        /new production file coverage is 80% \(8\/10\) in backend\/src\/new-module\.ts; minimum is 90%/,
    );
    assert.doesNotMatch(result.stderr, /changed-line coverage is/);
});

test('CLI rejects mutable refs instead of silently diffing a branch', () => {
    const { root } = fixture();
    const head = git(root, 'rev-parse', 'HEAD');
    write(
        root,
        'backend/coverage/lcov.info',
        ['TN:', 'SF:src/math.ts', 'FN:1,existing', 'FNDA:1,existing', 'DA:1,1', 'end_of_record', ''].join(
            '\n',
        ),
    );

    const result = runChecker(root, 'main', head);

    assert.equal(result.status, 2, result.stdout);
    assert.match(result.stderr, /base must be a non-zero, full immutable Git object ID/);
});

test('CLI blocks executable additions outside declared coverage or exemption scopes', () => {
    const { root, base } = fixture();
    write(root, 'rogue.ts', 'export const ungoverned = true;\n');
    const head = commit(root, 'unclassified executable');
    write(
        root,
        'backend/coverage/lcov.info',
        ['TN:', 'SF:src/math.ts', 'FN:1,existing', 'FNDA:1,existing', 'DA:1,1', 'end_of_record', ''].join(
            '\n',
        ),
    );

    const result = runChecker(root, base, head);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /unclassified executable path is outside coverage policy: rogue\.ts/);
});

test('CLI prevents lowering an established line baseline in the same change', () => {
    const { root, base } = fixture();
    const configPath = path.join(root, 'coverage-governance.json');
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    config.projects.backend.baseline.lines = 0;
    write(root, 'coverage-governance.json', `${JSON.stringify(config, null, 2)}\n`);
    const head = commit(root, 'lower coverage baseline');
    write(
        root,
        'backend/coverage/lcov.info',
        ['TN:', 'SF:src/math.ts', 'FN:1,existing', 'FNDA:1,existing', 'DA:1,1', 'end_of_record', ''].join(
            '\n',
        ),
    );

    const result = runChecker(root, base, head);

    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /backend lines baseline was lowered: 100% -> 0%/);
});


// Approval-base fixtures are synthetic; this does not approve a project policy transition.
const vitestToolingRule = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../coverage-governance.json'), 'utf8'),
).changePolicy.coverageExemptPaths.find((entry) => entry.classification === 'test runner configuration');

function writeExistingLcov(root) {
    write(root, 'backend/coverage/lcov.info',
        ['TN:', 'SF:src/math.ts', 'FN:1,existing', 'FNDA:1,existing', 'DA:1,1', 'end_of_record', ''].join('\n'));
}

test('policy classifies only the exact backend root Vitest configuration path', () => {
    assert.ok(vitestToolingRule);
    const matcher = new RegExp(vitestToolingRule.regex);
    for (const candidate of ['backend/vitest.config.ts']) {
        assert.equal(matcher.test(candidate), true, candidate);
    }
    for (const candidate of [
        'frontend/vitest.config.ts', 'backend/src/vitest.config.ts', 'frontend/src/vitest.config.ts',
        'backend/src/services/vitest.config.ts', 'backend/vitest.config.ts.extra.ts',
        'backend/nested/vitest.config.ts', 'mobile/vitest.config.ts', 'vitest.config.ts',
    ]) {
        assert.equal(matcher.test(candidate), false, candidate);
    }
});

test('CLI classifies canonical Vitest tooling only when the immutable base already owns the policy', () => {
    const { root, base } = fixture({ coverageExemptPaths: [vitestToolingRule] });
    write(root, 'backend/vitest.config.ts', 'export default { test: { dangerouslyIgnoreUnhandledErrors: false } };\n');
    const head = commit(root, 'test tooling after approved policy base');
    writeExistingLcov(root);
    const result = runChecker(root, base, head);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /1 x test runner configuration:/);
    assert.match(result.stdout, /Coverage gate: PASS/);
});

test('CLI still rejects the first exact Vitest exemption transition against the previous policy', () => {
    const { root, base } = fixture();
    const config = JSON.parse(fs.readFileSync(path.join(root, 'coverage-governance.json'), 'utf8'));
    config.changePolicy.coverageExemptPaths.push(vitestToolingRule);
    write(root, 'coverage-governance.json', JSON.stringify(config, null, 2) + '\n');
    const head = commit(root, 'first governance migration remains explicit');
    writeExistingLcov(root);
    const result = runChecker(root, base, head);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /coverage-exempt path was added:/);
});

test('CLI still rejects widening an approved tooling exemption to a backend wildcard', () => {
    const { root, base } = fixture({ coverageExemptPaths: [vitestToolingRule] });
    const config = JSON.parse(fs.readFileSync(path.join(root, 'coverage-governance.json'), 'utf8'));
    config.changePolicy.coverageExemptPaths[0].regex = '^backend/';
    write(root, 'coverage-governance.json', JSON.stringify(config, null, 2) + '\n');
    const head = commit(root, 'forbidden wildcard widening');
    writeExistingLcov(root);
    const result = runChecker(root, base, head);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /coverage-exempt path was added: \^backend\//);
});

test('CLI retains production LCOV enforcement for Vitest-named files under src', () => {
    const { root, base } = fixture({ coverageExemptPaths: [vitestToolingRule] });
    write(root, 'backend/src/services/vitest.config.ts', 'export const production = true;\n');
    const head = commit(root, 'missing production coverage');
    writeExistingLcov(root);
    const result = runChecker(root, base, head);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /changed production source missing from LCOV: backend\/src\/services\/vitest\.config\.ts/);
});

test('CLI retains focused-test and coverage-ignore rejection beside classified tooling edits', () => {
    const { root, base } = fixture({ coverageExemptPaths: [vitestToolingRule] });
    write(root, 'backend/vitest.config.ts', 'export default { test: {} };\n');
    write(root, 'backend/src/math.test.ts', "test.only('hidden', () => {});\n/* c8 ignore next */\n");
    const head = commit(root, 'gaming beside tooling');
    writeExistingLcov(root);
    const result = runChecker(root, base, head);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /focused-or-skipped-test added at backend\/src\/math\.test\.ts:1/);
    assert.match(result.stderr, /coverage-ignore added at backend\/src\/math\.test\.ts:2/);
});

test('CLI retains baseline rejection beside classified tooling edits', () => {
    const { root, base } = fixture({ coverageExemptPaths: [vitestToolingRule] });
    const config = JSON.parse(fs.readFileSync(path.join(root, 'coverage-governance.json'), 'utf8'));
    config.projects.backend.baseline.lines = 0;
    write(root, 'coverage-governance.json', JSON.stringify(config, null, 2) + '\n');
    write(root, 'backend/vitest.config.ts', 'export default { test: {} };\n');
    const head = commit(root, 'forbidden baseline lowering');
    writeExistingLcov(root);
    const result = runChecker(root, base, head);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /backend lines baseline was lowered: 100% -> 0%/);
});


test('CLI keeps unchanged-scope frontend Vitest configuration unclassified', () => {
    const { root, base } = fixture({ coverageExemptPaths: [vitestToolingRule] });
    write(root, 'frontend/vitest.config.ts', 'export default { test: {} };\n');
    const head = commit(root, 'frontend tooling needs its own explicit classification decision');
    writeExistingLcov(root);
    const result = runChecker(root, base, head);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /unclassified executable path is outside coverage policy: frontend\/vitest\.config\.ts/);
});
