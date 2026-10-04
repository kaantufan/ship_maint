'use strict';

/* global __dirname */

const path = require('node:path');
const staticExpoConfig = require('./app.json').expo;
const { PRODUCTION_PROFILES, validateReleaseConfig } = require('./scripts/verify-release-config.cjs');

module.exports = ({ config }) => {
  const profile = process.env.EAS_BUILD_PROFILE;
  if (PRODUCTION_PROFILES.includes(profile)) {
    const validation = validateReleaseConfig(process.env, {
      platform: process.env.EAS_BUILD_PLATFORM,
      root: __dirname,
      // EAS exposes built-in platform variables and secret files only on the
      // build runner. The pre-install CLI gate always requires both inputs.
      requireWorkerInputs: process.env.EAS_BUILD === 'true',
    });
    if (!validation.ok) {
      throw new Error(`Neryth release configuration rejected: ${validation.errors.join(', ')}`);
    }
  }

  const projectId = process.env.EXPO_PUBLIC_NERYTH_EAS_PROJECT_ID;
  const googleServicesFile = process.env.GOOGLE_SERVICES_JSON;
  const base = { ...staticExpoConfig, ...config };
  return {
    ...base,
    ...(projectId ? { extra: { ...base.extra, eas: { ...base.extra?.eas, projectId } } } : {}),
    ...(googleServicesFile ? {
      android: {
        ...base.android,
        googleServicesFile: path.isAbsolute(googleServicesFile)
          ? googleServicesFile
          : path.resolve(__dirname, googleServicesFile),
      },
    } : {}),
  };
};
