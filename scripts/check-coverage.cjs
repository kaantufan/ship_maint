#!/usr/bin/env node
'use strict';

/**
 * Enforce Neryth's coverage ratchet without changing Vitest configuration.
 *
 * The checker deliberately consumes LCOV instead of a provider-specific JSON
 * format. This keeps the policy independent from Vitest while still allowing
 * exact changed-line checks against an immutable Git base SHA.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const METRICS = ['lines', 'functions', 'branches'];
const SHA_PATTERN = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;

function fail(message) {
    throw new Error(message);
}

function round(value, decimals) {
    const factor = 10 ** decimals;
    return Math.round((value + Number.EPSILON) * factor) / factor;
}

function percentage(covered, total, decimals) {
    return round(total === 0 ? 100 : (covered / total) * 100, decimals);
}

function normalizeRepoPath(value) {
    return value.replaceAll('\\', '/').replace(/^\.\//, '');
}

function parseArguments(argv) {
    const options = {
        config: 'coverage-governance.json',
        repo: process.cwd(),
        projects: [],
        measure: false,
    };

    for (let index = 0; index < argv.length; index += 1) {
        const argument = argv[index];
        const next = () => {
            index += 1;
            if (index >= argv.length || argv[index].startsWith('--')) {
                fail(`Missing value for ${argument}`);
            }
            return argv[index];
        };

        switch (argument) {
            case '--base':
                options.base = next();
                break;
            case '--head':
                options.head = next();
                break;
            case '--config':
                options.config = next();
                break;
            case '--repo':
                options.repo = next();
                break;
            case '--project':
                options.projects.push(...next().split(',').filter(Boolean));
                break;
            case '--measure':
                options.measure = true;
                break;
            case '--help':
                options.help = true;
                break;
            default:
                fail(`Unknown argument: ${argument}`);
        }
    }

    return options;
}

function usage() {
    return [
        'Usage:',
        '  node scripts/check-coverage.cjs --base <sha> --head <sha> [--project backend|frontend]',
        '  node scripts/check-coverage.cjs --measure [--project backend|frontend]',
        '',
        'The base and head must be immutable object IDs. Branch names are rejected.',
    ].join('\n');
}

function readConfig(repoRoot, configPath) {
    const absolutePath = path.resolve(repoRoot, configPath);
    if (!fs.existsSync(absolutePath)) {
        fail(`Coverage configuration not found: ${absolutePath}`);
    }

    let config;
    try {
        config = JSON.parse(fs.readFileSync(absolutePath, 'utf8'));
    } catch (error) {
        fail(`Invalid coverage configuration: ${error.message}`);
    }

    if (config.version !== 1 || !config.projects || typeof config.projects !== 'object') {
        fail('Coverage configuration must use version 1 and define projects');
    }

    const decimals = config.roundingDecimals;
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 4) {
        fail('roundingDecimals must be an integer between 0 and 4');
    }

    return config;
}

function resolveProjects(config, requestedProjects) {
    const names = requestedProjects.length > 0 ? requestedProjects : Object.keys(config.projects);
    if (names.length === 0) fail('No coverage projects are configured');

    for (const name of names) {
        const project = config.projects[name];
        if (!project) fail(`Unknown coverage project: ${name}`);

        for (const field of ['root', 'sourceRoot', 'lcov']) {
            if (typeof project[field] !== 'string' || project[field].length === 0) {
                fail(`Project ${name} must define ${field}`);
            }
        }

        for (const metric of METRICS) {
            if (typeof project.baseline?.[metric] !== 'number') {
                fail(`Project ${name} baseline.${metric} must be a number`);
            }
            if (typeof project.target?.[metric] !== 'number') {
                fail(`Project ${name} target.${metric} must be a number`);
            }
            if (project.target[metric] < (config.minimumLongTermTarget || 80)) {
                fail(
                    `Project ${name} target.${metric} cannot be below the long-term target ` +
                        `${config.minimumLongTermTarget || 80}%`,
                );
            }
        }

        if (typeof project.patch?.lines !== 'number') {
            fail(`Project ${name} patch.lines must be a number`);
        }
        if (
            !Array.isArray(project.ratchetMetrics) ||
            project.ratchetMetrics.length === 0 ||
            project.ratchetMetrics.some((metric) => !METRICS.includes(metric))
        ) {
            fail(`Project ${name} ratchetMetrics must name one or more supported metrics`);
        }
        if (
            typeof project.patch.newFiles !== 'number' ||
            typeof project.patch.changedFiles?.lines !== 'number' ||
            !Number.isInteger(project.patch.changedFiles?.minimumInstrumentedLines)
        ) {
            fail(`Project ${name} must define new-file and changed-file patch thresholds`);
        }
    }

    return names;
}

function projectPath(project, sourceFile, repoRoot) {
    const normalized = normalizeRepoPath(sourceFile);
    if (path.isAbsolute(sourceFile)) {
        return normalizeRepoPath(path.relative(repoRoot, sourceFile));
    }
    if (normalized === project.root || normalized.startsWith(`${project.root}/`)) {
        return normalized;
    }
    return normalizeRepoPath(path.posix.join(project.root, normalized));
}

function createEmptyFileCoverage() {
    return {
        lines: new Map(),
        functions: [],
        branches: [],
    };
}

function parseLcov(contents, project, repoRoot) {
    const files = new Map();
    let current = null;

    for (const rawLine of contents.split(/\r?\n/)) {
        const separator = rawLine.indexOf(':');
        const key = separator === -1 ? rawLine : rawLine.slice(0, separator);
        const value = separator === -1 ? '' : rawLine.slice(separator + 1);

        if (key === 'SF') {
            const file = projectPath(project, value, repoRoot);
            current = files.get(file) || createEmptyFileCoverage();
            files.set(file, current);
            continue;
        }
        if (!current) continue;

        if (key === 'DA') {
            const [lineNumberText, hitsText] = value.split(',', 2);
            const lineNumber = Number.parseInt(lineNumberText, 10);
            const hits = Number.parseFloat(hitsText);
            if (Number.isInteger(lineNumber) && Number.isFinite(hits)) {
                current.lines.set(lineNumber, (current.lines.get(lineNumber) || 0) + hits);
            }
        } else if (key === 'FNDA') {
            const comma = value.indexOf(',');
            const hits = Number.parseFloat(comma === -1 ? value : value.slice(0, comma));
            if (Number.isFinite(hits)) current.functions.push(hits);
        } else if (key === 'BRDA') {
            const pieces = value.split(',');
            const taken = pieces[3] === '-' ? 0 : Number.parseFloat(pieces[3]);
            if (Number.isFinite(taken)) current.branches.push(taken);
        } else if (key === 'end_of_record') {
            current = null;
        }
    }

    return files;
}

function isExcluded(project, repoPath) {
    return (project.excludedSource || []).some((entry) => new RegExp(entry.regex).test(repoPath));
}

function isProjectSource(project, repoPath) {
    const sourceRoot = normalizeRepoPath(project.sourceRoot).replace(/\/$/, '');
    const extension = path.posix.extname(repoPath);
    return (
        (repoPath === sourceRoot || repoPath.startsWith(`${sourceRoot}/`)) &&
        project.extensions.includes(extension) &&
        !isExcluded(project, repoPath)
    );
}

function summarizeCoverage(project, files, decimals) {
    const totals = {
        lines: { covered: 0, total: 0 },
        functions: { covered: 0, total: 0 },
        branches: { covered: 0, total: 0 },
    };

    for (const [repoPath, coverage] of files) {
        if (!isProjectSource(project, repoPath)) continue;

        totals.lines.total += coverage.lines.size;
        totals.lines.covered += [...coverage.lines.values()].filter((hits) => hits > 0).length;
        totals.functions.total += coverage.functions.length;
        totals.functions.covered += coverage.functions.filter((hits) => hits > 0).length;
        totals.branches.total += coverage.branches.length;
        totals.branches.covered += coverage.branches.filter((hits) => hits > 0).length;
    }

    for (const metric of METRICS) {
        totals[metric].percent = percentage(totals[metric].covered, totals[metric].total, decimals);
    }

    return totals;
}

function git(repoRoot, args, options = {}) {
    return execFileSync('git', args, {
        cwd: repoRoot,
        encoding: 'utf8',
        maxBuffer: 100 * 1024 * 1024,
        stdio: ['ignore', 'pipe', options.silent ? 'ignore' : 'pipe'],
    });
}

function validateGitObjects(repoRoot, base, head) {
    if (!SHA_PATTERN.test(base || '') || /^0+$/.test(base)) {
        fail('Coverage base must be a non-zero, full immutable Git object ID');
    }
    if (!SHA_PATTERN.test(head || '') || /^0+$/.test(head)) {
        fail('Coverage head must be a non-zero, full immutable Git commit ID');
    }

    try {
        git(repoRoot, ['cat-file', '-e', `${base}^{tree}`], { silent: true });
    } catch {
        fail(`Coverage base object is unavailable: ${base}`);
    }
    try {
        git(repoRoot, ['cat-file', '-e', `${head}^{commit}`], { silent: true });
    } catch {
        fail(`Coverage head commit is unavailable: ${head}`);
    }
}

function readConfigAtGitObject(repoRoot, objectId, configPath) {
    const absoluteConfigPath = path.resolve(repoRoot, configPath);
    const relativeConfigPath = normalizeRepoPath(path.relative(repoRoot, absoluteConfigPath));
    if (relativeConfigPath.startsWith('../')) return null;

    let contents;
    try {
        contents = git(repoRoot, ['show', `${objectId}:${relativeConfigPath}`], { silent: true });
    } catch {
        return null;
    }

    try {
        return JSON.parse(contents);
    } catch (error) {
        fail(`Coverage configuration at base object is invalid: ${error.message}`);
    }
}

function policyRatchetFailures(current, previous) {
    if (!previous) return [];
    const failures = [];

    for (const [name, oldProject] of Object.entries(previous.projects || {})) {
        const project = current.projects[name];
        if (!project) {
            failures.push(`coverage project removed from policy: ${name}`);
            continue;
        }

        for (const field of ['root', 'sourceRoot', 'lcov']) {
            if (project[field] !== oldProject[field]) {
                failures.push(`${name} changed immutable coverage scope field: ${field}`);
            }
        }
        for (const extension of oldProject.extensions || []) {
            if (!project.extensions.includes(extension)) {
                failures.push(`${name} removed covered source extension: ${extension}`);
            }
        }

        for (const metric of oldProject.ratchetMetrics || []) {
            if (!project.ratchetMetrics.includes(metric)) {
                failures.push(`${name} removed enforced ratchet metric: ${metric}`);
            } else if (project.baseline[metric] < oldProject.baseline[metric]) {
                failures.push(
                    `${name} ${metric} baseline was lowered: ` +
                        `${oldProject.baseline[metric]}% -> ${project.baseline[metric]}%`,
                );
            }
        }

        for (const metric of METRICS) {
            if (project.target[metric] < oldProject.target[metric]) {
                failures.push(
                    `${name} ${metric} long-term target was lowered: ` +
                        `${oldProject.target[metric]}% -> ${project.target[metric]}%`,
                );
            }
        }

        for (const field of ['lines', 'newFiles']) {
            if (project.patch[field] < oldProject.patch[field]) {
                failures.push(
                    `${name} patch.${field} threshold was lowered: ` +
                        `${oldProject.patch[field]}% -> ${project.patch[field]}%`,
                );
            }
        }
        if (project.patch.changedFiles.lines < oldProject.patch.changedFiles.lines) {
            failures.push(`${name} changed-file patch threshold was lowered`);
        }
        if (
            project.patch.changedFiles.minimumInstrumentedLines >
            oldProject.patch.changedFiles.minimumInstrumentedLines
        ) {
            failures.push(`${name} changed-file enforcement size was weakened`);
        }

        const currentCritical = new Map(
            (project.patch.critical || []).map((entry) => [entry.regex, entry.lines]),
        );
        for (const oldRule of oldProject.patch.critical || []) {
            if (!currentCritical.has(oldRule.regex)) {
                failures.push(`${name} critical coverage rule was removed: ${oldRule.regex}`);
            } else if (currentCritical.get(oldRule.regex) < oldRule.lines) {
                failures.push(`${name} critical coverage threshold was lowered: ${oldRule.regex}`);
            }
        }

        const oldExclusions = new Set(
            (oldProject.excludedSource || []).map((entry) => entry.regex),
        );
        for (const exclusion of project.excludedSource || []) {
            if (!oldExclusions.has(exclusion.regex)) {
                failures.push(`${name} added a production coverage exclusion: ${exclusion.regex}`);
            }
        }
        if (
            oldProject.newSourceFilesMustAppearInLcov !== false &&
            project.newSourceFilesMustAppearInLcov === false
        ) {
            failures.push(`${name} disabled the new-source LCOV requirement`);
        }
    }

    const oldChangePolicy = previous.changePolicy || {};
    const changePolicy = current.changePolicy || {};
    if (
        oldChangePolicy.failOnUnclassifiedExecutablePaths &&
        !changePolicy.failOnUnclassifiedExecutablePaths
    ) {
        failures.push('unclassified executable-path enforcement was disabled');
    }
    for (const extension of oldChangePolicy.executableExtensions || []) {
        if (!(changePolicy.executableExtensions || []).includes(extension)) {
            failures.push(`unclassified executable extension was removed: ${extension}`);
        }
    }

    const oldAntiGaming = oldChangePolicy.antiGaming || {};
    const antiGaming = changePolicy.antiGaming || {};
    for (const field of ['scanRoots', 'extensions']) {
        for (const value of oldAntiGaming[field] || []) {
            if (!(antiGaming[field] || []).includes(value)) {
                failures.push(`anti-gaming ${field} entry was removed: ${value}`);
            }
        }
    }
    if (
        oldAntiGaming.testFileRegex &&
        antiGaming.testFileRegex !== oldAntiGaming.testFileRegex
    ) {
        failures.push('anti-gaming test-file matcher was changed');
    }

    const oldExemptions = new Set(
        (oldChangePolicy.coverageExemptPaths || []).map((entry) => entry.regex),
    );
    for (const exemption of changePolicy.coverageExemptPaths || []) {
        if (!oldExemptions.has(exemption.regex)) {
            failures.push(`coverage-exempt path was added: ${exemption.regex}`);
        }
    }

    return failures;
}

function changedFileStatuses(repoRoot, base, head) {
    const output = git(repoRoot, [
        'diff',
        '--name-status',
        '-z',
        '--find-renames',
        '--diff-filter=ACMRD',
        base,
        head,
        '--',
    ]);
    const tokens = output.split('\0').filter(Boolean);
    const files = [];

    for (let index = 0; index < tokens.length; ) {
        const status = tokens[index];
        index += 1;
        if (status.startsWith('R') || status.startsWith('C')) {
            const oldPath = normalizeRepoPath(tokens[index]);
            const newPath = normalizeRepoPath(tokens[index + 1]);
            index += 2;
            files.push({ status: status[0], oldPath, path: newPath });
        } else {
            const file = normalizeRepoPath(tokens[index]);
            index += 1;
            files.push({ status: status[0], path: file });
        }
    }

    return files;
}

function addedLinesForFile(repoRoot, base, head, repoPath) {
    const output = git(repoRoot, [
        'diff',
        '--unified=0',
        '--no-color',
        '--no-ext-diff',
        '--find-renames',
        base,
        head,
        '--',
        repoPath,
    ]);
    const added = [];
    let newLine = null;

    for (const line of output.split(/\r?\n/)) {
        const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
        if (hunk) {
            newLine = Number.parseInt(hunk[1], 10);
            continue;
        }
        if (newLine === null) continue;
        if (line.startsWith('+++') || line.startsWith('---')) continue;
        if (line.startsWith('+')) {
            added.push({ line: newLine, text: line.slice(1) });
            newLine += 1;
        } else if (line.startsWith('-')) {
            // Deleted lines do not advance the new-file cursor.
        } else if (!line.startsWith('\\ No newline')) {
            newLine += 1;
        }
    }

    return added;
}

function classifyExemptPath(config, repoPath) {
    return (config.changePolicy?.coverageExemptPaths || []).find((entry) =>
        new RegExp(entry.regex).test(repoPath),
    );
}

function antiGamingFindings(config, changesByFile) {
    const policy = config.changePolicy?.antiGaming;
    if (!policy) return [];

    const testControl = /\b(?:xdescribe|xit|xtest)\s*\(|\.\s*(?:skip(?:If)?|only|todo)\s*\(/;
    const coverageIgnore = /\b(?:istanbul|c8|v8)\s+ignore\b|coverage(?:\s|-|_)*ignore/i;
    const testFile = new RegExp(policy.testFileRegex);
    const scanRoots = policy.scanRoots.map((root) => normalizeRepoPath(root).replace(/\/$/, ''));

    const findings = [];
    for (const [repoPath, addedLines] of changesByFile) {
        const extension = path.posix.extname(repoPath);
        const inScope = scanRoots.some(
            (root) => repoPath === root || repoPath.startsWith(`${root}/`),
        );
        if (!inScope || !policy.extensions.includes(extension)) continue;

        for (const added of addedLines) {
            if (coverageIgnore.test(added.text)) {
                findings.push({
                    path: repoPath,
                    line: added.line,
                    kind: 'coverage-ignore',
                    text: added.text.trim(),
                });
            }
            if (testFile.test(repoPath) && testControl.test(added.text)) {
                findings.push({
                    path: repoPath,
                    line: added.line,
                    kind: 'focused-or-skipped-test',
                    text: added.text.trim(),
                });
            }
        }
    }

    return findings;
}

function checkProject(name, project, files, changedFiles, changesByFile, config) {
    const decimals = config.roundingDecimals;
    const summary = summarizeCoverage(project, files, decimals);
    const failures = [];

    for (const metric of project.ratchetMetrics) {
        const current = summary[metric].percent;
        const baseline = project.baseline[metric];
        if (current < baseline) {
            failures.push(
                `${name} ${metric} coverage regressed: ${current}% < ${baseline}% baseline`,
            );
        }
    }

    let patchCovered = 0;
    let patchTotal = 0;
    const missingFiles = [];
    const excludedSources = [];
    const perFilePatch = [];

    for (const changed of changedFiles) {
        if (changed.status === 'D') continue;
        const repoPath = changed.path;
        const sourceRoot = normalizeRepoPath(project.sourceRoot).replace(/\/$/, '');
        const isUnderSourceRoot = repoPath.startsWith(`${sourceRoot}/`);
        const extension = path.posix.extname(repoPath);
        const isSourceExtension = project.extensions.includes(extension);

        if (isUnderSourceRoot && isSourceExtension && isExcluded(project, repoPath)) {
            excludedSources.push(repoPath);
            continue;
        }
        if (!isProjectSource(project, repoPath)) continue;

        const fileCoverage = files.get(repoPath);
        if (!fileCoverage) {
            missingFiles.push(repoPath);
            continue;
        }

        const addedLines = changesByFile.get(repoPath) || [];
        let fileCovered = 0;
        let fileTotal = 0;
        for (const added of addedLines) {
            if (!fileCoverage.lines.has(added.line)) continue;
            patchTotal += 1;
            fileTotal += 1;
            if (fileCoverage.lines.get(added.line) > 0) {
                patchCovered += 1;
                fileCovered += 1;
            }
        }

        const filePercent = percentage(fileCovered, fileTotal, decimals);
        const criticalRule = (project.patch.critical || []).find((entry) =>
            new RegExp(entry.regex).test(repoPath),
        );
        let threshold = null;
        let policy = null;
        if (fileTotal > 0 && changed.status === 'A') {
            threshold = Math.max(project.patch.newFiles, criticalRule?.lines || 0);
            policy = 'new production file';
        } else if (fileTotal > 0 && criticalRule) {
            threshold = criticalRule.lines;
            policy = `critical source (${criticalRule.reason})`;
        } else if (fileTotal >= project.patch.changedFiles.minimumInstrumentedLines) {
            threshold = project.patch.changedFiles.lines;
            policy = `changed source with >=${project.patch.changedFiles.minimumInstrumentedLines} instrumented lines`;
        }

        perFilePatch.push({
            path: repoPath,
            status: changed.status,
            covered: fileCovered,
            total: fileTotal,
            percent: filePercent,
            threshold,
            policy,
        });
        if (threshold !== null && filePercent < threshold) {
            failures.push(
                `${name} ${policy} coverage is ${filePercent}% (${fileCovered}/${fileTotal}) ` +
                    `in ${repoPath}; minimum is ${threshold}%`,
            );
        }
    }

    if (missingFiles.length > 0 && project.newSourceFilesMustAppearInLcov !== false) {
        failures.push(
            `${name} changed production source missing from LCOV: ${missingFiles.join(', ')}`,
        );
    }

    const patchPercent = percentage(patchCovered, patchTotal, decimals);
    if (patchTotal > 0 && patchPercent < project.patch.lines) {
        failures.push(
            `${name} changed-line coverage is ${patchPercent}% (${patchCovered}/${patchTotal}); ` +
                `minimum is ${project.patch.lines}%`,
        );
    }

    return {
        name,
        summary,
        patch: { covered: patchCovered, total: patchTotal, percent: patchPercent },
        perFilePatch,
        excludedSources,
        missingFiles,
        failures,
    };
}

function loadProjectCoverage(repoRoot, name, project) {
    const lcovPath = path.resolve(repoRoot, project.lcov);
    if (!fs.existsSync(lcovPath)) {
        fail(`${name} LCOV report not found: ${lcovPath}`);
    }
    return parseLcov(fs.readFileSync(lcovPath, 'utf8'), project, repoRoot);
}

function printMeasurement(results) {
    const measurement = {};
    for (const result of results) {
        measurement[result.name] = Object.fromEntries(
            METRICS.map((metric) => [metric, result.summary[metric].percent]),
        );
    }
    process.stdout.write(`${JSON.stringify(measurement, null, 2)}\n`);
}

function printReport(
    config,
    base,
    head,
    results,
    antiGaming,
    exemptChanges,
    unclassifiedChanges,
    failures,
) {
    console.log(`Coverage governance: ${base.slice(0, 12)} -> ${head.slice(0, 12)}`);
    for (const result of results) {
        const project = config.projects[result.name];
        console.log(`\n${result.name}:`);
        for (const metric of METRICS) {
            const policy = project.ratchetMetrics.includes(metric)
                ? `ratchet baseline ${project.baseline[metric]}%`
                : `observed reference ${project.baseline[metric]}%; non-blocking`;
            console.log(
                `  ${metric}: ${result.summary[metric].covered}/${result.summary[metric].total} ` +
                    `(${result.summary[metric].percent}%; ${policy}); ` +
                    `long-term target ${project.target[metric]}%`,
            );
        }
        console.log(
            `  changed lines: ${result.patch.covered}/${result.patch.total} ` +
                `(${result.patch.total === 0 ? 'N/A' : `${result.patch.percent}%`}; ` +
                `minimum ${project.patch.lines}%)`,
        );
        if (result.excludedSources.length > 0) {
            console.log(
                `  explicitly coverage-excluded source changes: ${result.excludedSources.join(', ')}`,
            );
        }
        const enforcedFiles = result.perFilePatch.filter((file) => file.threshold !== null);
        if (enforcedFiles.length > 0) {
            console.log('  per-file patch policy:');
            for (const file of enforcedFiles) {
                console.log(
                    `    ${file.path}: ${file.covered}/${file.total} (${file.percent}%; ` +
                        `minimum ${file.threshold}% — ${file.policy})`,
                );
            }
        }
    }

    console.log(
        `\nAnti-gaming diff scan: ${antiGaming.length === 0 ? 'PASS' : `FAIL (${antiGaming.length})`}`,
    );
    if (exemptChanges.length > 0) {
        const counts = new Map();
        for (const change of exemptChanges) {
            const key = `${change.rule.classification}: ${change.rule.reason}`;
            counts.set(key, (counts.get(key) || 0) + 1);
        }
        console.log('Coverage-exempt changed paths (explicit policy):');
        for (const [label, count] of counts) console.log(`  ${count} x ${label}`);
    }
    if (unclassifiedChanges.length > 0) {
        console.log(
            `Unclassified non-executable metadata paths (coverage N/A): ${unclassifiedChanges.length}`,
        );
    }

    if (failures.length > 0) {
        console.error('\nCoverage gate failed:');
        for (const finding of failures) console.error(`  - ${finding}`);
    } else {
        console.log('\nCoverage gate: PASS');
    }
}

function run(argv = process.argv.slice(2)) {
    const options = parseArguments(argv);
    if (options.help) {
        console.log(usage());
        return 0;
    }

    const repoRoot = path.resolve(options.repo);
    const config = readConfig(repoRoot, options.config);
    const projectNames = resolveProjects(config, options.projects);
    const loaded = projectNames.map((name) => ({
        name,
        project: config.projects[name],
        files: loadProjectCoverage(repoRoot, name, config.projects[name]),
    }));

    if (options.measure) {
        const results = loaded.map(({ name, project, files }) => ({
            name,
            summary: summarizeCoverage(project, files, config.roundingDecimals),
        }));
        printMeasurement(results);
        return 0;
    }

    const base = options.base || process.env.COVERAGE_BASE_SHA;
    const head = options.head || process.env.COVERAGE_HEAD_SHA || process.env.GITHUB_SHA;
    validateGitObjects(repoRoot, base, head);
    const previousConfig = readConfigAtGitObject(repoRoot, base, options.config);
    const committedConfig = readConfigAtGitObject(repoRoot, head, options.config);
    if (!committedConfig) {
        fail('Coverage configuration must be tracked in the immutable head commit');
    }
    if (JSON.stringify(committedConfig) !== JSON.stringify(config)) {
        fail('Working coverage configuration does not match the immutable head commit');
    }

    const changedFiles = changedFileStatuses(repoRoot, base, head);
    const changesByFile = new Map();
    for (const changed of changedFiles) {
        if (changed.status !== 'D') {
            changesByFile.set(changed.path, addedLinesForFile(repoRoot, base, head, changed.path));
        }
    }

    const antiGaming = antiGamingFindings(config, changesByFile);
    const failures = antiGaming.map(
        (finding) =>
            `${finding.kind} added at ${finding.path}:${finding.line}: ${finding.text}`,
    );
    failures.push(...policyRatchetFailures(config, previousConfig));

    const results = loaded.map(({ name, project, files }) =>
        checkProject(name, project, files, changedFiles, changesByFile, config),
    );
    for (const result of results) failures.push(...result.failures);

    const exemptChanges = changedFiles
        .map((change) => ({ change, rule: classifyExemptPath(config, change.path) }))
        .filter((entry) => entry.rule);

    const configuredProjects = Object.values(config.projects);
    const isConfiguredProjectPath = (repoPath) =>
        configuredProjects.some((project) => {
            const sourceRoot = normalizeRepoPath(project.sourceRoot).replace(/\/$/, '');
            return (
                (repoPath === sourceRoot || repoPath.startsWith(`${sourceRoot}/`)) &&
                project.extensions.includes(path.posix.extname(repoPath))
            );
        });
    const exemptionByPath = new Map(
        exemptChanges.map(({ change, rule }) => [change.path, rule]),
    );
    const unclassifiedChanges = changedFiles.filter(
        (change) =>
            change.status !== 'D' &&
            !isConfiguredProjectPath(change.path) &&
            !exemptionByPath.has(change.path),
    );
    if (config.changePolicy?.failOnUnclassifiedExecutablePaths) {
        const executableExtensions = config.changePolicy.executableExtensions || [];
        for (const change of unclassifiedChanges) {
            if (executableExtensions.includes(path.posix.extname(change.path))) {
                failures.push(
                    `unclassified executable path is outside coverage policy: ${change.path}`,
                );
            }
        }
    }

    printReport(
        config,
        base,
        head,
        results,
        antiGaming,
        exemptChanges,
        unclassifiedChanges,
        failures,
    );
    return failures.length === 0 ? 0 : 1;
}

if (require.main === module) {
    try {
        process.exitCode = run();
    } catch (error) {
        console.error(`Coverage gate error: ${error.message}`);
        process.exitCode = 2;
    }
}

module.exports = {
    addedLinesForFile,
    antiGamingFindings,
    checkProject,
    parseLcov,
    percentage,
    run,
    summarizeCoverage,
};
