import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import sharp from '../../frontend/node_modules/sharp/lib/index.js';

const landingRoot = path.dirname(fileURLToPath(import.meta.url));
const mastersDir = path.join(landingRoot, 'private-media/masters');
const provenancePath = path.join(landingRoot, 'private-media/media-provenance.json');
const outputDir = path.join(landingRoot, 'public-src/media');
const socialOutput = path.join(landingRoot, 'public-src/meta/social-card.jpg');
const widths = Object.freeze([480, 768, 1200, 1500]);
const formats = Object.freeze(['avif', 'webp', 'jpg']);

const sharedPrompt = 'Photorealistic editorial documentary industrial maintenance photograph. Natural daylight, believable material texture, restrained film grain, warm neutral amber and petroleum palette. People are shown wide or over the shoulder with correct task-appropriate PPE; faces are not the main subject. No visible brand, logo, vehicle registration, serial number, screen text, watermark, customer evidence, certificate badge, success metric, science-fiction styling or studio-advertising polish.';

const assets = Object.freeze([
  {
    id: 'home-hero',
    original: 'exec-68e25c39-b684-4e2c-b635-f6a8660aa6d1.png',
    variant: 'B',
    subjectPrompt: 'Wide industrial plant-room scene with a technician inspecting unbranded equipment on the right side of frame and generous negative space on the left for landing-page copy.',
    rationale: 'Natural editorial light, technician to the right, usable left-side copy space.',
    alt: { tr: 'Endüstriyel ekipmanı gün ışığında kontrol eden teknisyen', en: 'Technician inspecting industrial equipment in natural daylight' },
    aspectRatio: '16:9',
    safeCrop: 'Copy-safe negative space at left; keep technician and inspected equipment in the right two-thirds.',
  },
  {
    id: 'product-field',
    original: 'exec-875ad644-53ec-4efd-9afb-1bb4e63f17cc.png',
    variant: 'A',
    subjectPrompt: 'A maintenance technician documenting the condition of industrial equipment with a mobile phone; the phone screen is turned away from the viewer.',
    rationale: 'Clear phone-based documentation action with screen turned away.',
    alt: { tr: 'Ekipman durumunu telefonla belgeleyen bakım teknisyeni', en: 'Maintenance technician documenting equipment condition with a phone' },
    aspectRatio: '4:3',
    safeCrop: 'Keep the technician, phone and inspected component inside the central seventy percent.',
  },
  {
    id: 'sector-default',
    original: 'exec-2fe3f4fb-6a1f-411d-9657-76af603c5a92.png',
    variant: 'A',
    subjectPrompt: 'A neutral general-maintenance scene with a technician inspecting an unbranded industrial electric motor.',
    rationale: 'Neutral motor inspection usable as a non-sector-specific maintenance scene.',
    alt: { tr: 'Endüstriyel motoru kontrol eden bakım teknisyeni', en: 'Maintenance technician inspecting an industrial motor' },
    aspectRatio: '4:3',
    safeCrop: 'Keep the motor and technician hands inside the central seventy percent.',
  },
  {
    id: 'sector-maritime',
    original: 'exec-125787bd-79f0-415a-8b8a-431bfdad0754.png',
    variant: 'A',
    subjectPrompt: 'A marine engineer performing a conservative visual inspection in a ship engine room, with pipes and machinery providing clear maritime context.',
    rationale: 'Strong engine-room context and safe full-body framing.',
    alt: { tr: 'Gemi makine dairesinde ekipmanı kontrol eden teknisyen', en: 'Technician inspecting equipment in a ship engine room' },
    aspectRatio: '4:3',
    safeCrop: 'Keep the technician full body and primary engine-room equipment in frame.',
  },
  {
    id: 'sector-aviation',
    original: 'exec-c96572b8-5635-4b92-81db-fad9bfea2575.png',
    variant: 'A',
    subjectPrompt: 'An aviation maintenance technician visually inspecting unbranded aircraft landing gear inside a clean hangar.',
    rationale: 'Clear landing-gear inspection without brand marks or questionable manipulation.',
    alt: { tr: 'Hangarda uçak iniş takımını kontrol eden teknisyen', en: 'Technician inspecting aircraft landing gear in a hangar' },
    aspectRatio: '4:3',
    safeCrop: 'Keep the landing gear and technician posture fully visible in the central frame.',
  },
  {
    id: 'sector-manufacturing',
    original: 'exec-dcd658d9-ef2e-4795-92b0-921c9757e142.png',
    variant: 'A',
    subjectPrompt: 'A manufacturing technician performing a visual condition check on unbranded production machinery in a working factory.',
    rationale: 'Recognisable production-equipment context without implying a LOTO workflow.',
    alt: { tr: 'Üretim ekipmanını kontrol eden fabrika teknisyeni', en: 'Factory technician inspecting production equipment' },
    aspectRatio: '4:3',
    safeCrop: 'Keep the technician and production machine controls in the central frame without readable text.',
  },
  {
    id: 'sector-facility',
    original: 'exec-5ce2f4a2-f1e8-4b4d-adff-c27e03009f39.png',
    variant: 'A',
    subjectPrompt: 'A facility-maintenance technician inspecting an air-handling unit in a commercial building mechanical room.',
    rationale: 'Mechanical-room and air-handling-unit context reads immediately and crops safely.',
    alt: { tr: 'Mekanik odada iklimlendirme ekipmanını kontrol eden teknisyen', en: 'Technician inspecting HVAC equipment in a mechanical room' },
    aspectRatio: '4:3',
    safeCrop: 'Keep the technician and air-handling-unit access area in the central frame.',
  },
  {
    id: 'sector-transportation',
    original: 'exec-70a16569-5dd9-441b-8a61-e5ffc61f77a2.png',
    variant: 'A',
    subjectPrompt: 'A fleet-workshop technician inspecting an unbranded vehicle on a lift, with no visible registration plate or manufacturer mark.',
    rationale: 'Fleet workshop context, face secondary, no plate or brand visible.',
    alt: { tr: 'Filo atölyesinde araç ekipmanını kontrol eden teknisyen', en: 'Technician inspecting vehicle equipment in a fleet workshop' },
    aspectRatio: '4:3',
    safeCrop: 'Keep the raised vehicle work area and technician inside the central frame.',
  },
  {
    id: 'sector-energy',
    original: 'exec-2c6a5077-169a-43ee-abc4-8246ed20bc57.png',
    variant: 'A',
    subjectPrompt: 'An energy-facility technician making a conservative visual inspection near closed electrical equipment, with all panels closed.',
    rationale: 'Broad energy-facility context, closed equipment and conservative action.',
    alt: { tr: 'Enerji tesisinde kapalı ekipmanı kontrol eden teknisyen', en: 'Technician inspecting closed equipment at an energy facility' },
    aspectRatio: '4:3',
    safeCrop: 'Keep the technician and closed equipment in frame; preserve safe clearance.',
  },
  {
    id: 'sector-telecommunications',
    original: 'exec-db44ac99-54ee-4ed5-af12-184d02c635f3.png',
    variant: 'B',
    subjectPrompt: 'A telecommunications technician inspecting an outdoor base-station equipment cabinet with generic, unbranded components and no readable labels.',
    rationale: 'Outdoor base-station cabinet is more sector-specific than a generic server rack.',
    alt: { tr: 'Baz istasyonu ekipman kabinini kontrol eden teknisyen', en: 'Technician inspecting a base-station equipment cabinet' },
    aspectRatio: '4:3',
    safeCrop: 'Keep the outdoor cabinet and technician inside the central seventy percent.',
  },
  {
    id: 'sector-agriculture',
    original: 'exec-9af7648c-c828-44df-b40e-9f140e46b5cb.png',
    variant: 'A',
    subjectPrompt: 'An agricultural-equipment technician inspecting an unbranded tractor or farm machine inside a practical workshop.',
    rationale: 'Clearly agricultural equipment and stronger PPE than the irrigation alternate.',
    alt: { tr: 'Tarım ekipmanını atölyede kontrol eden teknisyen', en: 'Technician inspecting agricultural equipment in a workshop' },
    aspectRatio: '4:3',
    safeCrop: 'Keep the technician and recognisable farm equipment in the central frame.',
  },
  {
    id: 'sector-construction',
    original: 'exec-54cda0a1-c79d-48c2-9fe2-1c629ab9df8f.png',
    variant: 'A',
    subjectPrompt: 'A high-visibility construction-equipment technician visually inspecting a stationary unbranded excavator with the machine at rest.',
    rationale: 'Hi-vis PPE and a clear inspection moment with the machine at rest.',
    alt: { tr: 'Duran iş makinesini kontrol eden saha teknisyeni', en: 'Field technician inspecting stationary construction equipment' },
    aspectRatio: '4:3',
    safeCrop: 'Keep the technician and inspected excavator component inside the central frame.',
  },
  {
    id: 'sector-water',
    original: 'exec-bdc6bef3-49f5-496a-b17d-0afb3399eee2.png',
    variant: 'B',
    subjectPrompt: 'A water-treatment maintenance technician inspecting a pump and valve assembly inside a clean pump station.',
    rationale: 'Clean pump-station context, strong crop safety and no distracting artefacts.',
    alt: { tr: 'Pompa istasyonunda vana ve pompayı kontrol eden teknisyen', en: 'Technician inspecting a valve and pump in a pump station' },
    aspectRatio: '4:3',
    safeCrop: 'Keep the pump, valve and technician inside the central frame.',
  },
]);

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function dimensionsFor(asset, width) {
  return asset.aspectRatio === '16:9'
    ? { width, height: Math.round(width * 9 / 16) }
    : { width, height: Math.round(width * 3 / 4) };
}

function derivativeFile(id, width, format) {
  return `${id}-${width}.${format}`;
}

async function encodeDerivative({ masterPath, outputPath, width, height, format }) {
  let pipeline = sharp(masterPath, { failOn: 'warning' })
    .rotate()
    .resize(width, height, { fit: 'cover', position: 'centre', kernel: sharp.kernel.lanczos3 })
    .removeAlpha();

  if (format === 'avif') pipeline = pipeline.avif({ quality: 40, effort: 6, chromaSubsampling: '4:2:0' });
  else if (format === 'webp') pipeline = pipeline.webp({ quality: 56, effort: 6, smartSubsample: true });
  else pipeline = pipeline.jpeg({ quality: 58, chromaSubsampling: '4:2:0', progressive: true, optimiseCoding: true });

  await pipeline.toFile(outputPath);
}

async function assertExactMasters() {
  const files = (await readdir(mastersDir, { withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
  const expected = assets.map((asset) => `${asset.id}.png`).sort();
  if (JSON.stringify(files) !== JSON.stringify(expected)) {
    throw new Error(`Private media master set mismatch: ${files.join(', ')}`);
  }
}

export async function generateMedia() {
  await assertExactMasters();
  await rm(outputDir, { recursive: true, force: true });
  await mkdir(outputDir, { recursive: true });
  await mkdir(path.dirname(socialOutput), { recursive: true });

  const manifestAssets = [];
  for (const asset of assets) {
    const masterPath = path.join(mastersDir, `${asset.id}.png`);
    const masterBytes = await readFile(masterPath);
    const derivatives = [];
    for (const width of widths) {
      const dimensions = dimensionsFor(asset, width);
      for (const format of formats) {
        const file = derivativeFile(asset.id, width, format);
        const outputPath = path.join(outputDir, file);
        await encodeDerivative({ masterPath, outputPath, ...dimensions, format });
        const bytes = await readFile(outputPath);
        derivatives.push({
          file: `media/${file}`,
          format: format === 'jpg' ? 'jpeg' : format,
          ...dimensions,
          bytes: bytes.length,
          sha256: sha256(bytes),
        });
      }
    }

    manifestAssets.push({
      id: asset.id,
      source: 'openai-imagegen',
      kind: 'ai-representative',
      originalGeneratedFile: asset.original,
      generationPrompt: { shared: sharedPrompt, subject: asset.subjectPrompt },
      selectedVariant: asset.variant,
      selectionRationale: asset.rationale,
      selectionRubric: {
        believableAnatomyAndMachinery: true,
        taskAppropriatePpeAndSafePosture: true,
        visibleBrandTextSerialOrWatermark: false,
        paletteConsistent: true,
        desktopAndMobileCropSafe: true,
        impliesUnavailableCapability: false,
      },
      alt: asset.alt,
      aspectRatio: asset.aspectRatio,
      safeCrop: asset.safeCrop,
      masterSha256: sha256(masterBytes),
      containsCustomerData: false,
      containsEmbeddedText: false,
      reviewStatus: 'approved',
      reviewedBy: 'Neryth design QA',
      reviewedAt: '2026-07-14',
      derivatives,
    });
  }

  const socialMaster = path.join(mastersDir, 'home-hero.png');
  await sharp(socialMaster, { failOn: 'warning' })
    .rotate()
    .resize(1200, 630, { fit: 'cover', position: 'centre', kernel: sharp.kernel.lanczos3 })
    .removeAlpha()
    .jpeg({ quality: 58, chromaSubsampling: '4:2:0', progressive: true, optimiseCoding: true })
    .toFile(socialOutput);
  const socialBytes = await readFile(socialOutput);
  const social = {
    id: 'social-card',
    sourceAssetId: 'home-hero',
    file: 'meta/social-card.jpg',
    format: 'jpeg',
    width: 1200,
    height: 630,
    bytes: socialBytes.length,
    sha256: sha256(socialBytes),
    containsEmbeddedText: false,
  };

  const manifest = {
    schemaVersion: 2,
    generatedBy: 'scripts/landing/generate-media.mjs',
    derivativeWidths: widths,
    assets: manifestAssets,
    social,
  };
  await writeFile(provenancePath, `${JSON.stringify(manifest, null, 2)}\n`);

  return {
    assets: manifestAssets.length,
    derivatives: manifestAssets.reduce((total, asset) => total + asset.derivatives.length, 0),
    bytes: (await Promise.all((await readdir(outputDir)).map(async (file) => (await stat(path.join(outputDir, file))).size))).reduce((sum, size) => sum + size, 0) + socialBytes.length,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await generateMedia();
  console.log(`Generated ${result.derivatives} derivatives for ${result.assets} landing media assets (${result.bytes} bytes)`);
}
