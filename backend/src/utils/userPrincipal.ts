import { UserRole } from '@prisma/client';
import { getRoleCapabilities } from '../config/rbac';
import { getActorCapabilities } from '../services/capabilityService';

interface PrincipalAuthorizationInput {
    role: UserRole;
    rank: {
        canManagePersonnel?: boolean | null;
    } | null;
    facilityAssignments: Array<{
        facilityId: string;
        facility: { id: string; name: string; identifier: string | null };
    }>;
    partAssignments: Array<{
        partId: string;
        part: { id: string; name: string };
    }>;
}

/**
 * Keep login bootstrap and /auth/me authorization fields byte-for-byte
 * compatible so a same-principal reconciliation cannot create a false
 * authorization boundary in the browser.
 */
export function buildPrincipalAuthorizationSnapshot(
    user: PrincipalAuthorizationInput,
    authzEpoch: string,
) {
    return {
        capabilities: {
            ...getRoleCapabilities(user.role),
            ...getActorCapabilities({ role: user.role, rank: user.rank }),
        },
        authzEpoch,
        facilityAssignments: user.facilityAssignments,
        partAssignments: user.partAssignments,
    };
}
