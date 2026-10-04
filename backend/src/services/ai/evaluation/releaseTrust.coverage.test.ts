import { chmod, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ spawnSync: vi.fn() }));

vi.mock('node:child_process', () => ({ spawnSync: mocks.spawnSync }));

import {
    assertCanonicalPathOutsideSourceCheckout,
    assertExactCleanGitState,
    assertLexicalPathOutsideSourceCheckout,
    assertOwnerOnlyAiQualityDirectory,
    verifyAiQualityReleaseSignature,
    verifyAiQualityReleaseSignatureForTesting,
} from './releaseTrust';

const createdPaths: string[] = [];

async function temporaryDirectory(prefix: string): Promise<string> {
    const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
    createdPaths.push(directory);
    return realpath(directory);
}

describe('release trust platform boundaries', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        process.env.NODE_ENV = 'test';
    });

    afterEach(async () => {
        await Promise.all(createdPaths.splice(0).map((entry) => rm(entry, { recursive: true, force: true })));
        process.env.NODE_ENV = 'test';
    });

    it('verifies an exact clean Git state using only the pinned executable contract', async () => {
        const repositoryRoot = await temporaryDirectory('neryth-release-trust-repo-');
        const expectedSha = 'a'.repeat(40);
        mocks.spawnSync.mockImplementation((_file: string, args: string[]) => {
            if (args.includes('--show-toplevel')) return { status: 0, stdout: `${repositoryRoot}\n`, stderr: '' };
            if (args.includes('HEAD^{commit}')) return { status: 0, stdout: `${expectedSha}\n`, stderr: '' };
            if (args.includes('--porcelain=v1')) return { status: 0, stdout: '', stderr: '' };
            throw new Error(`Unexpected Git argv: ${args.join(' ')}`);
        });

        await expect(assertExactCleanGitState(repositoryRoot, expectedSha)).resolves.toBeUndefined();
        expect(mocks.spawnSync).toHaveBeenCalledTimes(3);
        for (const call of mocks.spawnSync.mock.calls) {
            expect(call[2]).toMatchObject({
                env: expect.objectContaining({
                    GIT_CONFIG_GLOBAL: '/dev/null',
                    GIT_TERMINAL_PROMPT: '0',
                }),
                timeout: 10_000,
            });
        }
    });

    it('fails closed for malformed SHAs and a pinned Git execution failure', async () => {
        const repositoryRoot = await temporaryDirectory('neryth-release-trust-git-fail-');
        await expect(assertExactCleanGitState(repositoryRoot, 'not-a-sha'))
            .rejects.toThrow('lowercase 40-hex');
        mocks.spawnSync.mockReturnValue({ status: 1, stdout: '', stderr: 'git failed' });
        await expect(assertExactCleanGitState(repositoryRoot, 'b'.repeat(40)))
            .rejects.toThrow('could not verify the pinned Git state');
    });

    it('rejects relative, checkout-contained, noncanonical, and permissive artifact paths', async () => {
        const repositoryRoot = await temporaryDirectory('neryth-release-trust-source-');
        const externalRoot = await temporaryDirectory('neryth-release-trust-external-');
        const sourceChild = path.join(repositoryRoot, 'artifact');
        await writeFile(sourceChild, 'artifact', { mode: 0o600 });

        await expect(assertLexicalPathOutsideSourceCheckout(repositoryRoot, 'relative/path', 'artifact'))
            .rejects.toThrow('absolute and normalized');
        await expect(assertLexicalPathOutsideSourceCheckout(repositoryRoot, sourceChild, 'artifact'))
            .rejects.toThrow('outside the source checkout');

        const link = path.join(externalRoot, 'source-link');
        await symlink(sourceChild, link);
        await expect(assertCanonicalPathOutsideSourceCheckout(repositoryRoot, link, 'artifact'))
            .rejects.toThrow('canonical and outside');

        await chmod(externalRoot, 0o755);
        await expect(assertOwnerOnlyAiQualityDirectory(externalRoot, 'artifact root'))
            .rejects.toThrow('owner-only mode 0700');
    });

    it('keeps test trust roots test-only and rejects an invalid signer file before verification', async () => {
        const signingRoot = await temporaryDirectory('neryth-release-trust-signing-');
        const signaturePath = path.join(signingRoot, 'attestation.sig');
        const allowedSignersPath = path.join(signingRoot, 'allowed_signers');
        await writeFile(signaturePath, 'fixture-signature', { mode: 0o600 });
        await writeFile(allowedSignersPath, 'unexpected signer material\n', { mode: 0o600 });

        await expect(verifyAiQualityReleaseSignatureForTesting(
            Buffer.from('attestation'),
            signaturePath,
            allowedSignersPath,
        )).rejects.toThrow('allowed-signers');

        process.env.NODE_ENV = 'production';
        await expect(verifyAiQualityReleaseSignatureForTesting(
            Buffer.from('attestation'),
            signaturePath,
            allowedSignersPath,
        )).rejects.toThrow('only in tests');
    });

    it('copies bound verification inputs into a private directory and uses fixed SSHSIG arguments', async () => {
        const signingRoot = await temporaryDirectory('neryth-release-trust-valid-');
        const signaturePath = path.join(signingRoot, 'attestation.sig');
        const allowedSignersPath = path.join(signingRoot, 'allowed_signers');
        await writeFile(signaturePath, 'fixture-signature', { mode: 0o600 });
        await writeFile(
            allowedSignersPath,
            'neryth-ai-quality-release ssh-ed25519 QUFBQQ== fixture\n',
            { mode: 0o600 },
        );
        mocks.spawnSync.mockReturnValue({ status: 0, stdout: '', stderr: '' });

        await expect(verifyAiQualityReleaseSignatureForTesting(
            Buffer.from('attestation'),
            signaturePath,
            allowedSignersPath,
        )).resolves.toBeUndefined();
        expect(mocks.spawnSync).toHaveBeenCalledWith(
            '/usr/bin/ssh-keygen',
            expect.arrayContaining(['-Y', 'verify', '-I', 'neryth-ai-quality-release', '-n', 'neryth-ai-quality-release-v1']),
            expect.objectContaining({
                input: Buffer.from('attestation'),
                env: { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin', TZ: 'UTC' },
            }),
        );
    });

    it('keeps the production trust root pinned instead of accepting caller authority', async () => {
        await expect(verifyAiQualityReleaseSignature(Buffer.from('attestation'), '/tmp/missing.sig'))
            .rejects.toThrow(/trust-root|root-owned and immutable/u);
    });
});
