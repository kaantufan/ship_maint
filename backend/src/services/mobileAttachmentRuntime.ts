import fs from 'node:fs';
import path from 'node:path';

import { createMobileE2eAttachmentProvider } from './mobileE2eAttachmentProvider';
import type { MobileMalwareScanner, MobileMultipartProvider } from './mobileAttachmentService';

const MODE_SENTINEL = 'NERYTH_DISPOSABLE_MOBILE_E2E';
const AUDIT_SENTINEL = 'NERYTH_DISPOSABLE_AUDIT';
const E2E_KEYS = [
    'NERYTH_MOBILE_E2E_MODE',
    'NERYTH_MOBILE_E2E_MANIFEST',
    'NERYTH_MOBILE_E2E_RUN_NONCE',
    'NERYTH_MOBILE_E2E_STORAGE_ROOT',
    'NERYTH_MOBILE_E2E_UPLOAD_ORIGIN',
    'NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME',
    'NERYTH_MOBILE_E2E_CAPABILITY_SECRET_FILE',
] as const;

type RuntimeManifest = {
    schemaVersion: 1;
    runNonce: string;
    uploadHostname: string;
    uploadOrigin: string;
    storageRoot: string;
};

export type MobileAttachmentRuntime = {
    provider: MobileMultipartProvider;
    scanner: MobileMalwareScanner;
    allowedUploadHosts: string[];
};

function ownedFile(filePath: string, expectedMode: number): string {
    if (!path.isAbsolute(filePath)) throw new Error('Mobile E2E runtime files must use absolute paths');
    const parent = path.dirname(filePath);
    const parentStat = fs.lstatSync(parent);
    const fileStat = fs.lstatSync(filePath);
    if (!parentStat.isDirectory() || parentStat.isSymbolicLink() || (parentStat.mode & 0o777) !== 0o700
        || !fileStat.isFile() || fileStat.isSymbolicLink() || (fileStat.mode & 0o777) !== expectedMode) {
        throw new Error('Mobile E2E runtime file ownership or mode is invalid');
    }
    if (typeof process.getuid === 'function' && (parentStat.uid !== process.getuid() || fileStat.uid !== process.getuid())) {
        throw new Error('Mobile E2E runtime files must be owned by the current user');
    }
    return fs.realpathSync(filePath);
}

function outsideRepository(candidate: string): string {
    if (!path.isAbsolute(candidate)) throw new Error('Mobile E2E storage root must be absolute');
    const candidateStat = fs.lstatSync(candidate);
    if (!candidateStat.isDirectory() || candidateStat.isSymbolicLink()) {
        throw new Error('Mobile E2E storage root must be a non-symlink directory');
    }
    const repository = fs.realpathSync(path.resolve(__dirname, '../../..'));
    const real = fs.realpathSync(candidate);
    const relative = path.relative(repository, real);
    if (relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))) {
        throw new Error('Mobile E2E storage root must be outside the repository');
    }
    return real;
}

export function createMobileAttachmentRuntime(
    environment: NodeJS.ProcessEnv = process.env,
): MobileAttachmentRuntime | null {
    const configuredKeys = E2E_KEYS.filter((key) => Boolean(environment[key]));
    if (configuredKeys.length === 0) return null;
    const exactActivation = environment.NODE_ENV === 'development'
        && environment.ALLOW_AUDIT_FIXTURE === AUDIT_SENTINEL
        && environment.NERYTH_MOBILE_E2E_MODE === MODE_SENTINEL
        && configuredKeys.length === E2E_KEYS.length;
    if (!exactActivation) throw new Error('Partial or non-development mobile E2E attachment configuration is forbidden');

    const runNonce = environment.NERYTH_MOBILE_E2E_RUN_NONCE!;
    if (!/^[0-9a-f]{32,64}$/.test(runNonce)) throw new Error('Mobile E2E run nonce is invalid');
    const manifestPath = ownedFile(environment.NERYTH_MOBILE_E2E_MANIFEST!, 0o600);
    const secretPath = ownedFile(environment.NERYTH_MOBILE_E2E_CAPABILITY_SECRET_FILE!, 0o600);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as RuntimeManifest;
    const storageRoot = outsideRepository(environment.NERYTH_MOBILE_E2E_STORAGE_ROOT!);
    const storageStat = fs.lstatSync(storageRoot);
    if (!storageStat.isDirectory() || storageStat.isSymbolicLink() || (storageStat.mode & 0o777) !== 0o700) {
        throw new Error('Mobile E2E storage root must be a non-symlink 0700 directory');
    }
    const uploadHostname = environment.NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME!.trim().toLowerCase().replace(/\.$/, '');
    const uploadOrigin = new URL(environment.NERYTH_MOBILE_E2E_UPLOAD_ORIGIN!);
    if (uploadOrigin.protocol !== 'https:' || uploadOrigin.hostname.toLowerCase() !== uploadHostname
        || !uploadHostname.endsWith('.local') || uploadOrigin.username || uploadOrigin.password
        || uploadOrigin.pathname !== '/' || uploadOrigin.search || uploadOrigin.hash) {
        throw new Error('Mobile E2E upload origin must be a clean allowlisted HTTPS .local origin');
    }
    if (manifest.schemaVersion !== 1 || manifest.runNonce !== runNonce
        || manifest.uploadHostname !== uploadHostname || manifest.uploadOrigin !== uploadOrigin.toString()
        || fs.realpathSync(manifest.storageRoot) !== storageRoot) {
        throw new Error('Mobile E2E manifest does not match the active run');
    }
    const capabilitySecret = fs.readFileSync(secretPath, 'utf8').trim();
    if (Buffer.byteLength(capabilitySecret, 'utf8') < 32) throw new Error('Mobile E2E capability secret is too short');
    const runtime = createMobileE2eAttachmentProvider({
        runNonce,
        storageRoot,
        uploadBaseUrl: uploadOrigin.toString(),
        capabilitySecret,
    });
    return { ...runtime, allowedUploadHosts: [uploadHostname] };
}
