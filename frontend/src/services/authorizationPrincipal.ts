import { authAPI } from './api';
import { queryKeys } from './queryKeys';
import {
    isAuthoritativeAuthorizationPrincipal,
    useAuthStore,
    type User,
    type UserRole,
} from '../store/authStore';

const USER_ROLES: ReadonlySet<string> = new Set<UserRole>([
    'SUPER_ADMIN',
    'ADMIN',
    'MANAGER',
    'TECHNICIAN',
    'VIEWER',
    'REQUESTER',
]);

export interface AuthorizationPrincipalResult {
    principal: User;
    expectedEpoch: number;
}

export function normalizeAuthorizationPrincipal(payload: unknown): User | null {
    if (!payload || typeof payload !== 'object') return null;
    const candidate = payload as Partial<User>;
    if (
        typeof candidate.id !== 'string'
        || typeof candidate.email !== 'string'
        || typeof candidate.name !== 'string'
        || typeof candidate.role !== 'string'
        || !USER_ROLES.has(candidate.role)
        || typeof candidate.companyId !== 'string'
    ) {
        return null;
    }
    const companyName = candidate.companyName ?? candidate.company?.name;
    const principal: User = {
        ...candidate,
        id: candidate.id,
        email: candidate.email,
        name: candidate.name,
        role: candidate.role as UserRole,
        companyId: candidate.companyId,
        companyName: typeof companyName === 'string' ? companyName : '',
        terminology: candidate.terminology ?? candidate.company?.terminology ?? undefined,
    };
    return isAuthoritativeAuthorizationPrincipal(principal) ? principal : null;
}

export async function fetchAuthorizationPrincipal({
    signal,
}: {
    signal: AbortSignal;
}): Promise<AuthorizationPrincipalResult> {
    const expectedEpoch = useAuthStore.getState().sessionEpoch;
    const response = await authAPI.me({ signal });
    const principal = normalizeAuthorizationPrincipal(response?.data);
    if (!principal) {
        throw new Error('Invalid authorization principal response');
    }
    return { principal, expectedEpoch };
}

export function authorizationPrincipalQueryOptions({
    actorId,
    companyId,
    onlineGeneration,
    enabled,
}: {
    actorId: string | null;
    companyId: string | null;
    onlineGeneration: number;
    enabled: boolean;
}) {
    const principalKeyFactory = queryKeys.auth.principal;
    return {
        queryKey: principalKeyFactory
            ? principalKeyFactory(actorId ?? '', companyId ?? '', onlineGeneration)
            : ['auth-principal', actorId ?? '', companyId ?? '', onlineGeneration] as const,
        queryFn: fetchAuthorizationPrincipal,
        enabled: enabled && Boolean(actorId && companyId),
        retry: false,
        staleTime: 5 * 60 * 1000,
        gcTime: 5 * 60 * 1000,
        refetchOnReconnect: 'always' as const,
    };
}
