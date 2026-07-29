#!/usr/bin/env node

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const REPOSITORY_ROOT = path.resolve(__dirname, '..');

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
    if (candidates.length === 0) {
        throw new Error('TypeScript is not installed under frontend/ or backend/. Run npm run install:all first.');
    }
    return require(candidates[0].modulePath);
}

const ts = resolveTypeScript();

function readSource(relativePath) {
    return fs.readFileSync(path.join(REPOSITORY_ROOT, relativePath), 'utf8');
}

function parseSource(relativePath) {
    const source = readSource(relativePath);
    return {
        relativePath,
        source,
        sourceFile: ts.createSourceFile(
            relativePath,
            source,
            ts.ScriptTarget.Latest,
            true,
            relativePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
        ),
    };
}

function sourceLocation(relativePath, source, index) {
    const line = source.slice(0, Math.max(0, index)).split('\n').length;
    return `${relativePath}:${line}`;
}

function finding(code, parsed, nodeOrIndex, message) {
    const index = typeof nodeOrIndex === 'number'
        ? nodeOrIndex
        : nodeOrIndex.getStart(parsed.sourceFile);
    return {
        code,
        location: sourceLocation(parsed.relativePath, parsed.source, index),
        message,
    };
}

function visit(node, callback) {
    callback(node);
    ts.forEachChild(node, (child) => visit(child, callback));
}

function unwrapExpression(expression) {
    let current = expression;
    while (
        ts.isParenthesizedExpression(current)
        || ts.isAsExpression(current)
        || ts.isTypeAssertionExpression(current)
        || ts.isNonNullExpression(current)
        || (ts.isSatisfiesExpression && ts.isSatisfiesExpression(current))
    ) {
        current = current.expression;
    }
    return current;
}

function propertyNameText(name) {
    if (!name) return undefined;
    if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
    return undefined;
}

function findVariableDeclaration(sourceFile, name) {
    let result;
    visit(sourceFile, (node) => {
        if (
            !result
            && ts.isVariableDeclaration(node)
            && ts.isIdentifier(node.name)
            && node.name.text === name
        ) {
            result = node;
        }
    });
    return result;
}

function initializerForIdentifier(sourceFile, identifier) {
    return findVariableDeclaration(sourceFile, identifier.text)?.initializer;
}

function findObjectProperty(objectExpression, propertyName) {
    const expression = unwrapExpression(objectExpression);
    if (!ts.isObjectLiteralExpression(expression)) return undefined;
    return expression.properties.find((property) => (
        (ts.isPropertyAssignment(property) || ts.isMethodDeclaration(property))
        && propertyNameText(property.name) === propertyName
    ));
}

function propertyInitializer(property) {
    if (!property) return undefined;
    if (ts.isPropertyAssignment(property)) return property.initializer;
    if (ts.isMethodDeclaration(property)) return property;
    return undefined;
}

function isCallNamed(expression, name) {
    const candidate = unwrapExpression(expression);
    return ts.isCallExpression(candidate)
        && ts.isIdentifier(candidate.expression)
        && candidate.expression.text === name;
}

function isTerminologyObject(expression, sourceFile, seen = new Set()) {
    const candidate = unwrapExpression(expression);
    if (ts.isCallExpression(candidate)) return isCallNamed(candidate, 'useTerminology');
    if (!ts.isIdentifier(candidate) || seen.has(candidate.text)) return false;
    seen.add(candidate.text);
    const initializer = initializerForIdentifier(sourceFile, candidate);
    return initializer ? isTerminologyObject(initializer, sourceFile, seen) : false;
}

function containsBoundTerminologyProperty(expression, expectedProperty, sourceFile, seen = new Set()) {
    const candidate = unwrapExpression(expression);
    if (
        ts.isPropertyAccessExpression(candidate)
        && candidate.name.text === expectedProperty
        && isTerminologyObject(candidate.expression, sourceFile)
    ) {
        return true;
    }

    if (ts.isIdentifier(candidate)) {
        if (seen.has(candidate.text)) return false;
        seen.add(candidate.text);
        const initializer = initializerForIdentifier(sourceFile, candidate);
        return initializer
            ? containsBoundTerminologyProperty(initializer, expectedProperty, sourceFile, seen)
            : false;
    }

    let found = false;
    ts.forEachChild(candidate, (child) => {
        if (!found && containsBoundTerminologyProperty(child, expectedProperty, sourceFile, new Set(seen))) {
            found = true;
        }
    });
    return found;
}

function containsPropertyAccess(expression, propertyName) {
    let found = false;
    visit(expression, (node) => {
        if (ts.isPropertyAccessExpression(node) && node.name.text === propertyName) found = true;
    });
    return found;
}

function findFirstJsxElement(sourceFile, tagName) {
    let result;
    visit(sourceFile, (node) => {
        if (
            !result
            && ts.isJsxElement(node)
            && node.openingElement.tagName.getText(sourceFile) === tagName
        ) {
            result = node;
        }
    });
    return result;
}

function collectAssetLabelFindings() {
    const bottomNav = parseSource('frontend/src/components/BottomNav.tsx');
    const bottomPresentation = findVariableDeclaration(bottomNav.sourceFile, 'presentation');
    const bottomFleet = bottomPresentation?.initializer
        ? findObjectProperty(bottomPresentation.initializer, 'fleet')
        : undefined;
    const bottomName = bottomFleet
        ? propertyInitializer(findObjectProperty(propertyInitializer(bottomFleet), 'name'))
        : undefined;

    const palette = parseSource('frontend/src/lib/paletteCommands.tsx');
    const palettePresentation = findVariableDeclaration(palette.sourceFile, 'NAVIGATION_PRESENTATION');
    const paletteFleet = palettePresentation?.initializer
        ? findObjectProperty(palettePresentation.initializer, 'fleet')
        : undefined;
    const paletteLabel = paletteFleet
        ? propertyInitializer(findObjectProperty(propertyInitializer(paletteFleet), 'label'))
        : undefined;

    const findings = [];
    if (
        !bottomName
        || !containsBoundTerminologyProperty(bottomName, 'systems', bottomNav.sourceFile)
        || containsPropertyAccess(bottomName, 'fleet')
    ) {
        findings.push(finding(
            'ASSET_LABEL_DRIFT',
            bottomNav,
            bottomName || bottomPresentation || 0,
            'The /assets mobile label must resolve from the selected-facility systems terminology, never fleet.',
        ));
    }
    if (
        !paletteLabel
        || !containsPropertyAccess(paletteLabel, 'systems')
        || containsPropertyAccess(paletteLabel, 'fleet')
    ) {
        findings.push(finding(
            'ASSET_LABEL_DRIFT',
            palette,
            paletteLabel || palettePresentation || 0,
            'The /assets command-palette label must resolve from the selected-facility systems terminology, never fleet.',
        ));
    }
    return findings;
}

function collectSectorTitleFindings() {
    const checks = [
        {
            file: 'frontend/src/pages/WorkOrders.tsx',
            term: 'workOrders',
            message: 'The Work Orders page heading does not resolve from its sector terminology binding.',
        },
        {
            file: 'frontend/src/pages/Maintenance.tsx',
            term: 'maintenance',
            message: 'The Maintenance page heading does not resolve from its sector terminology binding.',
        },
    ];

    return checks.flatMap(({ file, term, message }) => {
        const parsed = parseSource(file);
        const heading = findFirstJsxElement(parsed.sourceFile, 'h1');
        if (heading && containsBoundTerminologyProperty(heading, term, parsed.sourceFile)) return [];
        return [finding('SECTOR_TITLE_DRIFT', parsed, heading || 0, message)];
    });
}

function functionSlice(source, functionName, endMarker) {
    const signature = `function ${functionName}()`;
    const signatureIndex = source.indexOf(signature);
    const start = source.indexOf('<Route index element={<DashboardRoute', signatureIndex);
    const end = source.indexOf(endMarker, start);
    if (signatureIndex < 0 || start < 0 || end < 0) {
        throw new Error(`Could not locate the authenticated ${functionName} route block.`);
    }
    return { start, source: source.slice(start, end) };
}

function routeTagsFromSlice(slice, surface) {
    return [...slice.source.matchAll(/<Route\s+path=["']([^"']+)["'][\s\S]*?\/>/g)]
        .map((match) => ({
            path: match[1],
            source: match[0],
            index: slice.start + (match.index ?? 0),
            surface,
        }))
        .filter((route) => !/<Navigate\b/.test(route.source));
}

function authenticatedRouteTags(appSource) {
    const tenant = functionSlice(appSource, 'TenantRoutes', '{/* On tenant host');
    const full = functionSlice(appSource, 'FullRoutes', '<Route path="/admin/login"');
    return [
        ...routeTagsFromSlice(tenant, 'TenantRoutes'),
        ...routeTagsFromSlice(full, 'FullRoutes'),
    ];
}

function translationBindingNames(sourceFile) {
    const bindings = new Set();
    visit(sourceFile, (node) => {
        if (
            !ts.isVariableDeclaration(node)
            || !ts.isObjectBindingPattern(node.name)
            || !node.initializer
            || !isCallNamed(node.initializer, 'useTranslation')
        ) return;

        for (const element of node.name.elements) {
            const importedName = element.propertyName && ts.isIdentifier(element.propertyName)
                ? element.propertyName.text
                : ts.isIdentifier(element.name)
                    ? element.name.text
                    : undefined;
            if (importedName === 't' && ts.isIdentifier(element.name)) bindings.add(element.name.text);
        }
    });
    return bindings;
}

function containsLocalizedLabelSource(expression, sourceFile, translationBindings, seen = new Set()) {
    const candidate = unwrapExpression(expression);
    if (
        ts.isPropertyAccessExpression(candidate)
        && isTerminologyObject(candidate.expression, sourceFile)
    ) return true;
    if (
        ts.isCallExpression(candidate)
        && ts.isIdentifier(candidate.expression)
        && translationBindings.has(candidate.expression.text)
    ) return true;

    if (ts.isIdentifier(candidate)) {
        if (seen.has(candidate.text)) return false;
        seen.add(candidate.text);
        const initializer = initializerForIdentifier(sourceFile, candidate);
        return initializer
            ? containsLocalizedLabelSource(initializer, sourceFile, translationBindings, seen)
            : false;
    }

    let found = false;
    ts.forEachChild(candidate, (child) => {
        if (!found && containsLocalizedLabelSource(child, sourceFile, translationBindings, new Set(seen))) {
            found = true;
        }
    });
    return found;
}

function breadcrumbLabelProperties(parsed) {
    const declaration = findVariableDeclaration(parsed.sourceFile, 'routeLabels');
    if (!declaration?.initializer) {
        throw new Error('Could not locate routeLabels in frontend/src/components/Breadcrumbs.tsx.');
    }
    const objectExpression = unwrapExpression(declaration.initializer);
    if (!ts.isObjectLiteralExpression(objectExpression)) {
        throw new Error('Breadcrumb routeLabels must be an inspectable object literal until routeLabelRegistry owns the contract.');
    }
    return new Map(objectExpression.properties.flatMap((property) => {
        if (!ts.isPropertyAssignment(property)) return [];
        const key = propertyNameText(property.name);
        return key ? [[key, property]] : [];
    }));
}

function collectBreadcrumbFindings() {
    const app = parseSource('frontend/src/App.tsx');
    const breadcrumbs = parseSource('frontend/src/components/Breadcrumbs.tsx');
    const routeTags = authenticatedRouteTags(app.source);
    const routeSets = new Map(['TenantRoutes', 'FullRoutes'].map((surface) => [
        surface,
        new Set(routeTags.filter((route) => route.surface === surface).map((route) => route.path)),
    ]));
    const findings = [];

    const tenantOnly = [...routeSets.get('TenantRoutes')].filter((route) => !routeSets.get('FullRoutes').has(route));
    const fullOnly = [...routeSets.get('FullRoutes')].filter((route) => !routeSets.get('TenantRoutes').has(route));
    if (tenantOnly.length > 0 || fullOnly.length > 0) {
        findings.push(finding(
            'AUTHENTICATED_ROUTE_SURFACE_DRIFT',
            app,
            app.source.indexOf('function FullRoutes()'),
            `TenantRoutes and FullRoutes differ (tenant-only: ${tenantOnly.join(', ') || 'none'}; full-only: ${fullOnly.join(', ') || 'none'}).`,
        ));
    }

    const labelProperties = breadcrumbLabelProperties(breadcrumbs);
    const translationBindings = translationBindingNames(breadcrumbs.sourceFile);
    const missing = new Map();
    for (const route of routeTags) {
        for (const segment of route.path.split('/').filter(Boolean)) {
            if (segment.startsWith(':')) continue;
            const property = labelProperties.get(segment);
            if (
                !property
                || !containsLocalizedLabelSource(
                    property.initializer,
                    breadcrumbs.sourceFile,
                    translationBindings,
                )
            ) {
                if (!missing.has(segment)) missing.set(segment, route);
            }
        }
    }

    for (const [segment, route] of missing) {
        findings.push(finding(
            'BREADCRUMB_IDENTITY_MISSING',
            app,
            route.index,
            `Authenticated route segment "${segment}" has no terminology/i18n-backed breadcrumb identity.`,
        ));
    }
    return findings;
}

function evaluateStaticString(expression, sourceFile, seen = new Set()) {
    const candidate = unwrapExpression(expression);
    if (ts.isStringLiteral(candidate) || ts.isNoSubstitutionTemplateLiteral(candidate)) return candidate.text;
    if (ts.isTemplateExpression(candidate) && candidate.templateSpans.length === 0) return candidate.head.text;

    if (ts.isIdentifier(candidate)) {
        if (seen.has(candidate.text)) return undefined;
        seen.add(candidate.text);
        const initializer = initializerForIdentifier(sourceFile, candidate);
        return initializer ? evaluateStaticString(initializer, sourceFile, seen) : undefined;
    }

    if (ts.isPropertyAccessExpression(candidate) && ts.isIdentifier(candidate.expression)) {
        const objectInitializer = initializerForIdentifier(sourceFile, candidate.expression);
        if (!objectInitializer) return undefined;
        const property = findObjectProperty(objectInitializer, candidate.name.text);
        const initializer = propertyInitializer(property);
        return initializer ? evaluateStaticString(initializer, sourceFile, seen) : undefined;
    }
    return undefined;
}

function jsxAttributeStaticValue(attribute, sourceFile) {
    if (!attribute.initializer) return '';
    if (ts.isStringLiteral(attribute.initializer)) return attribute.initializer.text;
    if (ts.isJsxExpression(attribute.initializer) && attribute.initializer.expression) {
        return evaluateStaticString(attribute.initializer.expression, sourceFile);
    }
    return undefined;
}

function expressionContainsNavigationTarget(expression, sourceFile, expectedTarget) {
    let found = false;
    visit(expression, (node) => {
        if (
            ts.isCallExpression(node)
            && ts.isIdentifier(node.expression)
            && node.expression.text === 'navigate'
            && node.arguments[0]
            && evaluateStaticString(node.arguments[0], sourceFile) === expectedTarget
        ) found = true;
    });
    return found;
}

function actionRecordForObject(node, sourceFile, expectedTarget) {
    const targetProperty = node.properties.find((property) => (
        ts.isPropertyAssignment(property)
        && ['to', 'href'].includes(propertyNameText(property.name))
        && evaluateStaticString(property.initializer, sourceFile) === expectedTarget
    ));
    const markerProperty = node.properties.find((property) => (
        ts.isPropertyAssignment(property)
        && ['actionId', 'data-action-id', 'id'].includes(propertyNameText(property.name))
        && evaluateStaticString(property.initializer, sourceFile) === 'create-workorder'
    ));
    if (!targetProperty && !markerProperty) return undefined;
    return {
        hasMarker: Boolean(markerProperty),
        hasTarget: Boolean(targetProperty),
        node,
    };
}

function actionRecordForJsx(node, sourceFile, expectedTarget) {
    const attributes = node.attributes.properties.filter(ts.isJsxAttribute);
    const targetAttribute = attributes.find((attribute) => (
        propertyNameText(attribute.name) === 'to'
        && jsxAttributeStaticValue(attribute, sourceFile) === expectedTarget
    ));
    const clickAttribute = attributes.find((attribute) => {
        if (
            propertyNameText(attribute.name) !== 'onClick'
            || !attribute.initializer
            || !ts.isJsxExpression(attribute.initializer)
            || !attribute.initializer.expression
        ) return false;
        return expressionContainsNavigationTarget(
            attribute.initializer.expression,
            sourceFile,
            expectedTarget,
        );
    });
    const markerAttribute = attributes.find((attribute) => (
        propertyNameText(attribute.name) === 'data-action-id'
        && jsxAttributeStaticValue(attribute, sourceFile) === 'create-workorder'
    ));
    if (!targetAttribute && !clickAttribute && !markerAttribute) return undefined;
    return {
        hasMarker: Boolean(markerAttribute),
        hasTarget: Boolean(targetAttribute || clickAttribute),
        node,
    };
}

function collectSemanticActionRecords(parsed, expectedTarget) {
    const records = [];
    visit(parsed.sourceFile, (node) => {
        const record = ts.isObjectLiteralExpression(node)
            ? actionRecordForObject(node, parsed.sourceFile, expectedTarget)
            : ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)
                ? actionRecordForJsx(node, parsed.sourceFile, expectedTarget)
                : undefined;
        if (record) records.push(record);
    });
    return records;
}

function collectDuplicateActionFindings() {
    const parsedFiles = [
        parseSource('frontend/src/pages/Dashboard.tsx'),
        parseSource('frontend/src/components/QuickActionsBar.tsx'),
    ];
    const matches = parsedFiles.flatMap((parsed) => collectSemanticActionRecords(
        parsed,
        '/work-orders?create=true',
    ).map((record) => ({ parsed, ...record })));
    const targets = matches.filter((match) => match.hasTarget);
    const linked = matches.filter((match) => match.hasTarget && match.hasMarker);
    const detachedMarkers = matches.filter((match) => match.hasMarker && !match.hasTarget);
    if (targets.length === 1 && linked.length === 1 && detachedMarkers.length === 0) return [];

    const location = targets[0] || detachedMarkers[0] || { parsed: parsedFiles[0], node: 0 };
    return [finding(
        'DUPLICATE_DASHBOARD_ACTION',
        location.parsed,
        location.node,
        `Semantic action "create-workorder" must have one Dashboard target with its marker on the same JSX control/action record; found ${targets.length} target record(s), ${linked.length} linked marker(s), ${detachedMarkers.length} detached marker(s).`,
    )];
}

function collectPageIdentityFindings() {
    return [
        ...collectAssetLabelFindings(),
        ...collectSectorTitleFindings(),
        ...collectBreadcrumbFindings(),
        ...collectDuplicateActionFindings(),
    ];
}

function formatFindings(findings) {
    return findings
        .map((item) => `- [${item.code}] ${item.location} ${item.message}`)
        .join('\n');
}

if (require.main === module) {
    try {
        const findings = collectPageIdentityFindings();
        if (findings.length > 0) {
            console.error(`Authenticated page identity check failed (${findings.length} finding(s)):\n${formatFindings(findings)}`);
            process.exitCode = 1;
        } else {
            console.log('Authenticated page identity check passed.');
        }
    } catch (error) {
        console.error(`Authenticated page identity check could not run: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 2;
    }
}

module.exports = {
    authenticatedRouteTags,
    collectPageIdentityFindings,
    formatFindings,
    installedTypeScriptCandidates,
};
