/**
 * One-time migration (M6): encrypt existing plaintext webhook/integration secrets.
 *
 * Safe to run repeatedly — already-encrypted rows are skipped (isEncrypted check),
 * and decrypt-with-fallback means the app works whether or not this has been run.
 *
 * Prereq: set SECRET_ENCRYPTION_KEY (or ENCRYPTION_KEY) to the SAME value the app uses.
 * Usage:  SECRET_ENCRYPTION_KEY=... npx ts-node scripts/encrypt-existing-secrets.ts
 */
import { prisma } from '../src/config/database';
import { encryptSecret, isEncrypted } from '../src/utils/encryption';

async function main(): Promise<void> {
    if (!process.env.SECRET_ENCRYPTION_KEY && !process.env.ENCRYPTION_KEY) {
        console.error('Refusing to run: set SECRET_ENCRYPTION_KEY (or ENCRYPTION_KEY) first.');
        process.exit(1);
    }

    let integrationsEncrypted = 0;
    const integrations = await prisma.externalIntegration.findMany({ select: { id: true, secretHash: true } });
    for (const i of integrations) {
        if (i.secretHash && !isEncrypted(i.secretHash)) {
            await prisma.externalIntegration.update({
                where: { id: i.id },
                data: { secretHash: encryptSecret(i.secretHash) },
            });
            integrationsEncrypted++;
        }
    }

    let subsEncrypted = 0;
    const subs = await prisma.webhookSubscription.findMany({ select: { id: true, secret: true } });
    for (const s of subs) {
        if (s.secret && !isEncrypted(s.secret)) {
            await prisma.webhookSubscription.update({
                where: { id: s.id },
                data: { secret: encryptSecret(s.secret) },
            });
            subsEncrypted++;
        }
    }

    console.log(`Encrypted ${integrationsEncrypted} integration secret(s) and ${subsEncrypted} webhook subscription secret(s).`);
    await prisma.$disconnect();
}

main().catch(async (err) => {
    console.error('Migration failed:', err);
    await prisma.$disconnect();
    process.exit(1);
});
