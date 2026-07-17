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

export interface AuthorizationBatchMutationResult<T> {
    changedUserIds: string[];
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

interface UserAuthorizationBarrierHandle extends AuthorizationBarrierHandle {
    userId: string;
}

function sortedUniqueUserIds(userIds: string[]): string[] {
    return [...new Set(userIds)].sort();
}

function sameUserIds(left: string[], right: string[]): boolean {
    return left.length === right.length && left.every((userId, index) => userId === right[index]);
}

async function reconcileUserAuthorizationBarriers(
    db: Pick<AuthorizationBarrierDb, 'user'>,
    companyId: string,
    handles: UserAuthorizationBarrierHandle[],
    readCurrentVersion: NonNullable<AuthorizationBarrierOptions['readCurrentVersion']>,
): Promise<'accepted' | 'unresolved' | 'failed'> {
    const outcomes = await Promise.all(handles.map(async (handle) => {
        let observedVersion: string;
        try {
            observedVersion = await readCurrentVersion(db, handle.userId);
        } catch {
            return 'unresolved' as const;
        }
        try {
            await setUserAuthorizationVersionFromBarrierStrict(
                companyId,
                handle.userId,
                handle.nonce,
                observedVersion,
            );
            return 'accepted' as const;
        } catch {
            return 'failed' as const;
        }
    }));

    if (outcomes.includes('unresolved')) return 'unresolved';
    if (outcomes.includes('failed')) return 'failed';
    return 'accepted';
}

async function finalizeUserAuthorizationBarriers(
    companyId: string,
    handles: UserAuthorizationBarrierHandle[],
    nextVersions: Map<string, string>,
): Promise<boolean> {
    const outcomes = await Promise.allSettled(handles.map((handle) => (
        setUserAuthorizationVersionFromBarrierStrict(
            companyId,
            handle.userId,
            handle.nonce,
            nextVersions.get(handle.userId) ?? '',
        )
    )));
    return outcomes.every((outcome) => outcome.status === 'fulfilled');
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

/**
 * Serialize one transaction that changes authorization fingerprints for many
 * users. Redis gates are prepared from a deterministic user set before the
 * first write. Every owned gate is reconciled after an ambiguous transaction
 * outcome and every finalization is attempted even when one user fails.
 */
export async function runUsersAuthorizationMutation<T>(
    db: AuthorizationBarrierDb,
    companyId: string,
    mutation: (
        tx: any,
        beginBarriers: (userIds: string[]) => Promise<void>,
    ) => Promise<AuthorizationBatchMutationResult<T>>,
    options: AuthorizationBarrierOptions = {},
): Promise<T> {
    const readCurrentVersion = options.readCurrentVersion ?? readUserAuthorizationVersion;
    const handles = new Map<string, UserAuthorizationBarrierHandle>();
    let preparedUserIds: string[] | null = null;
    let committedResult: AuthorizationBatchMutationResult<T>;
    let nextVersions = new Map<string, string>();

    try {
        committedResult = await db.$transaction(async (tx: any) => {
            const beginBarriers = async (userIds: string[]) => {
                if (preparedUserIds !== null) {
                    throw new Error('Authorization barriers already prepared');
                }
                preparedUserIds = sortedUniqueUserIds(userIds);
                const candidates = preparedUserIds.map((userId) => ({
                    userId,
                    nonce: crypto.randomBytes(16).toString('hex'),
                }));
                const outcomes = await Promise.allSettled(candidates.map(async (candidate) => {
                    await prepareUserAuthorizationBarrierStrict(
                        companyId,
                        candidate.userId,
                        candidate.nonce,
                    );
                    handles.set(candidate.userId, candidate);
                }));
                if (outcomes.some((outcome) => outcome.status === 'rejected')) {
                    throw new HttpError(
                        503,
                        'AUTHORIZATION_BARRIER_PREPARATION_FAILED',
                        'The access change could not be safely started',
                    );
                }
            };

            const result = await mutation(tx, beginBarriers);
            const changedUserIds = sortedUniqueUserIds(result.changedUserIds);
            if (changedUserIds.length > 0 && preparedUserIds === null) {
                throw new Error('Authorization mutation omitted its barriers');
            }
            if (preparedUserIds !== null && !sameUserIds(preparedUserIds, changedUserIds)) {
                throw new Error('Authorization barrier user set changed during mutation');
            }

            nextVersions = new Map(await Promise.all(changedUserIds.map(async (userId) => (
                [userId, await readCurrentVersion(tx, userId)] as const
            ))));
            return { ...result, changedUserIds };
        });
    } catch (error) {
        const ownedHandles = [...handles.values()].sort((left, right) => (
            left.userId.localeCompare(right.userId)
        ));
        if (ownedHandles.length === 0) throw error;

        const reconciliation = await reconcileUserAuthorizationBarriers(
            db,
            companyId,
            ownedHandles,
            readCurrentVersion,
        );
        if (reconciliation === 'unresolved') {
            throw new HttpError(
                503,
                'AUTHORIZATION_MUTATION_OUTCOME_UNRESOLVED',
                'The access change outcome is uncertain and authorization remains blocked',
            );
        }
        if (reconciliation === 'failed') {
            throw new HttpError(
                503,
                'AUTHORIZATION_BARRIER_RECONCILIATION_FAILED',
                'The access change outcome was read but authorization remains blocked',
            );
        }
        throw error;
    }

    if (committedResult.changedUserIds.length === 0) return committedResult.value;
    const ownedHandles = [...handles.values()].sort((left, right) => (
        left.userId.localeCompare(right.userId)
    ));
    if (!await finalizeUserAuthorizationBarriers(companyId, ownedHandles, nextVersions)) {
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
