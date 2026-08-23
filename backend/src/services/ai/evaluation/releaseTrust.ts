import { spawnSync } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import {
    chmod,
    lstat,
    mkdir,
    mkdtemp,
    open,
    realpath,
    rm,
    writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const EXACT_COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/;
export const TRUSTED_AI_QUALITY_ALLOWED_SIGNERS_PATH =
    '/private/etc/neryth/ai-quality/allowed_signers';
export const AI_QUALITY_EXTERNAL_ARTIFACT_ROOT_PREFIX =
    'neryth-ai-quality-artifacts-v1';

const AI_QUALITY_SIGNER_PRINCIPAL = 'neryth-ai-quality-release';
const AI_QUALITY_SIGNATURE_NAMESPACE = 'neryth-ai-quality-release-v1';
const TRUSTED_SSH_KEYGEN_PATH = '/usr/bin/ssh-keygen';
const TRUSTED_GIT_PATH = process.platform === 'darwin'
    ? '/Library/Developer/CommandLineTools/usr/bin/git'
    : '/usr/bin/git';

function pathIsWithin(rootPath: string, candidatePath: string): boolean {
    const relative = path.relative(rootPath, candidatePath);
    return relative === ''
        || (!path.isAbsolute(relative)
            && relative !== '..'
            && !relative.startsWith(`..${path.sep}`));
}

function assertAbsoluteNormalizedPath(filePath: string, label: string): void {
    if (!path.isAbsolute(filePath) || path.normalize(filePath) !== filePath) {
        throw new Error(`${label} path must be absolute and normalized`);
    }
}

export async function assertLexicalPathOutsideSourceCheckout(
    repositoryRoot: string,
    filePath: string,
    label: string,
): Promise<void> {
    assertAbsoluteNormalizedPath(filePath, label);
    const canonicalRepositoryRoot = await realpath(repositoryRoot);
    if (pathIsWithin(canonicalRepositoryRoot, filePath)) {
        throw new Error(`${label} must be outside the source checkout`);
    }
}

export async function assertCanonicalPathOutsideSourceCheckout(
    repositoryRoot: string,
    filePath: string,
    label: string,
): Promise<string> {
    await assertLexicalPathOutsideSourceCheckout(repositoryRoot, filePath, label);
    const canonicalRepositoryRoot = await realpath(repositoryRoot);
    const canonicalPath = await realpath(filePath).catch(() => '');
    if (!canonicalPath) throw new Error(`${label} is unavailable`);
    if (canonicalPath !== filePath || pathIsWithin(canonicalRepositoryRoot, canonicalPath)) {
        throw new Error(`${label} must be canonical and outside the source checkout`);
    }
    return canonicalPath;
}

export async function assertOwnerOnlyAiQualityDirectory(
    directoryPath: string,
    label: string,
): Promise<void> {
    const stat = await lstat(directoryPath).catch(() => null);
    const processUid = typeof process.getuid === 'function'
        ? process.getuid()
        : stat?.uid;
    if (
        !stat?.isDirectory()
        || stat.isSymbolicLink()
        || stat.uid !== processUid
        || (stat.mode & 0o777) !== 0o700
    ) {
        throw new Error(`${label} must be an owner-only mode 0700 directory`);
    }
}

export async function resolveExternalAiQualityArtifactRoot(
    repositoryRoot: string,
): Promise<string> {
    const temporaryRoot = await realpath(os.tmpdir());
    const uid = typeof process.getuid === 'function' ? process.getuid() : 'process';
    const requestedRoot = path.join(
        temporaryRoot,
        `${AI_QUALITY_EXTERNAL_ARTIFACT_ROOT_PREFIX}-${uid}`,
    );
    await assertLexicalPathOutsideSourceCheckout(
        repositoryRoot,
        requestedRoot,
        'AI quality artifact root',
    );
    await mkdir(requestedRoot, { mode: 0o700 }).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    });
    await assertOwnerOnlyAiQualityDirectory(requestedRoot, 'AI quality artifact root');
    const canonicalRoot = await assertCanonicalPathOutsideSourceCheckout(
        repositoryRoot,
        requestedRoot,
        'AI quality artifact root',
    );
    await assertOwnerOnlyAiQualityDirectory(canonicalRoot, 'AI quality artifact root');
    return canonicalRoot;
}

async function assertTrustedExecutable(
    executablePath: string,
    label: string,
): Promise<Awaited<ReturnType<typeof lstat>>> {
    const stat = await lstat(executablePath).catch(() => null);
    if (
        !stat?.isFile()
        || stat.uid !== 0
        || (stat.mode & 0o022) !== 0
        || (stat.mode & 0o111) === 0
    ) {
        throw new Error(`${label} is unavailable or not root-owned and immutable`);
    }
    return stat;
}

function sameToolIdentity(
    left: Awaited<ReturnType<typeof lstat>>,
    right: Awaited<ReturnType<typeof lstat>>,
): boolean {
    return left.dev === right.dev
        && left.ino === right.ino
        && left.mode === right.mode
        && left.uid === right.uid
        && left.gid === right.gid
        && left.size === right.size
        && left.mtimeMs === right.mtimeMs
        && left.ctimeMs === right.ctimeMs;
}

export async function assertExactCleanGitState(
    repositoryRoot: string,
    expectedSha: string,
): Promise<void> {
    if (!EXACT_COMMIT_SHA_PATTERN.test(expectedSha)) {
        throw new Error('Evaluator --expected-sha must be lowercase 40-hex');
    }
    const canonicalRoot = await realpath(repositoryRoot);
    const initialGit = await assertTrustedExecutable(TRUSTED_GIT_PATH, 'Pinned Git');
    const git = (args: readonly string[]) => {
        const result = spawnSync(TRUSTED_GIT_PATH, ['-C', canonicalRoot, ...args], {
            encoding: 'utf8',
            env: {
                LANG: 'C',
                LC_ALL: 'C',
                PATH: '/usr/bin:/bin',
                TZ: 'UTC',
                GIT_CONFIG_NOSYSTEM: '1',
                GIT_CONFIG_GLOBAL: '/dev/null',
                GIT_OPTIONAL_LOCKS: '0',
                GIT_TERMINAL_PROMPT: '0',
            },
            timeout: 10_000,
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        if (result.error || result.status !== 0) {
            throw new Error('Evaluator could not verify the pinned Git state');
        }
        return result.stdout.trim();
    };
    const topLevel = await realpath(git(['rev-parse', '--show-toplevel']));
    const head = git(['rev-parse', '--verify', 'HEAD^{commit}']);
    if (topLevel !== canonicalRoot || head !== expectedSha) {
        throw new Error('Evaluator checkout does not match the exact committed candidate SHA');
    }
    if (git(['status', '--porcelain=v1', '--untracked-files=all']) !== '') {
        throw new Error('Evaluator worktree must be clean, including untracked paths');
    }
    const finalGit = await assertTrustedExecutable(TRUSTED_GIT_PATH, 'Pinned Git');
    if (!sameToolIdentity(initialGit, finalGit)) {
        throw new Error('Pinned Git identity changed during evaluator verification');
    }
}

async function readBoundExternalFile(
    filePath: string,
    label: string,
    maxBytes: number,
    requirePrivateMode: boolean,
): Promise<Buffer> {
    if (!path.isAbsolute(filePath) || path.normalize(filePath) !== filePath) {
        throw new Error(`${label} path must be absolute and normalized`);
    }
    const canonicalPath = await realpath(filePath).catch(() => '');
    if (canonicalPath !== filePath) {
        throw new Error(`${label} path must be canonical and must not traverse symlinks`);
    }
    const handle = await open(
        filePath,
        fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW,
    ).catch(() => null);
    if (!handle) throw new Error(`${label} is unavailable`);
    try {
        const before = await handle.stat();
        const processUid = typeof process.getuid === 'function'
            ? process.getuid()
            : before.uid;
        const permissionMask = requirePrivateMode ? 0o077 : 0o022;
        if (
            !before.isFile()
            || before.nlink !== 1
            || (before.uid !== 0 && before.uid !== processUid)
            || (before.mode & permissionMask) !== 0
            || before.size <= 0
            || before.size > maxBytes
        ) {
            throw new Error(`${label} ownership, mode, link or size contract is invalid`);
        }
        const bytes = await handle.readFile();
        const after = await handle.stat();
        if (
            before.dev !== after.dev
            || before.ino !== after.ino
            || before.mode !== after.mode
            || before.uid !== after.uid
            || before.gid !== after.gid
            || before.nlink !== after.nlink
            || before.size !== after.size
            || before.mtimeMs !== after.mtimeMs
            || before.ctimeMs !== after.ctimeMs
            || bytes.length !== before.size
        ) {
            throw new Error(`${label} changed during bound readback`);
        }
        return bytes;
    } finally {
        await handle.close();
    }
}

async function assertPinnedAllowedSignersPath(filePath: string): Promise<void> {
    if (filePath !== TRUSTED_AI_QUALITY_ALLOWED_SIGNERS_PATH) {
        throw new Error('AI quality allowed-signers path is not the pinned trust root');
    }
    let current = path.dirname(filePath);
    const ancestors: string[] = [];
    while (current !== path.dirname(current)) {
        ancestors.unshift(current);
        current = path.dirname(current);
    }
    for (const ancestor of ancestors) {
        const stat = await lstat(ancestor).catch(() => null);
        if (
            !stat?.isDirectory()
            || stat.isSymbolicLink()
            || stat.uid !== 0
            || (stat.mode & 0o022) !== 0
        ) {
            throw new Error('AI quality trust-root ancestors are not root-owned and immutable');
        }
    }
    const stat = await lstat(filePath).catch(() => null);
    const processUid = typeof process.getuid === 'function' ? process.getuid() : stat?.uid;
    const processGid = typeof process.getgid === 'function' ? process.getgid() : stat?.gid;
    if (
        !stat?.isFile()
        || stat.isSymbolicLink()
        || stat.uid !== processUid
        || stat.gid !== processGid
        || stat.nlink !== 1
        || (stat.mode & 0o777) !== 0o600
    ) {
        throw new Error(
            'AI quality allowed-signers trust root must be evaluator-owned mode 0600',
        );
    }
}

function validateAiQualityAllowedSigners(bytes: Buffer): void {
    const text = bytes.toString('utf8');
    if (Buffer.byteLength(text, 'utf8') !== bytes.length || text.includes('\0')) {
        throw new Error('AI quality allowed-signers file is not valid text');
    }
    const activeLines = text.split(/\r?\n/u).filter(line => (
        line.length > 0 && !line.startsWith('#')
    ));
    const signerPattern = new RegExp(
        `^${AI_QUALITY_SIGNER_PRINCIPAL} ssh-ed25519 [A-Za-z0-9+/]+={0,2}(?: [^\\r\\n]+)?$`,
        'u',
    );
    if (activeLines.length === 0 || !activeLines.every(line => signerPattern.test(line))) {
        throw new Error(
            'AI quality allowed-signers must contain only the pinned Ed25519 principal contract',
        );
    }
}

/** Shared implementation; only the two policy-specific wrappers are exported. */
async function verifyAiQualityReleaseSignatureAgainstTrustRoot(
    attestationBytes: Buffer,
    signaturePath: string,
    allowedSignersPath: string,
    requirePinnedTrustRoot: boolean,
): Promise<void> {
    await assertTrustedExecutable(TRUSTED_SSH_KEYGEN_PATH, 'Pinned ssh-keygen verifier');
    if (requirePinnedTrustRoot) {
        await assertPinnedAllowedSignersPath(allowedSignersPath);
    }
    const [signatureBytes, allowedSignersBytes] = await Promise.all([
        readBoundExternalFile(signaturePath, 'AI quality signature', 64 * 1024, true),
        readBoundExternalFile(
            allowedSignersPath,
            'AI quality allowed-signers',
            64 * 1024,
            false,
        ),
    ]);
    if (requirePinnedTrustRoot) {
        await assertPinnedAllowedSignersPath(allowedSignersPath);
    }
    validateAiQualityAllowedSigners(allowedSignersBytes);

    const temporaryDirectory = await mkdtemp(
        path.join(os.tmpdir(), 'neryth-ai-quality-verify-'),
    );
    await chmod(temporaryDirectory, 0o700);
    const safeSignaturePath = path.join(temporaryDirectory, 'attestation.sig');
    const safeAllowedSignersPath = path.join(temporaryDirectory, 'allowed_signers');
    try {
        await Promise.all([
            writeFile(safeSignaturePath, signatureBytes, { mode: 0o600, flag: 'wx' }),
            writeFile(safeAllowedSignersPath, allowedSignersBytes, { mode: 0o600, flag: 'wx' }),
        ]);
        const verification = spawnSync(TRUSTED_SSH_KEYGEN_PATH, [
            '-Y',
            'verify',
            '-f',
            safeAllowedSignersPath,
            '-I',
            AI_QUALITY_SIGNER_PRINCIPAL,
            '-n',
            AI_QUALITY_SIGNATURE_NAMESPACE,
            '-s',
            safeSignaturePath,
        ], {
            input: attestationBytes,
            encoding: 'utf8',
            env: { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin', TZ: 'UTC' },
            timeout: 10_000,
            stdio: ['pipe', 'pipe', 'pipe'],
        });
        if (verification.error || verification.status !== 0) {
            throw new Error(
                'AI quality detached signature did not verify against the pinned signer',
            );
        }
    } finally {
        await rm(temporaryDirectory, { recursive: true, force: true });
    }
}

export async function verifyAiQualityReleaseSignature(
    attestationBytes: Buffer,
    signaturePath: string,
): Promise<void> {
    await verifyAiQualityReleaseSignatureAgainstTrustRoot(
        attestationBytes,
        signaturePath,
        TRUSTED_AI_QUALITY_ALLOWED_SIGNERS_PATH,
        true,
    );
}

export async function verifyAiQualityReleaseSignatureForTesting(
    attestationBytes: Buffer,
    signaturePath: string,
    allowedSignersPath: string,
): Promise<void> {
    if (process.env.NODE_ENV !== 'test') {
        throw new Error('Explicit AI quality trust roots are available only in tests');
    }
    await verifyAiQualityReleaseSignatureAgainstTrustRoot(
        attestationBytes,
        signaturePath,
        allowedSignersPath,
        false,
    );
}
