import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const frontendRoot = path.resolve(__dirname, '../..');
const contractTestPath = path.resolve(__filename);
const dependencyNames = ['lucide-react', 'react-dropzone'] as const;
const fontWeights = ['400', '500', '600', '700'] as const;
const requiredSubsets = ['latin', 'latin-ext', 'cyrillic', 'cyrillic-ext'] as const;

function sourceFilesUnder(directory: string): string[] {
    const files: string[] = [];

    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === 'dist') continue;

        const absolutePath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            files.push(...sourceFilesUnder(absolutePath));
        } else if (/\.(?:[cm]?[jt]sx?|css)$/.test(entry.name)) {
            files.push(absolutePath);
        }
    }

    return files;
}

describe('frontend dependency and Inter precache contract', () => {
    it('does not declare or import the retired direct dependencies', () => {
        const packageJson = JSON.parse(
            fs.readFileSync(path.join(frontendRoot, 'package.json'), 'utf8'),
        ) as { dependencies?: Record<string, string> };

        for (const dependencyName of dependencyNames) {
            expect(packageJson.dependencies).not.toHaveProperty(dependencyName);
        }

        const rootConfigFiles = fs
            .readdirSync(frontendRoot, { withFileTypes: true })
            .filter((entry) => entry.isFile() && /\.(?:[cm]?[jt]sx?|css)$/.test(entry.name))
            .map((entry) => path.join(frontendRoot, entry.name));
        const candidateFiles = [...sourceFilesUnder(path.join(frontendRoot, 'src')), ...rootConfigFiles]
            .filter((filePath) => path.resolve(filePath) !== contractTestPath);

        for (const filePath of candidateFiles) {
            const source = fs.readFileSync(filePath, 'utf8');
            for (const dependencyName of dependencyNames) {
                const escapedName = dependencyName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                const moduleSpecifier = new RegExp(
                    `(?:from\\s*|import\\s*(?:\\(\\s*)?|require\\s*\\(\\s*)['\"]${escapedName}(?:/[^'\"]*)?['\"]`,
                );
                expect(source, `${path.relative(frontendRoot, filePath)} imports ${dependencyName}`)
                    .not.toMatch(moduleSpecifier);
            }
        }
    });

    it('imports every required Inter subset explicitly for every supported weight', () => {
        const stylesheet = fs.readFileSync(path.join(frontendRoot, 'src/index.css'), 'utf8');
        const explicitImports = [...stylesheet.matchAll(
            /@import\s+['"]@fontsource\/inter\/([^'"]+)\.css['"]\s*;/g,
        )].map((match) => match[1]);
        const expectedImports = fontWeights.flatMap((weight) =>
            requiredSubsets.map((subset) => `${subset}-${weight}`));

        expect(explicitImports.sort()).toEqual(expectedImports.sort());
        expect(stylesheet).not.toMatch(/@fontsource\/inter\/(?:400|500|600|700)\.css/);
    });

    it.runIf(process.env.NERYTH_VERIFY_FONT_PRECACHE === '1')(
        'keeps only the required Inter subsets in the generated production precache',
        () => {
            const distDirectory = path.join(frontendRoot, 'dist');
            const serviceWorkerPath = path.join(distDirectory, 'sw-network-only-v4.js');
            const serviceWorker = fs.readFileSync(serviceWorkerPath, 'utf8');
            const precachedFonts = [...serviceWorker.matchAll(
                /assets\/(inter-[^'"\\]+\.woff2?)/g,
            )].map((match) => match[1]);
            const expectedPrefixes = fontWeights.flatMap((weight) =>
                requiredSubsets.map((subset) => `inter-${subset}-${weight}-normal-`));

            expect(new Set(precachedFonts).size).toBe(expectedPrefixes.length * 2);
            expect(precachedFonts).toHaveLength(expectedPrefixes.length * 2);
            expect(precachedFonts).not.toEqual(
                expect.arrayContaining([
                    expect.stringMatching(/^inter-(?:greek|greek-ext|vietnamese)-/),
                ]),
            );

            for (const expectedPrefix of expectedPrefixes) {
                const matchingAsset = precachedFonts.filter((font) => font.startsWith(expectedPrefix));
                expect(matchingAsset, `precache entries for ${expectedPrefix}`).toHaveLength(2);
                expect(matchingAsset.some((font) => font.endsWith('.woff'))).toBe(true);
                expect(matchingAsset.some((font) => font.endsWith('.woff2'))).toBe(true);
                for (const fontAsset of matchingAsset) {
                    expect(fs.existsSync(path.join(distDirectory, 'assets', fontAsset))).toBe(true);
                }
            }
        },
    );
});
