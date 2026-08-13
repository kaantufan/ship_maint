'use strict';

const path = require('node:path');

const imageSize = require('image-size');
const disabledImageTypes = Object.freeze(['icns', 'heif', 'jxl', 'jxl-stream']);
imageSize.disableTypes(disabledImageTypes);

const { getDefaultConfig } = require('expo/metro-config');
const { verifyBundledAssets } = require('./scripts/verify-bundled-assets.cjs');

const MODE_SENTINEL = 'NERYTH_DISPOSABLE_MOBILE_E2E';
const UNLOCK_SENTINEL = 'NERYTH_DISPOSABLE_SIMULATOR_UNLOCK';
const ANDROID_EMBEDDED_SENTINEL = 'NERYTH_DISPOSABLE_ANDROID_EMBEDDED_DEBUG';
const ANDROID_BUILD_SENTINEL = 'NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE_BUILD';

function shouldResolveDisposableE2e(input) {
  if (input.moduleName !== '@/e2e/developmentE2e') return true;
  if (input.dev === true) return true;
  return input.platform === 'android'
    && input.env.EXPO_PUBLIC_NERYTH_E2E_SENTINEL === MODE_SENTINEL
    && input.env.EXPO_PUBLIC_NERYTH_E2E_SIMULATOR_UNLOCK === UNLOCK_SENTINEL
    && input.env.EXPO_PUBLIC_NERYTH_ANDROID_E2E_EMBEDDED_DEBUG === ANDROID_EMBEDDED_SENTINEL
    && input.env.NERYTH_MOBILE_E2E_ANDROID_BUNDLE_SENTINEL === ANDROID_BUILD_SENTINEL;
}

const assetEvidence = verifyBundledAssets(__dirname);

const config = getDefaultConfig(__dirname);
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (!shouldResolveDisposableE2e({
    dev: context.dev,
    moduleName,
    platform,
    env: process.env,
  })) {
    return context.resolveRequest(
      context,
      path.join(__dirname, 'src/e2e/developmentE2e.disabled.ts'),
      platform,
    );
  }
  return context.resolveRequest(context, moduleName, platform);
};
Object.defineProperty(config, '__nerythShouldResolveDisposableE2e', {
  configurable: false,
  enumerable: false,
  writable: false,
  value: shouldResolveDisposableE2e,
});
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
