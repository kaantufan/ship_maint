import { MOBILE_APP } from './config.mjs';

// Root-relative URL space served by the Caddyfile's /downloads/android/*.apk route.
// It lives outside the generated tree on purpose: the APK is never part of landing_page/.
export const ANDROID_DOWNLOAD_DIR = '/downloads/android/';

const FILE_NAME = /^neryth-cmms-(\d+\.\d+\.\d+)-(\d+)\.apk$/;

function fail(message) {
  throw new Error(`Mobile app data invalid: ${message}`);
}

export function androidHref(app = MOBILE_APP) {
  return `${ANDROID_DOWNLOAD_DIR}${app.android.fileName}`;
}

export function validateMobileApp(app = MOBILE_APP) {
  const { fileName, version, build, sizeBytes, sha256, minAndroid } = app?.android ?? {};
  const named = typeof fileName === 'string' ? FILE_NAME.exec(fileName) : null;
  if (!named) fail('android.fileName must look like neryth-cmms-<version>-<build>.apk');
  if (named[1] !== version || Number(named[2]) !== build) fail('android.fileName must carry the same version and build as the data');
  if (!Number.isSafeInteger(build) || build < 1) fail('android.build must be a positive integer');
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1_000_000) fail('android.sizeBytes must be a byte count');
  if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) fail('android.sha256 must be 64 lowercase hex characters');
  if (!Number.isSafeInteger(minAndroid) || minAndroid < 5) fail('android.minAndroid must be an Android major version');
  return Object.freeze({ href: androidHref(app) });
}

const sizeLabel = (bytes, locale) => {
  const megabytes = (bytes / 1_000_000).toFixed(1);
  return `${locale === 'tr' ? megabytes.replace('.', ',') : megabytes} MB`;
};

export function applyMobileApp(body, locale, app = MOBILE_APP) {
  validateMobileApp(app);
  const { android } = app;
  const replacements = {
    '{{ANDROID_HREF}}': androidHref(app),
    '{{ANDROID_FILE}}': android.fileName,
    '{{ANDROID_VERSION}}': `${android.version} (${locale === 'tr' ? 'yapı' : 'build'} ${android.build})`,
    '{{ANDROID_SIZE}}': sizeLabel(android.sizeBytes, locale),
    '{{ANDROID_MIN}}': String(android.minAndroid),
    '{{ANDROID_SHA256}}': android.sha256,
  };
  let rendered = body;
  for (const [token, value] of Object.entries(replacements)) rendered = rendered.replaceAll(token, value);
  if (/\{\{[A-Z0-9_]+\}\}/.test(rendered)) throw new Error('Mobile page contains an unresolved app token');
  return rendered;
}

// Reads the finished page back, so a hand-written link, checksum or size that drifted
// from MOBILE_APP fails the build instead of shipping a download that cannot match.
export function assertMobilePage(html, locale, app = MOBILE_APP) {
  const expectedHref = androidHref(app);
  const hrefs = [...html.matchAll(/\bhref="(\/downloads\/[^"]*)"/g)].map((match) => match[1]);
  if (hrefs.length === 0 || hrefs.some((href) => href !== expectedHref)) {
    fail(`mobile page download links ${JSON.stringify(hrefs)} must all equal ${expectedHref}`);
  }
  const visible = html.replace(/<[^>]+>/g, ' ');
  for (const [label, value] of [
    ['file name', app.android.fileName],
    ['SHA-256', app.android.sha256],
    ['size', sizeLabel(app.android.sizeBytes, locale)],
  ]) {
    if (!visible.includes(value)) fail(`mobile page does not show the ${label} ${value}`);
  }
  if ((html.match(/[a-f0-9]{64}/g) ?? []).some((hash) => hash !== app.android.sha256)) fail('mobile page shows a different SHA-256');
}
