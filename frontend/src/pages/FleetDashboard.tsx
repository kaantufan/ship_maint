import { useQuery } from '@tanstack/react-query';
import { Cube, Package, SpinnerGap, TreeStructure, Warning } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useTerminology } from '../hooks/useTerminology';
import { facilitiesAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useFacilityStore } from '../store/facilityStore';

interface FacilityPart {
    id: string;
    name: string;
    systemId?: string;
    partNumber?: string | null;
}

interface FacilitySystem {
    id: string;
    name: string;
    facilityId?: string;
    description?: string | null;
    parts?: FacilityPart[];
}

interface FacilityAssetDetail {
    id: string;
    systems?: FacilitySystem[];
}

interface FacilityDetailEnvelope {
    data?: FacilityAssetDetail;
}

class FacilitySelectionMismatchError extends Error {
    constructor() {
        super('Selected facility response id mismatch');
        this.name = 'FacilitySelectionMismatchError';
    }
}

function scopeFacilityAssets(
    selectedFacility: FacilityAssetDetail,
    capturedFacilityId: string,
): FacilityAssetDetail {
    if (selectedFacility.systems !== undefined && !Array.isArray(selectedFacility.systems)) {
        throw new Error('Invalid selected facility systems payload');
    }

    const systems = (selectedFacility.systems ?? [])
        .filter((system) => system?.facilityId === undefined || system.facilityId === capturedFacilityId)
        .map((system) => {
            if (!system || typeof system.id !== 'string' || typeof system.name !== 'string') {
                throw new Error('Invalid selected facility system payload');
            }
            if (system.parts !== undefined && !Array.isArray(system.parts)) {
                throw new Error('Invalid selected facility parts payload');
            }

            const parts = (system.parts ?? [])
                .filter((part) => part?.systemId === undefined || part.systemId === system.id)
                .map((part) => {
                    if (!part || typeof part.id !== 'string' || typeof part.name !== 'string') {
                        throw new Error('Invalid selected facility part payload');
                    }
                    return part;
                });

            return { ...system, parts };
        });

    return { ...selectedFacility, systems };
}

export default function FleetDashboard() {
    const { t } = useTranslation();
    const terminology = useTerminology();
    const currentFacilityId = useFacilityStore((state) => state.currentFacilityId);
    const capturedFacilityId = currentFacilityId;

    const {
        data: facility,
        error,
        isError,
        isLoading,
    } = useQuery({
        queryKey: queryKeys.facilities.detail(capturedFacilityId ?? ''),
        queryFn: async (): Promise<FacilityDetailEnvelope> => {
            if (!capturedFacilityId) {
                throw new Error('A selected facility is required');
            }

            return facilitiesAPI.getById(capturedFacilityId);
        },
        select: (response): FacilityAssetDetail => {
            const selectedFacility = response?.data as FacilityAssetDetail | undefined;
            if (!selectedFacility || selectedFacility.id !== capturedFacilityId) {
                throw new FacilitySelectionMismatchError();
            }
            return scopeFacilityAssets(selectedFacility, capturedFacilityId);
        },
        enabled: Boolean(capturedFacilityId),
    });

    if (!capturedFacilityId) {
        return (
            <PageState icon={<TreeStructure size={28} />}>
                {t(
                    'fleet.assets.selectRequired',
                    'Select a {{facility}} to view its {{systems}} and {{parts}}.',
                    {
                        facility: terminology.facility,
                        systems: terminology.systems,
                        parts: terminology.parts,
                    },
                )}
            </PageState>
        );
    }

    if (isLoading) {
        return (
            <PageState role="status" ariaBusy icon={<SpinnerGap size={28} className="animate-spin" />}>
                {t(
                    'fleet.assets.loading',
                    'Loading {{systems}} and {{parts}}...',
                    { systems: terminology.systems, parts: terminology.parts },
                )}
            </PageState>
        );
    }

    if (isError) {
        const key = error instanceof FacilitySelectionMismatchError
            ? 'fleet.assets.scopeMismatch'
            : 'fleet.assets.error';
        const fallback = error instanceof FacilitySelectionMismatchError
            ? 'The selected {{facility}} data could not be verified.'
            : 'The selected {{facility}} assets could not be loaded.';
        return (
            <PageState role="alert" icon={<Warning size={28} />} tone="error">
                {t(key, fallback, { facility: terminology.facility })}
            </PageState>
        );
    }

    const systems = facility?.systems ?? [];

    return (
        <div className="space-y-6">
            <header className="flex items-start gap-3">
                <div className="rounded-[var(--n-radius-card)] bg-n-accent/10 p-2.5 text-n-accent">
                    <TreeStructure size={24} aria-hidden="true" />
                </div>
                <div className="min-w-0">
                    <h1 className="text-2xl font-bold text-n-text">{terminology.systems}</h1>
                    <p className="mt-1 text-sm text-n-muted">
                        {t(
                            'fleet.assets.description',
                            '{{systems}} and their {{parts}} in the selected {{facility}}.',
                            {
                                facility: terminology.facility,
                                systems: terminology.systems,
                                parts: terminology.parts,
                            },
                        )}
                    </p>
                </div>
            </header>

            {systems.length === 0 ? (
                <PageState icon={<TreeStructure size={28} />}>
                    {t(
                        'fleet.assets.empty',
                        'No {{systems}} or {{parts}} have been added to the selected {{facility}}.',
                        {
                            facility: terminology.facility,
                            systems: terminology.systems,
                            parts: terminology.parts,
                        },
                    )}
                </PageState>
            ) : (
                <section className="space-y-4" aria-label={terminology.systems}>
                    {systems.map((system) => {
                        const parts = system.parts ?? [];
                        return (
                            <article key={system.id} className="card overflow-hidden">
                                <div className="flex items-start justify-between gap-4 border-b border-n-border px-4 py-4 sm:px-5">
                                    <div className="flex min-w-0 items-start gap-3">
                                        <div className="rounded-[var(--n-radius-btn)] bg-n-panel-alt p-2 text-n-accent">
                                            <Cube size={20} aria-hidden="true" />
                                        </div>
                                        <div className="min-w-0">
                                            <h2 className="break-words font-semibold text-n-text">{system.name}</h2>
                                            {system.description && (
                                                <p className="mt-1 break-words text-sm text-n-muted">{system.description}</p>
                                            )}
                                        </div>
                                    </div>
                                    <span className="shrink-0 rounded-full bg-n-panel-alt px-2.5 py-1 text-xs font-semibold text-n-muted">
                                        {t(
                                            'fleet.assets.partCount',
                                            '{{count}} {{parts}}',
                                            { count: parts.length, parts: terminology.parts },
                                        )}
                                    </span>
                                </div>

                                {parts.length === 0 ? (
                                    <p className="px-4 py-5 text-sm text-n-muted sm:px-5">
                                        {t(
                                            'fleet.assets.noParts',
                                            'No {{parts}} added to this {{system}}.',
                                            { parts: terminology.parts, system: terminology.system },
                                        )}
                                    </p>
                                ) : (
                                    <ul className="divide-y divide-n-border/50" aria-label={terminology.parts}>
                                        {parts.map((part) => (
                                            <li key={part.id} className="flex min-w-0 items-center gap-3 px-4 py-3 sm:px-5">
                                                <Package size={18} className="shrink-0 text-n-ok" aria-hidden="true" />
                                                <span className="min-w-0 flex-1 break-words text-sm font-medium text-n-text">
                                                    {part.name}
                                                </span>
                                                {part.partNumber && (
                                                    <span className="shrink-0 text-xs text-n-muted">#{part.partNumber}</span>
                                                )}
                                            </li>
                                        ))}
                                    </ul>
                                )}
                            </article>
                        );
                    })}
                </section>
            )}
        </div>
    );
}

function PageState({
    ariaBusy,
    children,
    icon,
    role,
    tone = 'neutral',
}: {
    ariaBusy?: boolean;
    children: ReactNode;
    icon: ReactNode;
    role?: 'alert' | 'status';
    tone?: 'error' | 'neutral';
}) {
    return (
        <div
            role={role}
            aria-busy={ariaBusy || undefined}
            className="card flex min-h-56 flex-col items-center justify-center px-6 py-12 text-center"
        >
            <div className={`mb-3 rounded-[var(--n-radius-card)] p-3 ${
                tone === 'error' ? 'bg-n-crit/10 text-n-crit' : 'bg-n-panel-alt text-n-muted'
            }`}>
                {icon}
            </div>
            <p className={tone === 'error' ? 'text-sm font-medium text-n-crit' : 'text-sm font-medium text-n-text'}>
                {children}
            </p>
        </div>
    );
}
