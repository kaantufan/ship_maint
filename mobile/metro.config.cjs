'use strict';

const path = require('node:path');

const imageSize = require('image-size');
const disabledImageTypes = Object.freeze(['icns', 'heif', 'jxl', 'jxl-stream']);
imageSize.disableTypes(disabledImageTypes);

const { getDefaultConfig } = require('expo/metro-config');
const { verifyBundledAssets } = require('./scripts/verify-bundled-assets.cjs');

const assetEvidence = verifyBundledAssets(__dirname);

const config = getDefaultConfig(__dirname);
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (!context.dev && moduleName === '@/e2e/developmentE2e') {
    return context.resolveRequest(
      context,
      path.join(__dirname, 'src/e2e/developmentE2e.disabled.ts'),
      platform,
    );
  }
  return context.resolveRequest(context, moduleName, platform);
};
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
