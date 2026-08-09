'use strict';

const imageSize = require('image-size');
const { getDefaultConfig } = require('expo/metro-config');
const { verifyBundledAssets } = require('./scripts/verify-bundled-assets.cjs');

const disabledImageTypes = Object.freeze(['icns', 'heif', 'jxl', 'jxl-stream']);
imageSize.disableTypes(disabledImageTypes);
const assetEvidence = verifyBundledAssets(__dirname);

const config = getDefaultConfig(__dirname);
// Expo Router ships package-internal XML toolbar icons. Repository assets remain
// stricter: the manifest verifier does not permit XML under mobile/assets.
const allowedAssetExtensions = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'xml', 'ttf', 'otf', 'mp3', 'mp4', 'pdf']);
config.resolver.assetExts = config.resolver.assetExts.filter((extension) => allowedAssetExtensions.has(extension));
Object.defineProperty(config, '__nerythAssetHardening', {
  configurable: false,
  enumerable: false,
  writable: false,
  value: Object.freeze({
    schemaVersion: 1,
    disabledImageTypes,
    manifestSha256: assetEvidence.manifestSha256,
    verifiedAssets: assetEvidence.assets,
  }),
});

module.exports = config;
