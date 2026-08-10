'use strict';

const imageSize = require('image-size');
const disabledImageTypes = Object.freeze(['icns', 'heif', 'jxl', 'jxl-stream']);
imageSize.disableTypes(disabledImageTypes);

const { getDefaultConfig } = require('expo/metro-config');
const { verifyBundledAssets } = require('./scripts/verify-bundled-assets.cjs');

const assetEvidence = verifyBundledAssets(__dirname);

const config = getDefaultConfig(__dirname);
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
