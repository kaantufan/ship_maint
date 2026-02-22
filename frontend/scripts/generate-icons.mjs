/**
 * PWA Icon Generator
 * Generates all required PNG icons from the SVG source.
 * Run: node scripts/generate-icons.mjs
 */
import sharp from 'sharp';
import { readFileSync, mkdirSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ICONS_DIR = resolve(__dirname, '../public/icons');
const SVG_PATH = resolve(ICONS_DIR, 'icon.svg');

// Read the SVG source
const svgBuffer = readFileSync(SVG_PATH);

// Icon sizes to generate
const icons = [
    { name: 'icon-72.png', size: 72 },
    { name: 'icon-96.png', size: 96 },
    { name: 'icon-128.png', size: 128 },
    { name: 'icon-144.png', size: 144 },
    { name: 'icon-152.png', size: 152 },
    { name: 'icon-192.png', size: 192 },
    { name: 'icon-384.png', size: 384 },
    { name: 'icon-512.png', size: 512 },
];

// Maskable icon: needs safe zone (10% padding inside)
// We render the SVG at 80% of the canvas and center it
const maskableIcons = [
    { name: 'icon-maskable-192.png', size: 192 },
    { name: 'icon-maskable-512.png', size: 512 },
];

// Apple touch icon
const appleIcons = [
    { name: 'apple-touch-icon.png', size: 180 },
];

async function generateIcon(svgBuf, outputPath, size) {
    await sharp(svgBuf)
        .resize(size, size, { fit: 'contain', background: { r: 30, g: 41, b: 59, alpha: 1 } })
        .png({ quality: 100, compressionLevel: 9 })
        .toFile(outputPath);
    console.log(`  ✓ ${outputPath} (${size}x${size})`);
}

async function generateMaskableIcon(svgBuf, outputPath, size) {
    // Maskable icons need safe zone: icon at 80% centered on background
    const innerSize = Math.round(size * 0.8);
    const padding = Math.round((size - innerSize) / 2);

    const innerPng = await sharp(svgBuf)
        .resize(innerSize, innerSize, { fit: 'contain', background: { r: 30, g: 41, b: 59, alpha: 1 } })
        .png()
        .toBuffer();

    await sharp({
        create: {
            width: size,
            height: size,
            channels: 4,
            background: { r: 30, g: 41, b: 59, alpha: 255 },
        },
    })
        .composite([{ input: innerPng, left: padding, top: padding }])
        .png({ quality: 100, compressionLevel: 9 })
        .toFile(outputPath);

    console.log(`  ✓ ${outputPath} (${size}x${size}, maskable)`);
}

async function main() {
    mkdirSync(ICONS_DIR, { recursive: true });
    console.log('Generating PWA icons from SVG...\n');

    // Standard icons
    for (const icon of icons) {
        await generateIcon(svgBuffer, resolve(ICONS_DIR, icon.name), icon.size);
    }

    // Maskable icons
    for (const icon of maskableIcons) {
        await generateMaskableIcon(svgBuffer, resolve(ICONS_DIR, icon.name), icon.size);
    }

    // Apple touch icons
    for (const icon of appleIcons) {
        await generateIcon(svgBuffer, resolve(ICONS_DIR, icon.name), icon.size);
    }

    console.log('\n✅ All icons generated successfully!');
}

main().catch(console.error);
