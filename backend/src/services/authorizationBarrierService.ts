import crypto from 'node:crypto';
import { HttpError } from '../utils/errors';
import {
    buildUserAuthorizationVersion,
    USER_AUTHORIZATION_STATE_SELECT,
} from '../utils/userAuthorizationVersion';
import {
    prepareUserAuthorizationBarrierStrict,
    setUserAuthorizationVersionFromBarrierStrict,
} from './cacheInvalidator';

export interface AuthorizationBarrierDb {
    user: {
        findFirst(args: unknown): Promise<any>;
    };
    $transaction<T>(callback: (tx: any) => Promise<T>): Promise<T>;
}

export interface AuthorizationMutationResult<T> {
    changed: boolean;
    value: T;
}

interface AuthorizationBarrierOptions {
    onFinalizationOutcome?: (outcome: 'accepted' | 'failed') => Promise<void>;
    /**
     * Global/platform callers must bind fresh revision reads to the target
     * company. Tenant-scoped callers can rely on the default reader.
     */
    readCurrentVersion?: (db: Pick<AuthorizationBarrierDb, 'user'>, userId: string) => Promise<string>;
}

interface AuthorizationBarrierHandle {
    nonce: string;
}

export async function readUserAuthorizationVersion(
    db: Pick<AuthorizationBarrierDb, 'user'>,
    userId: string,
): Promise<string> {
    const state = await db.user.findFirst({
        where: { id: userId, _includeDeleted: true },
        select: USER_AUTHORIZATION_STATE_SELECT,
    });
    if (!state) throw new Error('Authorization state no longer exists');
    return buildUserAuthorizationVersion(state);
}

/**
 * Serialize a user-authorization mutation against the shared Redis gate.
 * The gate is blocked before the first write and finalized only after commit.
 * A transaction rejection is an ambiguous outcome: reconcile from a fresh
 * tenant-primary read, never from the pre-transaction revision.
 */
export async function runUserAuthorizationMutation<T>(
    db: AuthorizationBarrierDb,
    companyId: string,
    userId: string,
    mutation: (
        tx: any,
        beginBarrier: () => Promise<void>,
    ) => Promise<AuthorizationMutationResult<T>>,
    options: AuthorizationBarrierOptions = {},
): Promise<T> {
    const readCurrentVersion = options.readCurrentVersion ?? readUserAuthorizationVersion;
    const barrier: { current: AuthorizationBarrierHandle | null } = { current: null };
    let committedResult: AuthorizationMutationResult<T>;
    let nextVersion = '';

    try {
        committedResult = await db.$transaction(async (tx: any) => {
            const beginBarrier = async () => {
                if (barrier.current) throw new Error('Authorization barrier already prepared');
                const nonce = crypto.randomBytes(16).toString('hex');
                try {
                    await prepareUserAuthorizationBarrierStrict(companyId, userId, nonce);
                } catch {
                    throw new HttpError(
                        503,
                        'AUTHORIZATION_BARRIER_PREPARATION_FAILED',
                        'The access change could not be safely started',
                    );
                }
                barrier.current = { nonce };
            };
            const result = await mutation(tx, beginBarrier);
            if (!result.changed && barrier.current) {
                throw new Error('Authorization barrier prepared for a no-op mutation');
            }
            if (result.changed) {
                if (!barrier.current) throw new Error('Authorization mutation omitted its barrier');
                nextVersion = await readCurrentVersion(tx, userId);
            }
            return result;
        });
    } catch (error) {
        if (!barrier.current) throw error;

        let observedVersion: string;
        try {
            observedVersion = await readCurrentVersion(db, userId);
        } catch {
            throw new HttpError(
                503,
                'AUTHORIZATION_MUTATION_OUTCOME_UNRESOLVED',
                'The access change outcome is uncertain and authorization remains blocked',
            );
        }
        try {
            await setUserAuthorizationVersionFromBarrierStrict(
                companyId,
                userId,
                barrier.current.nonce,
                observedVersion,
            );
        } catch {
            throw new HttpError(
                503,
                'AUTHORIZATION_BARRIER_RECONCILIATION_FAILED',
                'The access change outcome was read but authorization remains blocked',
            );
        }
        throw error;
    }

    if (!committedResult.changed) return committedResult.value;
    if (!barrier.current) {
        throw new HttpError(
            503,
            'AUTHORIZATION_BARRIER_FINALIZATION_FAILED',
            'The access change committed but authorization remains blocked',
        );
    }
    try {
        await setUserAuthorizationVersionFromBarrierStrict(
            companyId,
            userId,
            barrier.current.nonce,
            nextVersion,
        );
    } catch {
        await options.onFinalizationOutcome?.('failed');
        throw new HttpError(
            503,
            'AUTHORIZATION_BARRIER_FINALIZATION_FAILED',
            'The access change committed but authorization remains blocked',
        );
    }
    await options.onFinalizationOutcome?.('accepted');
    return committedResult.value;
}
