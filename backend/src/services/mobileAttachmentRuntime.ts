import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';

import { createMobileE2eAttachmentProvider } from './mobileE2eAttachmentProvider';
import type { MobileMalwareScanner, MobileMultipartProvider } from './mobileAttachmentService';
import { validateStorageStartup } from '../config/storage';
import { getMalwareScannerConfig } from '../config/malwareScanner';
import { resolveStorageBudgetHardLimit } from '../config';
import { createLocalPrivateWriteBudget, getS3PrivateObjectStore } from './storageService';
import { createMobileLocalAttachmentProvider, type MobileLocalPartInput } from './mobileLocalAttachmentProvider';
import { createMobileS3AttachmentProvider } from './mobileS3AttachmentProvider';
import { createMobileMalwareScanner } from './mobileMalwareScanner';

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
    'NERYTH_MOBILE_E2E_NATIVE_PLATFORM',
] as const;

const MOBILE_E2E_DATABASE_PREFIX = 'neryth_mobile_push_race_';
const MOBILE_AUTH_LOGIN_MAX = 5 as const;
const MOBILE_NATIVE_E2E_LOGIN_MAX = 12 as const;
const NATIVE_PLATFORMS = ['IOS_SIMULATOR', 'ANDROID_EMULATOR'] as const;
const MOBILE_E2E_ATTESTATION: unique symbol = Symbol('neryth.disposable.mobile.e2e.attestation');
const attestationRegistry = new WeakSet<object>();
const nativeAttestationRegistry = new WeakSet<object>();
const mobileE2eRunBase = fs.existsSync('/private/tmp') ? '/private/tmp' : '/tmp';

export type MobileE2eNativePlatform = 'NONE' | typeof NATIVE_PLATFORMS[number];

type RuntimeManifest = {
    schemaVersion: 2;
    runNonce: string;
    databaseFingerprint: string;
    nativePlatform: MobileE2eNativePlatform;
    uploadHostname: string;
    uploadOrigin: string;
    storageRoot: string;
};

export type DisposableMobileE2eAttestation = {
    readonly [MOBILE_E2E_ATTESTATION]: true;
};

export type MobileAuthLimiterPolicy = {
    loginMax: typeof MOBILE_AUTH_LOGIN_MAX | typeof MOBILE_NATIVE_E2E_LOGIN_MAX;
};

export type MobileAttachmentRuntime = {
    provider: MobileMultipartProvider;
    scanner: MobileMalwareScanner;
    allowedUploadHosts: string[];
    receivePart?: (input: MobileLocalPartInput) => Promise<{ etag: string }>;
    authorizePart?: (input: Omit<MobileLocalPartInput, 'body' | 'signal'>) => void;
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

function ownedDirectory(directory: string, label: string): string {
    if (!path.isAbsolute(directory)) throw new Error(`Mobile E2E ${label} must use an absolute path`);
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o777) !== 0o700) {
        throw new Error(`Mobile E2E ${label} must be a non-symlink 0700 directory`);
    }
    if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
        throw new Error(`Mobile E2E ${label} must be owned by the current user`);
    }
    const real = fs.realpathSync(directory);
    if (real !== path.resolve(directory)) throw new Error(`Mobile E2E ${label} must not resolve through a symlink`);
    return real;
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

function databaseIdentity(environment: NodeJS.ProcessEnv, runNonce: string): {
    databaseName: string;
    databaseFingerprint: string;
} {
    const databaseUrl = environment.DATABASE_URL;
    const databaseFingerprint = environment.AUDIT_DB_FINGERPRINT;
    if (!databaseUrl) throw new Error('Mobile E2E database URL is required for the attested runtime');
    if (!databaseFingerprint || !/^[0-9a-f]{64}$/.test(databaseFingerprint)) {
        throw new Error('Mobile E2E database fingerprint is invalid');
    }
    let parsed: URL;
    try {
        parsed = new URL(databaseUrl);
    } catch {
        throw new Error('Mobile E2E database URL is invalid');
    }
    const databaseName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
    const expectedDatabaseName = `${MOBILE_E2E_DATABASE_PREFIX}${runNonce.slice(0, 12)}`;
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)
        || parsed.hostname !== '127.0.0.1'
        || databaseName !== expectedDatabaseName) {
        throw new Error(`Mobile E2E database must be loopback PostgreSQL named ${expectedDatabaseName}`);
    }
    return { databaseName, databaseFingerprint };
}

type MobileE2eRuntimeConfiguration = {
    attestation: DisposableMobileE2eAttestation;
    nativePlatform: MobileE2eNativePlatform;
    runNonce: string;
    databaseName: string;
    databaseFingerprint: string;
    storageRoot: string;
    uploadHostname: string;
    uploadOrigin: string;
    capabilitySecret: string;
};

const defaultEnvironment = process.env;
const UNINITIALIZED = Symbol('neryth.disposable.mobile.e2e.uninitialized');
let defaultRuntimeConfiguration: MobileE2eRuntimeConfiguration | null | typeof UNINITIALIZED = UNINITIALIZED;

function validateMobileE2eRuntimeConfiguration(environment: NodeJS.ProcessEnv): MobileE2eRuntimeConfiguration | null {
    const configuredKeys = E2E_KEYS.filter((key) => Boolean(environment[key]));
    if (configuredKeys.length === 0) return null;
    const exactActivation = environment.NODE_ENV === 'development'
        && environment.ALLOW_AUDIT_FIXTURE === AUDIT_SENTINEL
        && environment.NERYTH_MOBILE_E2E_MODE === MODE_SENTINEL
        && configuredKeys.length === E2E_KEYS.length;
    if (!exactActivation) throw new Error('Partial or non-development mobile E2E attachment configuration is forbidden');

    const runNonce = environment.NERYTH_MOBILE_E2E_RUN_NONCE!;
    if (!/^[0-9a-f]{32,64}$/.test(runNonce)) throw new Error('Mobile E2E run nonce is invalid');
    const nativePlatform = environment.NERYTH_MOBILE_E2E_NATIVE_PLATFORM!;
    if (!(['NONE', ...NATIVE_PLATFORMS] as string[]).includes(nativePlatform)) {
        throw new Error('Mobile E2E native platform is invalid');
    }
    const manifestPath = ownedFile(environment.NERYTH_MOBILE_E2E_MANIFEST!, 0o600);
    const runRoot = ownedDirectory(path.dirname(manifestPath), 'run root');
    const expectedRunRoot = path.join(fs.realpathSync(mobileE2eRunBase), `neryth-mobile-e2e.${runNonce}`);
    if (runRoot !== expectedRunRoot || manifestPath !== path.join(runRoot, 'manifest.json')) {
        throw new Error('Mobile E2E manifest must be the active run root manifest');
    }
    const secretPath = ownedFile(environment.NERYTH_MOBILE_E2E_CAPABILITY_SECRET_FILE!, 0o600);
    const secretRoot = ownedDirectory(path.dirname(secretPath), 'secret root');
    if (secretRoot !== path.join(runRoot, 'secrets') || secretPath !== path.join(secretRoot, 'capability_secret')) {
        throw new Error('Mobile E2E capability secret must be in the active run secret root');
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as RuntimeManifest;
    const storageRoot = outsideRepository(environment.NERYTH_MOBILE_E2E_STORAGE_ROOT!);
    ownedDirectory(storageRoot, 'storage root');
    if (storageRoot !== path.join(runRoot, 'storage')) {
        throw new Error('Mobile E2E storage root must be the active run storage root');
    }
    const { databaseName, databaseFingerprint } = databaseIdentity(environment, runNonce);
    const uploadHostname = environment.NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME!.trim().toLowerCase().replace(/\.$/, '');
    const uploadOrigin = new URL(environment.NERYTH_MOBILE_E2E_UPLOAD_ORIGIN!);
    if (uploadOrigin.protocol !== 'https:' || uploadOrigin.hostname.toLowerCase() !== uploadHostname
        || !uploadHostname.endsWith('.local') || uploadOrigin.username || uploadOrigin.password
        || uploadOrigin.pathname !== '/' || uploadOrigin.search || uploadOrigin.hash) {
        throw new Error('Mobile E2E upload origin must be a clean allowlisted HTTPS .local origin');
    }
    if (manifest.schemaVersion !== 2 || manifest.runNonce !== runNonce
        || manifest.databaseFingerprint !== databaseFingerprint
        || manifest.nativePlatform !== nativePlatform
        || manifest.uploadHostname !== uploadHostname || manifest.uploadOrigin !== uploadOrigin.toString()
        || fs.realpathSync(manifest.storageRoot) !== storageRoot) {
        throw new Error('Mobile E2E manifest does not match the active run');
    }
    const capabilitySecret = fs.readFileSync(secretPath, 'utf8').trim();
    if (Buffer.byteLength(capabilitySecret, 'utf8') < 32) throw new Error('Mobile E2E capability secret is too short');
    const attestation = Object.freeze({ [MOBILE_E2E_ATTESTATION]: true }) as DisposableMobileE2eAttestation;
    attestationRegistry.add(attestation);
    if (nativePlatform !== 'NONE') nativeAttestationRegistry.add(attestation);
    return Object.freeze({
        attestation,
        nativePlatform: nativePlatform as MobileE2eNativePlatform,
        runNonce,
        databaseName,
        databaseFingerprint,
        storageRoot,
        uploadHostname,
        uploadOrigin: uploadOrigin.toString(),
        capabilitySecret,
    });
}

function mobileE2eRuntimeConfiguration(environment: NodeJS.ProcessEnv): MobileE2eRuntimeConfiguration | null {
    if (environment !== defaultEnvironment) return validateMobileE2eRuntimeConfiguration(environment);
    if (defaultRuntimeConfiguration === UNINITIALIZED) {
        defaultRuntimeConfiguration = validateMobileE2eRuntimeConfiguration(defaultEnvironment);
    }
    return defaultRuntimeConfiguration;
}

export function createDisposableMobileE2eAttestation(
    environment: NodeJS.ProcessEnv = process.env,
): DisposableMobileE2eAttestation | null {
    const configuration = mobileE2eRuntimeConfiguration(environment);
    return configuration?.attestation ?? null;
}

export function mobileAuthLimiterPolicy(
    attestation: DisposableMobileE2eAttestation | null | undefined,
): MobileAuthLimiterPolicy {
    return {
        loginMax: attestation !== null && attestation !== undefined
            && attestationRegistry.has(attestation) && nativeAttestationRegistry.has(attestation)
            ? MOBILE_NATIVE_E2E_LOGIN_MAX : MOBILE_AUTH_LOGIN_MAX,
    };
}

export function createMobileAttachmentRuntime(
    environment: NodeJS.ProcessEnv = process.env,
): MobileAttachmentRuntime | null {
    if (environment === defaultEnvironment && defaultAttachmentRuntime !== UNINITIALIZED) return defaultAttachmentRuntime;
    const configuration = mobileE2eRuntimeConfiguration(environment);
    const normalKeys = ['MOBILE_ATTACHMENT_PROVIDER', 'MOBILE_ATTACHMENT_UPLOAD_ORIGIN', 'MOBILE_ATTACHMENT_CAPABILITY_SECRET'];
    const normalConfigured = normalKeys.some(key => Boolean(environment[key]?.trim()));
    if (configuration && normalConfigured) throw new Error('Normal and disposable mobile providers cannot be combined');
    if (!configuration) {
        const normal = normalConfigured ? createNormalRuntime(environment) : null;
        if (environment === defaultEnvironment) defaultAttachmentRuntime = normal;
        return normal;
    }
    const runtime = createMobileE2eAttachmentProvider({
        runNonce: configuration.runNonce,
        storageRoot: configuration.storageRoot,
        uploadBaseUrl: configuration.uploadOrigin,
        capabilitySecret: configuration.capabilitySecret,
    });
    const result = { ...runtime, allowedUploadHosts: [configuration.uploadHostname] };
    if (environment === defaultEnvironment) defaultAttachmentRuntime = result;
    return result;
}

let defaultAttachmentRuntime: MobileAttachmentRuntime | null | typeof UNINITIALIZED = UNINITIALIZED;

function normalSharedStorageRoot(directory: string): string {
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o022) !== 0
        || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) {
        throw new Error('Normal mobile shared storage must be owned and not writable by group or others');
    }
    const real = fs.realpathSync(directory);
    if (real !== path.resolve(directory)) throw new Error('Normal mobile shared storage must not resolve through a symlink');
    return real;
}

function createNormalRuntime(environment: NodeJS.ProcessEnv): MobileAttachmentRuntime {
    const kind = environment.MOBILE_ATTACHMENT_PROVIDER;
    if ((kind !== 'local' && kind !== 's3')
        || !environment.MOBILE_ATTACHMENT_UPLOAD_ORIGIN
        || !environment.MOBILE_ATTACHMENT_CAPABILITY_SECRET
        || !environment.CLAMAV_HOST) throw new Error('Normal mobile attachment configuration is incomplete');
    const storage = validateStorageStartup(environment);
    if (storage.provider !== kind) throw new Error(`Normal mobile ${kind.toUpperCase()} attachments require STORAGE_PROVIDER=${kind}`);
    const origin = new URL(environment.MOBILE_ATTACHMENT_UPLOAD_ORIGIN);
    const hostname = origin.hostname.toLowerCase();
    const allowedUploadHosts = (environment.MOBILE_ATTACHMENT_UPLOAD_HOSTS ?? '')
        .split(',').map(host => host.trim().toLowerCase()).filter(Boolean);
    if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/'
        || origin.search || origin.hash || net.isIP(hostname) || hostname === 'localhost'
        || hostname.endsWith('.localhost') || !allowedUploadHosts.includes(hostname)) {
        throw new Error('Normal mobile uploads require an explicit allowlisted HTTPS DNS origin');
    }
    const secret = environment.MOBILE_ATTACHMENT_CAPABILITY_SECRET;
    if (Buffer.byteLength(secret, 'utf8') < 32 || secret === environment.JWT_SECRET
        || secret === environment.SIGNED_URL_SECRET || secret === environment.ADMIN_JWT_SECRET) {
        throw new Error('Normal mobile capability secret must be strong and isolated');
    }
    const scannerConfig = getMalwareScannerConfig(environment);
    const runtime = kind === 's3'
        ? createMobileS3AttachmentProvider({
            ...getS3PrivateObjectStore(), uploadBaseUrl: origin.toString(),
            capabilitySecret: secret, maxFileBytes: scannerConfig.maxBytes,
        })
        : createNormalLocalProvider(environment, storage, origin, secret, scannerConfig.maxBytes);
    return {
        provider: runtime.provider, receivePart: runtime.receivePart, authorizePart: runtime.authorizePart,
        scanner: createMobileMalwareScanner({ reader: { openRead: runtime.openRead }, config: scannerConfig }),
        allowedUploadHosts: [hostname],
    };
}

function createNormalLocalProvider(
    environment: NodeJS.ProcessEnv, storage: ReturnType<typeof validateStorageStartup>,
    origin: URL, secret: string, maxFileBytes: number,
) {
    if (!path.isAbsolute(storage.uploadDir)) throw new Error('Normal mobile storage requires an absolute UPLOAD_DIR');
    const root = normalSharedStorageRoot(storage.uploadDir);
    const withWriteBudget = createLocalPrivateWriteBudget({
        storageRoot: root, productionMode: environment.NODE_ENV === 'production',
        productionEnabled: storage.localProductionEnabled,
        hardLimitBytes: resolveStorageBudgetHardLimit(environment.STORAGE_BUDGET_HARD_LIMIT_BYTES),
    });
    const mobileRoot = path.join(root, 'mobile-private');
    try { fs.mkdirSync(mobileRoot, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    ownedDirectory(mobileRoot, 'normal private storage');
    return createMobileLocalAttachmentProvider({
        storageRoot: mobileRoot, uploadBaseUrl: origin.toString(),
        capabilitySecret: secret, maxFileBytes, withWriteBudget,
    });
}
