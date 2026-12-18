import { useEffect, useId, useRef, useState } from 'react';
import { Link, useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { facilitiesAPI, systemsAPI, partsAPI, runningHoursAPI, bomAPI, inventoryAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, isAdmin } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';
import { useTerminology } from '../hooks/useTerminology';
import { useCapabilities } from '../hooks/useCapabilities';
import { CAPABILITY_KEYS, isModuleHidden } from '../config/capabilityRegistry';
import {
    ArrowLeft,
    Buildings as Building2,
    Plus,
    PencilSimple as Edit,
    Trash as Trash2,
    CaretDown as ChevronDown,
    CaretRight as ChevronRight,
    GearSix as Settings,
    Wrench,
    Clock,
    Gauge,
    Package,
    Printer,
    Thermometer,
    UploadSimple,
    Copy,
    X,
    ClockCounterClockwise,
} from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import HintButton from '../components/HintButton';
import PlanLimitLink from '../components/PlanLimitLink';
import QRCodeButton from '../components/QRCodeButton';
import QRPrintSheet from '../components/QRPrintSheet';
import EquipmentImportPanel from '../components/facilities/EquipmentImportPanel';
import EquipmentCopyPanel from '../components/facilities/EquipmentCopyPanel';
import ManualMeasurementForm from '../components/measurements/ManualMeasurementForm';
import { useForm } from 'react-hook-form';
import { format } from 'date-fns';
import Decimal from 'decimal.js';
import type { BillOfMaterial, InventoryItem, SystemKind } from '@shared/types';
import type { SystemInput } from '../services/api/systems';
import { isPlanLimitError } from '../lib/apiError';
import { parseQuantityDecimalString } from '../lib/decimalString';
import { lowerCase } from '../lib/format';
import { isImplausibleRise } from '../lib/runningHoursPlausibility';

const EMPTY_INVENTORY_ITEMS: InventoryItem[] = [];
const EMPTY_BOM_ENTRIES: BillOfMaterial[] = [];
// Same order and members as SYSTEM_KINDS in shared/types; the page test compares the two (vitest has no @shared alias for values).
const SYSTEM_KIND_OPTIONS: readonly SystemKind[] = [
    'dizel', 'jenset', 'motor', 'disli', 'pompa', 'yangin', 'kompresor', 'separator', 'dtank', 'ytank',
    'esanjor', 'kazan', 'chiller', 'ahu', 'pano', 'trafo', 'nasel', 'konveyor', 'palanga',
];

type PartFormSource = Record<string, unknown> & {
    runningHoursEnabled?: boolean;
    currentRunningHours?: number;
    maintenanceIntervalHours?: number | null;
    warningHoursBefore?: number;
    substitutePartNumber?: string | null;
    substitutePartNote?: string | null;
    lastMaintenanceDate?: string | null;
    lastMaintenanceHours?: number | null;
};

/** Edit-form values for a stored part (used on open and to refresh untouched fields after a 409). */
function partFormValues(part: PartFormSource) {
    return {
        ...part,
        runningHoursEnabled: part.runningHoursEnabled || false,
        currentRunningHours: part.currentRunningHours || 0,
        maintenanceIntervalHours: part.maintenanceIntervalHours || undefined,
        // 0 means 0 (no warning window); 50 is only the default for a missing value.
        warningHoursBefore: part.warningHoursBefore ?? 50,
        substitutePartNumber: part.substitutePartNumber || '',
        substitutePartNote: part.substitutePartNote || '',
        lastMaintenanceDate: part.lastMaintenanceDate ? String(part.lastMaintenanceDate).slice(0, 10) : '',
        lastMaintenanceHours: part.lastMaintenanceHours ?? undefined,
    };
}

/** Server rule: not after now + 1 day. The field shows the stored UTC day, so the limit is a UTC day as well. */
function lastMaintenanceMaxDate(): string {
    return new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function mutationErrorMessage(error: unknown, fallback: string): string {
    const payload = (error as any)?.response?.data?.error;
    if (typeof payload === 'string' && payload.trim()) {
        return payload;
    }
    if (
        payload
        && typeof payload === 'object'
        && typeof payload.message === 'string'
        && payload.message.trim()
    ) {
        return payload.message;
    }
    return fallback;
}

export default function FacilityDetail() {
    const { id } = useParams<{ id: string }>();
    const facilityId = id?.trim() ?? '';
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const user = useAuthStore((state) => state.user);
    const t = useTerminology();
    const { t: i18t } = useTranslation();
    const uid = useId();
    const fid = (name: string) => `${uid}-${name}`;
    const canManage = isAdmin(user);
    // Same floor as the readings API (TECHNICIAN and above).
    const canRecordHours = ['TECHNICIAN', 'MANAGER', 'ADMIN', 'SUPER_ADMIN'].includes(user?.role ?? '');
    const { can: canUseCapability } = useCapabilities(facilityId);
    const canConfigureSla = !isModuleHidden('sla') && canUseCapability(CAPABILITY_KEYS.SLA_CONFIGURE);
    const currentFacility = useFacilityStore((state) => state.currentFacility);
    const setCurrentFacility = useFacilityStore((state) => state.setCurrentFacility);

    // Expansion states
    const [expandedSystems, setExpandedSystems] = useState<Set<string>>(new Set());

    // Modal states
    const [systemModal, setSystemModal] = useState<{ isOpen: boolean; editing?: any }>({ isOpen: false });
    const [partModal, setPartModal] = useState<{ isOpen: boolean; editing?: any; systemId?: string }>({ isOpen: false });
    // Read when a save fails: the dialog may have been closed while the request was running.
    const partModalOpenRef = useRef(false);
    useEffect(() => { partModalOpenRef.current = partModal.isOpen; }, [partModal.isOpen]);
    const [deleteDialog, setDeleteDialog] = useState<{ isOpen: boolean; type: string; id: string } | null>(null);
    const [qrSheetOpen, setQrSheetOpen] = useState(false);
    const [bulkEntry, setBulkEntry] = useState<'import' | 'copy' | null>(null);

    // Form hooks
    const systemForm = useForm<{ name: string; description?: string; kind: SystemKind | '' }>();
    const partForm = useForm<{ name: string; partNumber?: string; description?: string; criticality?: string; maintenanceIntervalDays?: number; warningDaysBefore?: number; runningHoursEnabled?: boolean; currentRunningHours?: number; maintenanceIntervalHours?: number; warningHoursBefore?: number; substitutePartNumber?: string; substitutePartNote?: string; lastMaintenanceDate?: string; lastMaintenanceHours?: number }>();

    // Running hours modal state
    const [runningHoursModal, setRunningHoursModal] = useState<{ isOpen: boolean; part?: any }>({ isOpen: false });
    const [rhReading, setRhReading] = useState('');
    const [rhNotes, setRhNotes] = useState('');
    const [rhLoading, setRhLoading] = useState(false);
    const [rhError, setRhError] = useState('');
    const [rhCorrection, setRhCorrection] = useState(false);
    const [rhConfirmRise, setRhConfirmRise] = useState(false);

    // Manual measurement modal state
    const [measurementModal, setMeasurementModal] = useState<{ isOpen: boolean; part?: any }>({ isOpen: false });

    // BOM modal state
    const [bomModal, setBomModal] = useState<{
        isOpen: boolean;
        part?: any;
        facilityId?: string;
    }>({ isOpen: false });
    const [bomNewItemId, setBomNewItemId] = useState('');
    const [bomNewQty, setBomNewQty] = useState('1');
    const [bomNewNotes, setBomNewNotes] = useState('');
    const [bomLoading, setBomLoading] = useState(false);

    const isBomScopeCurrent = bomModal.isOpen
        && !!bomModal.part
        && !!facilityId
        && bomModal.facilityId === facilityId;

    // Queries
    const { data: facility, isLoading } = useQuery({
        queryKey: queryKeys.facilities.detail(id!),
        queryFn: () => facilitiesAPI.getById(id!),
        enabled: !!id
    });

    // BOM query — only when bomModal is open
    const { data: bomData, refetch: refetchBom } = useQuery({
        queryKey: isBomScopeCurrent
            ? queryKeys.bom.byFacilityPart(facilityId, bomModal.part.id)
            : ['bom', 'facility', 'disabled'],
        queryFn: () => {
            if (!isBomScopeCurrent) throw new Error('A current facility part is required for BOM');
            return bomAPI.getByPart(bomModal.part.id);
        },
        enabled: isBomScopeCurrent,
    });

    // Inventory items for BOM dropdown
    const { data: inventoryData } = useQuery({
        queryKey: facilityId
            ? queryKeys.inventory.forBom(facilityId)
            : ['inventory', 'bom', 'disabled'],
        queryFn: () => {
            if (!facilityId) throw new Error('A facility is required for BOM inventory');
            return inventoryAPI.getAll({ facilityId, limit: 500 });
        },
        enabled: isBomScopeCurrent,
    });

    const inventoryItems = isBomScopeCurrent
        ? inventoryData?.data ?? EMPTY_INVENTORY_ITEMS
        : EMPTY_INVENTORY_ITEMS;
    const bomEntries: BillOfMaterial[] = isBomScopeCurrent
        ? bomData?.data ?? EMPTY_BOM_ENTRIES
        : EMPTY_BOM_ENTRIES;

    useEffect(() => {
        setBomModal((current) => (
            current.isOpen && current.facilityId !== facilityId
                ? { isOpen: false }
                : current
        ));
        setBomNewItemId('');
        setBomNewQty('1');
        setBomNewNotes('');
        setBomLoading(false);
    }, [facilityId]);

    // QR scan landing (?scan=system|part&scanId=…, see lib/scanResolver): open, scroll to and mark the scanned item.
    const [searchParams] = useSearchParams();
    const scanType = searchParams.get('scan');
    const scanId = searchParams.get('scanId');
    const scannedSystemId: string | undefined = scanType === 'system'
        ? scanId ?? undefined
        : scanType === 'part'
            ? facility?.data?.systems?.find((system: { id: string; parts?: Array<{ id: string }> }) => system.parts?.some((part) => part.id === scanId))?.id
            : undefined;
    const scrolledScanIdRef = useRef<string | null>(null);
    const scanTargetRef = (element: HTMLElement | null) => {
        if (!element || !scanId || scrolledScanIdRef.current === scanId) return;
        scrolledScanIdRef.current = scanId;
        element.scrollIntoView?.({ block: 'center' });
    };
    const isScanTarget = (type: 'system' | 'part', entityId: string) => scanType === type && scanId === entityId;

    useEffect(() => {
        if (!scannedSystemId) return;
        setExpandedSystems((prev) => (prev.has(scannedSystemId) ? prev : new Set(prev).add(scannedSystemId)));
    }, [scannedSystemId]);

    useEffect(() => {
        if (bomNewItemId && !inventoryItems.some((item) => item.id === bomNewItemId)) {
            setBomNewItemId('');
        }
    }, [bomNewItemId, inventoryItems]);

    // Mutations
    const reconcileHierarchyWrite = () => Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.facilities.detail(id!) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.systems.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.parts.all }),
        // The dashboard room draws these systems and their kinds.
        queryClient.invalidateQueries({ queryKey: queryKeys.dashboard.room(facilityId) }),
    ]);

    const systemMutations = {
        create: useMutation({
            mutationFn: (data: SystemInput) => systemsAPI.create({ ...data, facilityId: id }),
            onSuccess: async () => { await reconcileHierarchyWrite(); toast.success(i18t('facilities.systemAdded', { system: t.system })); setSystemModal({ isOpen: false }); },
            onError: (error: unknown) => toast.error(mutationErrorMessage(
                error,
                i18t('facilities.systemAddFailed', { system: t.system }),
            )),
        }),
        update: useMutation({
            mutationFn: ({ systemId, data }: { systemId: string; data: SystemInput }) => systemsAPI.update(systemId, data),
            onSuccess: async () => { await reconcileHierarchyWrite(); toast.success(i18t('facilities.systemUpdated', { system: t.system })); setSystemModal({ isOpen: false }); },
            onError: (error: unknown) => toast.error(mutationErrorMessage(error, i18t('facilities.systemUpdateFailed', { system: t.system })))
        }),
        delete: useMutation({
            mutationFn: (systemId: string) => systemsAPI.delete(systemId),
            onSuccess: async () => { await reconcileHierarchyWrite(); toast.success(i18t('facilities.systemDeleted', { system: t.system })); setDeleteDialog(null); },
            onError: (error: unknown) => toast.error(mutationErrorMessage(error, i18t('facilities.systemDeleteFailed', { system: t.system })))
        })
    };

    const partMutations = {
        create: useMutation({
            mutationFn: (data: any) => partsAPI.create(data),
            onSuccess: async () => { await reconcileHierarchyWrite(); toast.success(i18t('facilities.partAdded', { part: t.part })); setPartModal({ isOpen: false }); },
            onError: (error: unknown) => {
                // The open dialog already says it (with the packages link); a toast would say it twice.
                if (!isPlanLimitError(error) || !partModalOpenRef.current) toast.error(mutationErrorMessage(error, i18t('facilities.partAddFailed', { part: t.part })));
            },
        }),
        update: useMutation({
            mutationFn: ({ partId, data }: { partId: string; data: any }) => partsAPI.update(partId, data),
            onSuccess: async () => { await reconcileHierarchyWrite(); toast.success(i18t('facilities.partUpdated', { part: t.part })); setPartModal({ isOpen: false }); },
            onError: async (error: any, variables) => {
                // services/client.ts turns { error: { code, message } } into errorCode + a localized error string.
                const errorCode = error.response?.data?.errorCode ?? error.response?.data?.error?.code;
                if (
                    error.response?.status === 409
                    && errorCode === 'OPTIMISTIC_LOCK'
                    && id
                ) {
                    const detailKey = queryKeys.facilities.detail(id);
                    await queryClient.refetchQueries({
                        queryKey: detailKey,
                        exact: true,
                        type: 'active',
                    });
                    const refreshed = queryClient.getQueryData<any>(detailKey)?.data;
                    const refreshedPart = refreshed?.systems
                        ?.flatMap((system: any) => system.parts ?? [])
                        .find((part: any) => part.id === variables.partId);
                    if (refreshedPart) {
                        // Fields the user did not touch take the stored values, so the retry does not
                        // send stale data back (e.g. a last maintenance an approval has since set).
                        const refreshedValues = partFormValues(refreshedPart);
                        partForm.reset(refreshedValues, { keepDirtyValues: true });
                        // A record approved meanwhile locks last maintenance: show the stored value, not the typed one.
                        if ((refreshedPart.maintenanceRecords?.length ?? 0) > 0) {
                            partForm.setValue('lastMaintenanceDate', refreshedValues.lastMaintenanceDate);
                            partForm.setValue('lastMaintenanceHours', refreshedValues.lastMaintenanceHours);
                        }
                        setPartModal((current) => (
                            current.isOpen && current.editing?.id === variables.partId
                                ? { ...current, editing: refreshedPart }
                                : current
                        ));
                    }
                    toast.error(i18t('facilities.partVersionConflict', { part: t.part }));
                    return;
                }
                toast.error(mutationErrorMessage(error, i18t('facilities.partUpdateFailed', { part: t.part })));
            }
        }),
        delete: useMutation({
            mutationFn: (partId: string) => partsAPI.delete(partId),
            onSuccess: async () => { await reconcileHierarchyWrite(); toast.success(i18t('facilities.partDeleted', { part: t.part })); setDeleteDialog(null); },
            onError: (error: unknown) => toast.error(mutationErrorMessage(error, i18t('facilities.partDeleteFailed', { part: t.part })))
        })
    };

    const slaModuleMutation = useMutation({
        mutationFn: (enabled: boolean) => facilitiesAPI.setSlaModule(facilityId, enabled),
        onSuccess: async (_response, enabled) => {
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: queryKeys.facilities.detail(facilityId) }),
                queryClient.invalidateQueries({ queryKey: queryKeys.facilities.features(facilityId) }),
                queryClient.invalidateQueries({ queryKey: queryKeys.facilities.all() }),
                queryClient.invalidateQueries({ queryKey: queryKeys.sla.all() }),
            ]);
            if (currentFacility?.id === facilityId) {
                setCurrentFacility({ ...currentFacility, slaEnabled: enabled });
            }
            toast.success(i18t(enabled ? 'facilities.slaModuleEnabled' : 'facilities.slaModuleDisabled'));
        },
        onError: (error: unknown) => toast.error(mutationErrorMessage(error, i18t('facilities.slaModuleUpdateFailed'))),
    });

    // Toggle functions
    const toggleSystem = (systemId: string) => {
        setExpandedSystems(prev => {
            const next = new Set(prev);
            if (next.has(systemId)) next.delete(systemId);
            else next.add(systemId);
            return next;
        });
    };

    // Modal handlers
    const openSystemModal = (system?: any) => {
        if (system) {
            systemForm.reset({ name: system.name, description: system.description || '', kind: system.kind ?? '' });
            setSystemModal({ isOpen: true, editing: system });
        } else {
            systemForm.reset({ name: '', description: '', kind: '' });
            setSystemModal({ isOpen: true });
        }
    };

    const openPartModal = (systemId: string, part?: any) => {
        if (part) {
            partForm.reset(partFormValues(part));
            setPartModal({ isOpen: true, editing: part, systemId });
        } else {
            partMutations.create.reset();
            partForm.reset({ name: '', partNumber: '', description: '', criticality: 'MEDIUM', maintenanceIntervalDays: 90, warningDaysBefore: 7, runningHoursEnabled: false, currentRunningHours: 0, maintenanceIntervalHours: undefined, warningHoursBefore: 50, substitutePartNumber: '', substitutePartNote: '', lastMaintenanceDate: '', lastMaintenanceHours: undefined });
            setPartModal({ isOpen: true, systemId });
        }
    };

    // Submit handlers
    const handleSystemSubmit = (data: { name: string; description?: string; kind: SystemKind | '' }) => {
        const cleaned = { name: data.name, description: data.description?.trim() || undefined, kind: data.kind || null };
        if (systemModal.editing) {
            systemMutations.update.mutate({ systemId: systemModal.editing.id, data: cleaned });
        } else {
            systemMutations.create.mutate(cleaned);
        }
    };

    // Once a part has an approved maintenance record, its last maintenance comes from records (server enforces it too).
    const lastMaintenanceLocked = (partModal.editing?.maintenanceRecords?.length ?? 0) > 0;

    const handlePartSubmit = (data: any) => {
        const editing = partModal.editing;
        const storedDate: string | undefined = editing?.lastMaintenanceDate ? String(editing.lastMaintenanceDate).slice(0, 10) : undefined;
        const enteredDate: string | undefined = data.lastMaintenanceDate || undefined;
        const storedHours: number | undefined = editing?.lastMaintenanceHours ?? undefined;
        const enteredHours = Number.isFinite(data.lastMaintenanceHours) ? Number(data.lastMaintenanceHours) : undefined;
        const cleaned = {
            ...data,
            partNumber: data.partNumber?.trim() || undefined,
            description: data.description?.trim() || undefined,
            maintenanceIntervalDays: data.maintenanceIntervalDays ? Number(data.maintenanceIntervalDays) : undefined,
            warningDaysBefore: data.warningDaysBefore ? Number(data.warningDaysBefore) : undefined,
            maintenanceIntervalHours: data.maintenanceIntervalHours ? Number(data.maintenanceIntervalHours) : undefined,
            warningHoursBefore: Number.isFinite(data.warningHoursBefore) ? Number(data.warningHoursBefore) : undefined,
            // A tracked counter only changes through a recorded reading; a part switching tracking on sets its start.
            currentRunningHours: data.runningHoursEnabled && !editing?.runningHoursEnabled && Number.isFinite(data.currentRunningHours) ? Number(data.currentRunningHours) : undefined,
            substitutePartNumber: data.substitutePartNumber?.trim() || undefined,
            substitutePartNote: data.substitutePartNote?.trim() || undefined,
            // Sent only when entered or changed (null = emptied), so an untouched edit never rewrites the maintenance history.
            // Locked once an approved record exists: never sent, the records own these values.
            lastMaintenanceDate: !lastMaintenanceLocked && enteredDate !== storedDate ? (enteredDate ?? null) : undefined,
            lastMaintenanceHours: !lastMaintenanceLocked && data.runningHoursEnabled && enteredHours !== storedHours ? (enteredHours ?? null) : undefined,
        };
        if (partModal.editing) {
            partMutations.update.mutate({
                partId: partModal.editing.id,
                data: {
                    ...cleaned,
                    expectedVersion: partModal.editing.version,
                },
            });
        } else {
            partMutations.create.mutate({ ...cleaned, systemId: partModal.systemId });
        }
    };

    const handleDelete = () => {
        if (!deleteDialog) return;
        const { type, id } = deleteDialog;
        if (type === 'system') systemMutations.delete.mutate(id);
        else if (type === 'part') partMutations.delete.mutate(id);
    };

    // Running hours submit
    const handleRunningHoursSubmit = async (riseConfirmed = false) => {
        if (!runningHoursModal.part || !rhReading) return;
        const reading = parseFloat(rhReading);
        if (isNaN(reading) || reading < 0) {
            setRhError(i18t('runningHours.invalidValue'));
            return;
        }
        const isCorrection = reading < (runningHoursModal.part.currentRunningHours || 0);
        if (isCorrection && !(canManage && rhCorrection)) {
            setRhError(i18t('runningHours.valueTooLow', { current: runningHoursModal.part.currentRunningHours }));
            return;
        }
        if (isCorrection && !rhNotes.trim()) {
            setRhError(i18t('runningHours.correctionReasonRequired'));
            return;
        }
        setRhError('');
        setRhLoading(true);
        if (!isCorrection && !riseConfirmed) {
            // A likely typo (10120 for 1012) is confirmed first; the server accepts it either way.
            let lastReadingAt: string | null = null;
            try {
                lastReadingAt = (await runningHoursAPI.getHistory(runningHoursModal.part.id, { limit: 1 }))?.data?.[0]?.recordedAt ?? null;
            } catch {
                lastReadingAt = null;
            }
            if (isImplausibleRise(runningHoursModal.part.currentRunningHours || 0, reading, lastReadingAt)) {
                setRhLoading(false);
                setRhConfirmRise(true);
                return;
            }
        }
        try {
            await runningHoursAPI.update(
                runningHoursModal.part.id,
                reading,
                rhNotes || undefined,
                isCorrection ? { correction: true, expectedCurrent: runningHoursModal.part.currentRunningHours || 0 } : undefined,
            );
            toast.success(i18t('runningHours.updated'));
            queryClient.invalidateQueries({ queryKey: queryKeys.facilities.detail(id!) });
            setRunningHoursModal({ isOpen: false });
            setRhReading('');
            setRhNotes('');
        } catch (err: any) {
            const message = mutationErrorMessage(err, i18t('runningHours.updateFailed'));
            if (err?.response?.data?.errorCode === 'RUNNING_HOURS_CONFLICT' && id) {
                // Someone recorded a reading meanwhile: show the stored counter so the admin decides again.
                const detailKey = queryKeys.facilities.detail(id);
                await queryClient.refetchQueries({ queryKey: detailKey, exact: true, type: 'active' });
                const refreshedPart = queryClient.getQueryData<{ data?: { systems?: Array<{ parts?: Array<{ id: string }> }> } }>(detailKey)?.data?.systems
                    ?.flatMap((system) => system.parts ?? [])
                    .find((candidate) => candidate.id === runningHoursModal.part.id);
                if (refreshedPart) setRunningHoursModal((current) => (current.isOpen ? { ...current, part: refreshedPart } : current));
                setRhCorrection(false);
                setRhError(message);
                return;
            }
            toast.error(message);
        } finally {
            setRhLoading(false);
        }
    };

    // BOM handlers
    const handleBomAdd = async () => {
        const selectedItem = inventoryItems.find((item) => item.id === bomNewItemId);
        if (!isBomScopeCurrent || !bomModal.part || !selectedItem || selectedItem.facilityId !== facilityId) return;
        let quantity: ReturnType<typeof parseQuantityDecimalString>;
        try {
            quantity = parseQuantityDecimalString(bomNewQty);
        } catch {
            toast.error(i18t('bom.qtyMin'));
            return;
        }
        setBomLoading(true);
        try {
            await bomAPI.create(bomModal.part.id, {
                inventoryItemId: selectedItem.id,
                quantity,
                notes: bomNewNotes || undefined
            });
            toast.success(i18t('bom.added'));
            refetchBom();
            setBomNewItemId('');
            setBomNewQty('1');
            setBomNewNotes('');
        } catch (err: any) {
            toast.error(mutationErrorMessage(err, i18t('bom.addFailed')));
        } finally {
            setBomLoading(false);
        }
    };

    const handleBomDelete = async (bomId: string) => {
        if (!isBomScopeCurrent || !bomModal.part) return;
        try {
            await bomAPI.delete(bomModal.part.id, bomId);
            toast.success(i18t('bom.removed'));
            refetchBom();
        } catch (err: any) {
            toast.error(mutationErrorMessage(err, i18t('bom.removeFailed')));
        }
    };

    if (isLoading) {
        return (
            <div className="space-y-6">
                <div className="flex items-center gap-4">
                    <div className="h-10 w-10 skeleton rounded-lg" />
                    <div className="space-y-2">
                        <div className="h-6 w-48 skeleton" />
                        <div className="h-4 w-32 skeleton" />
                    </div>
                </div>
                <div className="h-64 skeleton rounded-lg" />
            </div>
        );
    }

    if (!facility?.data) {
        return (
            <div className="flex flex-col items-center justify-center py-20">
                <div className="p-4 rounded-lg bg-n-panel-alt mb-4">
                    <Building2 size={32} className="text-n-muted" />
                </div>
                <p className="text-base font-semibold text-n-text">{i18t('facilities.loadDetailError', { facility: t.facility })}</p>
                <button onClick={() => navigate('/facilities')} className="btn-primary mt-6">
                    {i18t('facilities.backToList', { facilities: t.facilities })}
                </button>
            </div>
        );
    }

    const f = facility.data;

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                <div className="flex min-w-0 flex-1 items-start gap-3">
                    <button
                        onClick={() => navigate('/facilities')}
                        className="inline-flex min-h-11 min-w-11 flex-shrink-0 items-center justify-center rounded-[var(--n-radius-btn)] text-n-muted transition-colors duration-150 hover:bg-n-panel-alt hover:text-n-text"
                        aria-label={i18t('facilities.backToList', { facilities: t.facilities })}
                    >
                        <ArrowLeft size={20} />
                    </button>
                    <div className="hidden h-12 w-12 flex-shrink-0 items-center justify-center rounded-[var(--n-radius-card)] bg-n-panel-alt sm:flex">
                        <Building2 size={24} className="text-n-muted" />
                    </div>
                    <div className="min-w-0 pt-0.5">
                        <h1 className="page-title break-words">{f.name}</h1>
                        <p className="page-subtitle break-words">
                            {f.facilityType?.name || i18t('sectors.default')}
                            {f.identifier && ` • ${f.identifier}`}
                            {f.flag && ` • ${f.flag}`}
                        </p>
                    </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 pl-14 sm:flex-shrink-0 sm:justify-end sm:pl-0">
                    {canRecordHours && f.systems?.some((system: { parts?: Array<{ runningHoursEnabled?: boolean }> }) => system.parts?.some((part) => part.runningHoursEnabled)) && (
                        <button type="button" onClick={() => navigate(`/facilities/${f.id}/running-hours`)} className="btn-secondary btn-sm !min-h-11">
                            <Gauge className="w-4 h-4 mr-1" />
                            {i18t('runningHours.bulkOpen')}
                        </button>
                    )}
                    <Link to={`/maintenance?view=history&facilityId=${encodeURIComponent(f.id)}`} className="btn-secondary btn-sm !min-h-11">
                        <ClockCounterClockwise className="w-4 h-4 mr-1" />
                        {i18t('equipmentHistory.facilityButton')}
                    </Link>
                    <QRCodeButton entityType="facility" entityId={f.id} entityName={f.name} />
                    {canManage && (
                        <button onClick={() => setQrSheetOpen(true)} className="btn-secondary btn-sm !min-h-11">
                            <Printer className="w-4 h-4 mr-1" />
                            {i18t('qrPrint.printLabels')}
                        </button>
                    )}
                    {canManage && (
                        <>
                            <button onClick={() => setBulkEntry('import')} className="btn-secondary btn-sm !min-h-11">
                                <UploadSimple className="w-4 h-4 mr-1" />
                                {i18t('equipmentImport.importButton')}
                            </button>
                            <button onClick={() => setBulkEntry('copy')} className="btn-secondary btn-sm !min-h-11">
                                <Copy className="w-4 h-4 mr-1" />
                                {i18t('equipmentImport.copyButton')}
                            </button>
                        </>
                    )}
                </div>
            </div>

            {canConfigureSla && (
                <section className="card p-5" aria-labelledby="advanced-modules-heading">
                    <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                        <div>
                            <h2 id="advanced-modules-heading" className="font-semibold text-n-text">
                                {i18t('facilities.advancedModules')}
                            </h2>
                            <p className="mt-1 text-sm text-n-muted">
                                {i18t('facilities.slaModuleDescription')}
                            </p>
                        </div>
                        <button
                            type="button"
                            role="switch"
                            aria-checked={f.slaEnabled === true}
                            aria-label={i18t('facilities.slaModule')}
                            disabled={slaModuleMutation.isPending}
                            onClick={() => slaModuleMutation.mutate(f.slaEnabled !== true)}
                            className={`inline-flex min-h-11 items-center gap-2 rounded-[var(--n-radius-btn)] px-4 py-2 font-medium transition-colors ${
                                f.slaEnabled === true
                                    ? 'bg-n-ok/15 text-n-ok'
                                    : 'bg-n-panel-alt text-n-muted'
                            } disabled:cursor-not-allowed disabled:opacity-60`}
                        >
                            <Clock size={18} />
                            {i18t(f.slaEnabled === true ? 'sla.deactivate' : 'sla.activate')}
                        </button>
                    </div>
                </section>
            )}

            {/* Systems - 2 level hierarchy: System -> Part */}
            <div className="card overflow-hidden">
                <div className="flex flex-col gap-3 border-b border-n-border px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                    <h2 className="flex min-w-0 items-center gap-2 font-semibold text-n-text">
                        <Settings size={18} />
                        <span className="break-words">{t.systems} ({f.systems?.length || 0})</span>
                        <HintButton hint={`Manage the technical ${lowerCase(t.systems)} (Main Engine, Generator, etc.) and ${lowerCase(t.parts)} of each ${lowerCase(t.system)} belonging to this ${lowerCase(t.facility)} from here. You can start automatic maintenance tracking by defining maintenance intervals and criticality levels for ${lowerCase(t.parts)}.`} />
                    </h2>
                    {canManage && (
                        <button onClick={() => openSystemModal()} className="btn-primary btn-sm !min-h-11 self-start sm:self-auto">
                            <Plus className="w-4 h-4 mr-1" />
                            {i18t('facilities.addSystem', { system: t.system })}
                        </button>
                    )}
                </div>

                <div className="divide-y divide-n-border/50">
                    {(!f.systems || f.systems.length === 0) ? (
                        <div className="flex flex-col items-center py-12">
                            <div className="p-3 rounded-lg bg-n-panel-alt mb-3">
                                <Settings size={24} className="text-n-muted" />
                            </div>
                            <p className="text-sm font-medium text-n-text">{i18t('facilities.noSystems', { system: lowerCase(t.system) })}</p>
                        </div>
                    ) : (
                        f.systems.map((system: any) => (
                            <div
                                key={system.id}
                                ref={isScanTarget('system', system.id) ? scanTargetRef : undefined}
                                aria-current={isScanTarget('system', system.id) ? 'true' : undefined}
                                className={`px-4 py-4 sm:px-5${isScanTarget('system', system.id) ? ' ring-2 ring-inset ring-n-accent' : ''}`}
                            >
                                {/* System Row */}
                                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
                                    <button
                                        onClick={() => toggleSystem(system.id)}
                                        className="group flex min-h-11 min-w-0 flex-wrap items-center gap-2 text-left"
                                        aria-expanded={expandedSystems.has(system.id)}
                                        aria-controls={`system-parts-${system.id}`}
                                    >
                                        {expandedSystems.has(system.id) ? (
                                            <ChevronDown size={18} className="text-n-muted group-hover:text-n-text-sub transition-colors duration-200 ease-maritime" />
                                        ) : (
                                            <ChevronRight size={18} className="text-n-muted group-hover:text-n-text-sub transition-colors duration-200 ease-maritime" />
                                        )}
                                        <span className="min-w-0 break-words font-medium text-n-text">{system.name}</span>
                                        <span className="flex-shrink-0 rounded-[var(--n-radius-btn)] bg-n-panel-alt px-2.5 py-1 text-xs font-bold text-n-muted">({system.parts?.length || 0} {lowerCase(t.part)})</span>
                                    </button>
                                    {system.kind ? (
                                        <span className="flex-shrink-0 rounded-[var(--n-radius-btn)] bg-n-panel-alt px-2.5 py-1 text-xs font-bold text-n-text-sub">{i18t(`systems.kind.${system.kind}`)}</span>
                                    ) : canManage ? (
                                        <button
                                            onClick={() => openSystemModal(system)}
                                            className="inline-flex min-h-11 flex-shrink-0 items-center rounded-[var(--n-radius-btn)] px-1 text-xs font-bold text-n-warn"
                                            // the accessible name starts with the visible text (WCAG 2.5.3), then says what the button does
                                            aria-label={`${i18t('facilities.systemKind')}: ${i18t('facilities.systemKindNone')}. ${i18t('facilities.setSystemKind', { system: system.name })}`}
                                        >
                                            <span className="rounded-[var(--n-radius-btn)] border border-dashed border-n-warn px-2.5 py-1">{i18t('facilities.systemKind')}: {i18t('facilities.systemKindNone')}</span>
                                        </button>
                                    ) : (
                                        <span className="flex-shrink-0 rounded-[var(--n-radius-btn)] border border-dashed border-n-warn px-2.5 py-1 text-xs font-bold text-n-warn">{i18t('facilities.systemKind')}: {i18t('facilities.systemKindNone')}</span>
                                    )}
                                    </div>
                                    <Link
                                        to={`/maintenance?view=history&systemId=${encodeURIComponent(system.id)}`}
                                        className="ml-7 inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--n-radius-btn)] text-n-muted transition-colors duration-150 hover:bg-n-panel-alt hover:text-n-text-sub sm:ml-0"
                                        title={i18t('equipmentHistory.systemButton')}
                                        aria-label={`${i18t('equipmentHistory.systemButton')}: ${system.name}`}
                                    >
                                        <ClockCounterClockwise size={16} />
                                    </Link>
                                    {canManage && (
                                        <div className="ml-7 flex flex-wrap gap-1 sm:ml-0 sm:flex-shrink-0">
                                            <button onClick={() => openPartModal(system.id)} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--n-radius-btn)] text-n-muted transition-colors duration-150 hover:bg-n-accent/10 hover:text-n-accent" title={i18t('facilities.addPart', { part: t.part })} aria-label={`${i18t('facilities.addPart', { part: t.part })}: ${system.name}`}>
                                                <Plus size={16} />
                                            </button>
                                            <button onClick={() => openSystemModal(system)} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--n-radius-btn)] text-n-muted transition-colors duration-150 hover:bg-n-panel-alt hover:text-n-text-sub" title={i18t('common.edit')} aria-label={`${i18t('common.edit')}: ${system.name}`}>
                                                <Edit size={16} />
                                            </button>
                                            <button onClick={() => setDeleteDialog({ isOpen: true, type: 'system', id: system.id })} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--n-radius-btn)] text-n-muted transition-colors duration-150 hover:bg-n-crit/10 hover:text-n-crit" title={i18t('common.delete')} aria-label={`${i18t('common.delete')}: ${system.name}`}>
                                                <Trash2 size={16} />
                                            </button>
                                        </div>
                                    )}
                                </div>

                                {/* Parts (expanded) - directly under system */}
                                {expandedSystems.has(system.id) && system.parts && (
                                    <div id={`system-parts-${system.id}`} className="mt-3 space-y-1 sm:ml-7">
                                        {system.parts.length === 0 ? (
                                            <p className="text-sm text-n-muted py-2">{i18t('facilities.noParts', { part: lowerCase(t.part) })}</p>
                                        ) : (
                                            system.parts.map((part: any) => (
                                                <div
                                                    key={part.id}
                                                    ref={isScanTarget('part', part.id) ? scanTargetRef : undefined}
                                                    aria-current={isScanTarget('part', part.id) ? 'true' : undefined}
                                                    className={`flex flex-col gap-2 rounded-[var(--n-radius-card)] bg-n-panel-alt px-3 py-2 sm:flex-row sm:items-start sm:justify-between${isScanTarget('part', part.id) ? ' ring-2 ring-n-accent' : ''}`}
                                                >
                                                    <div className="flex min-w-0 flex-wrap items-center gap-2 py-1.5">
                                                        <Wrench className="w-4 h-4 text-n-ok" />
                                                        <span className={`w-2 h-2 rounded-full ${
                                                            part.criticality === 'CRITICAL' ? 'bg-n-accent' :
                                                            part.criticality === 'HIGH' ? 'bg-n-crit' :
                                                            part.criticality === 'MEDIUM' ? 'bg-n-warn' :
                                                                'bg-n-ok'
                                                            }`} />
                                                        <span className="min-w-0 break-words text-sm text-n-text">{part.name}</span>
                                                        {part.partNumber && (
                                                            <span className="text-xs text-n-muted">#{part.partNumber}</span>
                                                        )}
                                                        {part.substitutePartNumber && (
                                                            <span className="text-xs text-n-warn" title={part.substitutePartNote || i18t('parts.substitutePart')}>
                                                                {i18t('parts.subPrefix', { no: part.substitutePartNumber })}
                                                            </span>
                                                        )}
                                                        {part.nextMaintenanceDate && (
                                                            <span className="text-xs text-n-muted">
                                                                {i18t('parts.nextLabel', { date: format(new Date(part.nextMaintenanceDate), 'd MMM yyyy') })}
                                                            </span>
                                                        )}
                                                        {/* Running Hours Badge */}
                                                        {part.runningHoursEnabled && (
                                                            <span className="inline-flex items-center gap-1 rounded-[var(--n-radius-btn)] bg-n-accent/15 px-2.5 py-1 text-xs font-bold text-n-accent">
                                                                <Gauge className="w-3 h-3" />
                                                                {Math.round(part.currentRunningHours || 0)}h
                                                                {part.nextMaintenanceHours != null && (
                                                                    <span className={`ml-1 ${
                                                                        (part.nextMaintenanceHours - (part.currentRunningHours || 0)) <= 0 ? 'text-n-crit font-semibold' :
                                                                        (part.nextMaintenanceHours - (part.currentRunningHours || 0)) <= (part.warningHoursBefore ?? 50) ? 'text-n-warn' :
                                                                        ''
                                                                    }`}>
                                                                        / {Math.round(part.nextMaintenanceHours)}h
                                                                    </span>
                                                                )}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="flex w-full flex-wrap items-center justify-end gap-1 sm:w-auto sm:flex-shrink-0">
                                                        {/* QR Code */}
                                                        <Link
                                                            to={`/maintenance?view=history&partId=${encodeURIComponent(part.id)}`}
                                                            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--n-radius-btn)] text-n-muted transition-colors duration-150 hover:bg-n-panel hover:text-n-text-sub"
                                                            title={i18t('maintenancePlan.history')}
                                                            aria-label={`${i18t('maintenancePlan.history')}: ${part.name}`}
                                                        >
                                                            <ClockCounterClockwise className="w-4 h-4" />
                                                        </Link>
                                                        <QRCodeButton entityType="part" entityId={part.id} entityName={part.name} variant="icon" />
                                                        {/* Manual Measurement Button */}
                                                        {!isModuleHidden('manual-measurements') && <button
                                                            onClick={() => setMeasurementModal({ isOpen: true, part })}
                                                            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--n-radius-btn)] text-n-accent transition-colors duration-150 hover:bg-n-accent/10"
                                                            title={i18t('measurements.addButton')}
                                                            aria-label={`${i18t('measurements.addButton')}: ${part.name}`}
                                                        >
                                                            <Thermometer className="w-3.5 h-3.5" />
                                                        </button>}
                                                        {/* BOM Button */}
                                                        {canManage && (
                                                            <button
                                                                onClick={() => { setBomModal({ isOpen: true, part, facilityId }); setBomNewItemId(''); setBomNewQty('1'); setBomNewNotes(''); }}
                                                                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--n-radius-btn)] text-n-ok transition-colors duration-150 hover:bg-n-ok/10"
                                                                title={i18t('bom.title')}
                                                                aria-label={`${i18t('bom.title')}: ${part.name}`}
                                                            >
                                                                <Package className="w-3.5 h-3.5" />
                                                            </button>
                                                        )}
                                                        {/* Running Hours Update Button */}
                                                        {part.runningHoursEnabled && (
                                                            <button
                                                                onClick={() => { setRunningHoursModal({ isOpen: true, part }); setRhReading(''); setRhNotes(''); setRhError(''); setRhCorrection(false); }}
                                                                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--n-radius-btn)] text-n-accent transition-colors duration-150 hover:bg-n-accent/10"
                                                                title={i18t('runningHours.updateCounter')}
                                                                aria-label={`${i18t('runningHours.updateCounter')}: ${part.name}`}
                                                            >
                                                                <Clock className="w-3.5 h-3.5" />
                                                            </button>
                                                        )}
                                                        {canManage && (
                                                            <>
                                                                <button onClick={() => openPartModal(system.id, part)} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--n-radius-btn)] text-n-muted transition-colors duration-150 hover:bg-n-panel hover:text-n-text-sub" aria-label={`${i18t('common.edit')}: ${part.name}`}>
                                                                    <Edit className="w-4 h-4" />
                                                                </button>
                                                                <button onClick={() => setDeleteDialog({ isOpen: true, type: 'part', id: part.id })} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--n-radius-btn)] text-n-muted transition-colors duration-150 hover:bg-n-crit/10 hover:text-n-crit" aria-label={`${i18t('common.delete')}: ${part.name}`}>
                                                                    <Trash2 className="w-4 h-4" />
                                                                </button>
                                                            </>
                                                        )}
                                                    </div>
                                                </div>
                                            ))
                                        )}
                                    </div>
                                )}
                            </div>
                        ))
                    )}
                </div>
            </div>

            {/* System Modal */}
            <Modal isOpen={systemModal.isOpen} onClose={() => setSystemModal({ isOpen: false })} title={`${systemModal.editing ? i18t('common.edit') : i18t('common.new')} ${t.system}`}>
                <form onSubmit={systemForm.handleSubmit(handleSystemSubmit)} className="space-y-4">
                    <div>
                        <label className="label" htmlFor={fid('sys-name')}>{i18t('facilities.systemNameLabel', { system: t.system })} <span aria-hidden="true">*</span></label>
                        <input id={fid('sys-name')} aria-required="true" {...systemForm.register('name', { required: true })} className="input" placeholder={i18t('facilities.systemNamePlaceholder', { system: t.system })} />
                    </div>
                    <div>
                        <label className="label" htmlFor={fid('sys-desc')}>{i18t('common.description')}</label>
                        <textarea id={fid('sys-desc')} {...systemForm.register('description')} className="input" rows={3} />
                    </div>
                    <div>
                        <label className="label" htmlFor={fid('sys-kind')}>{i18t('facilities.systemKind')}</label>
                        <select id={fid('sys-kind')} aria-describedby={fid('sys-kind-help')} {...systemForm.register('kind')} className="input">
                            <option value="">{i18t('facilities.systemKindNone')}</option>
                            {SYSTEM_KIND_OPTIONS.map((kind) => (
                                <option key={kind} value={kind}>{i18t(`systems.kind.${kind}`)}</option>
                            ))}
                        </select>
                        <p id={fid('sys-kind-help')} className="mt-1 text-xs text-n-muted">{i18t('facilities.systemKindHelp')}</p>
                    </div>
                    <div className="flex justify-end gap-3 pt-4">
                        <button type="button" onClick={() => setSystemModal({ isOpen: false })} className="btn-secondary">{i18t('common.cancel')}</button>
                        <button
                            type="submit"
                            className="btn-primary"
                            disabled={systemModal.editing
                                ? systemMutations.update.isPending
                                : systemMutations.create.isPending}
                        >
                            {systemModal.editing ? i18t('common.update') : i18t('common.add')}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Part Modal */}
            <Modal isOpen={partModal.isOpen} onClose={() => setPartModal({ isOpen: false })} title={`${partModal.editing ? i18t('common.edit') : i18t('common.new')} ${t.part}`}>
                <form onSubmit={partForm.handleSubmit(handlePartSubmit)} className="space-y-4">
                    <div>
                        <label className="label" htmlFor={fid('part-name')}>{i18t('facilities.partNameLabel', { part: t.part })} <span aria-hidden="true">*</span></label>
                        <input id={fid('part-name')} aria-required="true" {...partForm.register('name', { required: true })} className="input" placeholder={i18t('facilities.partNamePlaceholder')} />
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="label" htmlFor={fid('part-number')}>{i18t('facilities.partNumberLabel', { part: t.part })}</label>
                            <input id={fid('part-number')} {...partForm.register('partNumber')} className="input" />
                        </div>
                        <div>
                            <label className="label" htmlFor={fid('part-crit')}>{i18t('parts.criticality')}</label>
                            <select id={fid('part-crit')} {...partForm.register('criticality')} className="input">
                                <option value="LOW">{i18t('workOrders.low')}</option>
                                <option value="MEDIUM">{i18t('workOrders.medium')}</option>
                                <option value="HIGH">{i18t('workOrders.high')}</option>
                                <option value="CRITICAL">{i18t('workOrders.critical')}</option>
                            </select>
                        </div>
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="label" htmlFor={fid('part-int-days')}>{i18t('parts.maintIntervalDays')}</label>
                            <input id={fid('part-int-days')} type="number" {...partForm.register('maintenanceIntervalDays', { valueAsNumber: true })} className="input" />
                        </div>
                        <div>
                            <label className="label" htmlFor={fid('part-warn-days')}>{i18t('parts.warningDays')}</label>
                            <input id={fid('part-warn-days')} type="number" {...partForm.register('warningDaysBefore', { valueAsNumber: true })} className="input" />
                        </div>
                    </div>
                    <div>
                        <label className="label" htmlFor={fid('part-last-date')}>{i18t('parts.lastMaintenanceDate')}</label>
                        <input id={fid('part-last-date')} type="date" max={lastMaintenanceMaxDate()} readOnly={lastMaintenanceLocked} {...partForm.register('lastMaintenanceDate')} className="input" aria-describedby={fid('part-last-date-hint')} />
                        <p id={fid('part-last-date-hint')} className="text-xs text-n-muted mt-1">{i18t(lastMaintenanceLocked ? 'parts.lastMaintenanceFromRecords' : 'parts.lastMaintenanceHint')}</p>
                    </div>

                    {/* Running Hours Section */}
                    <div className="border-t border-n-border pt-4">
                        <label className="flex items-center gap-2 cursor-pointer mb-3">
                            <input
                                type="checkbox"
                                {...partForm.register('runningHoursEnabled')}
                                className="w-4 h-4 rounded border-n-border text-n-accent focus:ring-n-accent/25"
                            />
                            <span className="text-sm font-medium text-n-text flex items-center gap-1.5">
                                <Gauge className="w-4 h-4 text-n-accent" />
                                {i18t('runningHours.tracking')}
                            </span>
                        </label>

                        {partForm.watch('runningHoursEnabled') && (
                            <div className="space-y-3 ml-6 bg-n-accent/5 p-3 rounded-lg border border-n-accent/10">
                                <div className="grid grid-cols-2 gap-3">
                                    {partModal.editing?.runningHoursEnabled ? (
                                        <div>
                                            <p className="label text-xs">{i18t('runningHours.currentCounter')}</p>
                                            <p className="text-sm text-n-text">{i18t('runningHours.currentLabel', { hours: Math.round(partModal.editing.currentRunningHours || 0) })}</p>
                                            <p className="text-xs text-n-muted mt-1">{i18t('runningHours.editCounterHint')}</p>
                                        </div>
                                    ) : (
                                        <div>
                                            <label className="label text-xs" htmlFor={fid('part-rh-current')}>{i18t('runningHours.currentCounter')}</label>
                                            <input id={fid('part-rh-current')} type="number" step="0.1" {...partForm.register('currentRunningHours', { valueAsNumber: true })} className="input" placeholder="0" />
                                        </div>
                                    )}
                                    <div>
                                        <label className="label text-xs" htmlFor={fid('part-rh-int')}>{i18t('runningHours.maintIntervalHours')}</label>
                                        <input id={fid('part-rh-int')} type="number" step="0.1" {...partForm.register('maintenanceIntervalHours', { valueAsNumber: true })} className="input" placeholder="500" />
                                    </div>
                                </div>
                                <div>
                                    <label className="label text-xs" htmlFor={fid('part-rh-warn')}>{i18t('runningHours.warningThreshold')}</label>
                                    <input id={fid('part-rh-warn')} type="number" step="0.1" {...partForm.register('warningHoursBefore', { valueAsNumber: true })} className="input w-1/2" placeholder="50" />
                                    <p className="text-xs text-n-muted mt-1">{i18t('runningHours.warningHint')}</p>
                                </div>
                                <div>
                                    <label className="label text-xs" htmlFor={fid('part-rh-last')}>{i18t('runningHours.lastMaintenanceHours')}</label>
                                    <input id={fid('part-rh-last')} type="number" step="0.1" min="0" readOnly={lastMaintenanceLocked} {...partForm.register('lastMaintenanceHours', { valueAsNumber: true })} className="input w-1/2" />
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Substitute Part Section */}
                    <div className="border-t border-n-border pt-4">
                        <p className="text-sm font-medium text-n-text mb-3">{i18t('parts.substituteInfo')}</p>
                        <div className="grid grid-cols-2 gap-4">
                            <div>
                                <label className="label text-xs" htmlFor={fid('part-sub-no')}>{i18t('parts.substituteNumber')}</label>
                                <input id={fid('part-sub-no')} {...partForm.register('substitutePartNumber')} className="input" placeholder={i18t('parts.substituteNumberPlaceholder')} />
                            </div>
                            <div className="col-span-2">
                                <label className="label text-xs" htmlFor={fid('part-sub-note')}>{i18t('parts.substituteNote')}</label>
                                <textarea id={fid('part-sub-note')} {...partForm.register('substitutePartNote')} className="input" rows={2} placeholder={i18t('parts.substituteNotePlaceholder')} />
                            </div>
                        </div>
                    </div>

                    <div>
                        <label className="label" htmlFor={fid('part-desc')}>{i18t('common.description')}</label>
                        <textarea id={fid('part-desc')} {...partForm.register('description')} className="input" rows={2} />
                    </div>
                    {!partModal.editing && <PlanLimitLink error={partMutations.create.error} withReason />}
                    <div className="flex justify-end gap-3 pt-4">
                        <button type="button" onClick={() => setPartModal({ isOpen: false })} className="btn-secondary">{i18t('common.cancel')}</button>
                        <button
                            type="submit"
                            className="btn-primary"
                            disabled={partModal.editing
                                ? partMutations.update.isPending
                                : partMutations.create.isPending}
                        >
                            {partModal.editing ? i18t('common.update') : i18t('common.add')}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Running Hours Update Modal */}
            <Modal isOpen={runningHoursModal.isOpen} onClose={() => setRunningHoursModal({ isOpen: false })} title={i18t('runningHours.updateCounter')}>
                <div className="space-y-4">
                    {runningHoursModal.part && (
                        <div className="bg-n-accent/10 p-3 rounded-lg text-sm">
                            <p className="font-medium text-n-text-sub">{runningHoursModal.part.name}</p>
                            <p className="text-n-accent-light mt-1">
                                {i18t('runningHours.currentLabel', { hours: Math.round(runningHoursModal.part.currentRunningHours || 0) })}
                                {runningHoursModal.part.nextMaintenanceHours != null && (
                                    <span className="ml-2">
                                        • {i18t('runningHours.nextMaintLabel', { hours: Math.round(runningHoursModal.part.nextMaintenanceHours) })}
                                    </span>
                                )}
                            </p>
                        </div>
                    )}
                    <div>
                        <label className="label" htmlFor={fid('rh-reading')}>{i18t('runningHours.newValueLabel')} <span aria-hidden="true">*</span></label>
                        <input
                            id={fid('rh-reading')}
                            type="number"
                            inputMode="decimal"
                            step="0.1"
                            required
                            aria-invalid={rhError ? true : undefined}
                            aria-describedby={rhError ? fid('rh-error') : undefined}
                            value={rhReading}
                            onChange={(e) => { setRhReading(e.target.value); setRhError(''); }}
                            className="input"
                            placeholder={`>= ${Math.round(runningHoursModal.part?.currentRunningHours || 0)}`}
                            min={runningHoursModal.part?.currentRunningHours || 0}
                        />
                        {rhError && <p id={fid('rh-error')} role="alert" className="mt-1 text-xs text-n-crit">{rhError}</p>}
                    </div>
                    {canManage && runningHoursModal.part && rhReading !== '' && parseFloat(rhReading) < (runningHoursModal.part.currentRunningHours || 0) && (
                        <label className="flex items-start gap-2 cursor-pointer text-sm text-n-text">
                            <input
                                type="checkbox"
                                checked={rhCorrection}
                                onChange={(e) => { setRhCorrection(e.target.checked); setRhError(''); }}
                                className="mt-0.5 w-4 h-4 rounded border-n-border text-n-accent focus:ring-n-accent/25"
                            />
                            <span>{i18t('runningHours.correctionConfirm')}</span>
                        </label>
                    )}
                    <div>
                        <label className="label" htmlFor={fid('rh-notes')}>{i18t('measurements.note')}</label>
                        <input
                            id={fid('rh-notes')}
                            value={rhNotes}
                            onChange={(e) => setRhNotes(e.target.value)}
                            className="input"
                            placeholder={i18t('runningHours.notePlaceholder')}
                        />
                    </div>
                    <div className="flex justify-end gap-3 pt-2">
                        <button onClick={() => setRunningHoursModal({ isOpen: false })} className="btn-secondary">{i18t('common.cancel')}</button>
                        <button onClick={() => handleRunningHoursSubmit()} disabled={rhLoading || !rhReading} className="btn-primary">
                            {rhLoading ? i18t('common.saving') : i18t('common.update')}
                        </button>
                    </div>
                </div>
            </Modal>

            {/* Manual Measurement Modal */}
            <Modal
                isOpen={measurementModal.isOpen}
                onClose={() => setMeasurementModal({ isOpen: false })}
                title={`${i18t('measurements.title')}${measurementModal.part ? ` — ${measurementModal.part.name}` : ''}`}
                size="sm"
            >
                {measurementModal.part && (
                    <ManualMeasurementForm
                        partId={measurementModal.part.id}
                        onSuccess={() => setMeasurementModal({ isOpen: false })}
                        onCancel={() => setMeasurementModal({ isOpen: false })}
                    />
                )}
            </Modal>

            {/* BOM (Bill of Materials) Modal */}
            <Modal isOpen={isBomScopeCurrent} onClose={() => setBomModal({ isOpen: false })} title={i18t('bom.modalTitle', { part: isBomScopeCurrent ? bomModal.part?.name || '' : '' })}>
                <div className="space-y-4">
                    {/* Current BOM Entries */}
                    <div>
                        <h4 className="text-sm font-medium text-n-text-sub mb-2">{i18t('bom.definedMaterials')}</h4>
                        {bomEntries.length === 0 ? (
                            <div className="text-center py-6 bg-n-panel-alt rounded-lg">
                                <Package className="w-8 h-8 text-n-muted mx-auto mb-2" />
                                <p className="text-sm text-n-muted">{i18t('bom.empty')}</p>
                                <p className="text-xs text-n-muted mt-1">{i18t('bom.emptyHint')}</p>
                            </div>
                        ) : (
                            <div className="space-y-1.5 max-h-60 overflow-y-auto">
                                {bomEntries.map((bom) => (
                                    <div key={bom.id} className="flex items-center justify-between py-2 px-3 bg-n-panel-alt rounded-lg">
                                        <div className="flex-1 min-w-0">
                                            <div className="flex items-center gap-2">
                                                <span className="text-sm font-medium text-n-text truncate">{bom.inventoryItem?.name}</span>
                                                {bom.inventoryItem?.partNumber && (
                                                    <span className="text-xs text-n-muted">#{bom.inventoryItem.partNumber}</span>
                                                )}
                                            </div>
                                            <div className="flex items-center gap-2 mt-0.5">
                                                <span className="text-xs text-n-muted">
                                                    {i18t('bom.qtyLabel', { count: bom.quantity, unit: bom.inventoryItem?.unit || 'pcs' })}
                                                </span>
                                                <span className={`text-xs ${bom.inventoryItem && new Decimal(bom.inventoryItem.currentStock).lt(new Decimal(bom.quantity)) ? 'text-n-crit font-semibold' : 'text-n-muted'}`}>
                                                    ({i18t('bom.stockLabel', { count: bom.inventoryItem?.currentStock || 0 })})
                                                </span>
                                                {bom.notes && <span className="text-xs text-n-muted italic">— {bom.notes}</span>}
                                            </div>
                                        </div>
                                        <button
                                            onClick={() => handleBomDelete(bom.id)}
                                            className="p-1.5 text-n-muted hover:text-n-crit hover:bg-n-crit/10 rounded-lg transition-colors duration-200 ease-maritime flex-shrink-0"
                                            title={i18t('common.remove')}
                                            aria-label={`${i18t('common.remove')}: ${bom.inventoryItem?.name ?? ''}`}
                                        >
                                            <X className="w-4 h-4" />
                                        </button>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>

                    {/* Add BOM Entry */}
                    <div className="border-t border-n-border pt-4">
                        <h4 className="text-sm font-medium text-n-text-sub mb-2">{i18t('bom.addMaterial')}</h4>
                        <div className="space-y-3">
                            <div>
                                <label className="label text-xs" htmlFor={fid('bom-item')}>{i18t('bom.inventoryItem')} <span aria-hidden="true">*</span></label>
                                <select
                                    id={fid('bom-item')}
                                    required
                                    value={bomNewItemId}
                                    onChange={(e) => setBomNewItemId(e.target.value)}
                                    className="input"
                                >
                                    <option value="">{i18t('common.select2')}</option>
                                    {inventoryItems
                                        .filter((item) => !bomEntries.some((entry) => entry.inventoryItemId === item.id))
                                        .map((item) => (
                                            <option key={item.id} value={item.id}>
                                                {item.name}{item.partNumber ? ` (#${item.partNumber})` : ''} — Stock: {item.currentStock} {item.unit}
                                            </option>
                                        ))
                                    }
                                </select>
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="label text-xs" htmlFor={fid('bom-qty')}>{i18t('purchaseOrders.item.quantity')} <span aria-hidden="true">*</span></label>
                                    <input
                                        id={fid('bom-qty')}
                                        required
                                        type="text"
                                        inputMode="decimal"
                                        value={bomNewQty}
                                        onChange={(e) => setBomNewQty(e.target.value)}
                                        className="input"
                                    />
                                </div>
                                <div>
                                    <label className="label text-xs" htmlFor={fid('bom-notes')}>{i18t('common.note')}</label>
                                    <input
                                        id={fid('bom-notes')}
                                        value={bomNewNotes}
                                        onChange={(e) => setBomNewNotes(e.target.value)}
                                        className="input"
                                        placeholder={i18t('common.optional')}
                                    />
                                </div>
                            </div>
                            <button
                                onClick={handleBomAdd}
                                disabled={bomLoading || !bomNewItemId}
                                className="btn-primary btn-sm w-full"
                            >
                                {bomLoading ? i18t('common.adding') : i18t('bom.addMaterial')}
                            </button>
                        </div>
                    </div>

                    <div className="bg-n-warn/10 p-3 rounded-lg">
                        <p className="text-xs text-n-warn">
                            {i18t('bom.stockNote')}
                        </p>
                    </div>

                    <div className="flex justify-end pt-2">
                        <button onClick={() => setBomModal({ isOpen: false })} className="btn-secondary">{i18t('common.close')}</button>
                    </div>
                </div>
            </Modal>

            {/* Delete Confirmation */}
            <ConfirmDialog
                isOpen={rhConfirmRise}
                onClose={() => setRhConfirmRise(false)}
                onConfirm={() => { setRhConfirmRise(false); void handleRunningHoursSubmit(true); }}
                title={i18t('runningHours.implausibleTitle')}
                message={i18t('runningHours.implausibleMessage', { parts: runningHoursModal.part?.name ?? '' })}
                confirmText={i18t('runningHours.implausibleConfirm')}
                variant="warning"
            />

            <ConfirmDialog
                isOpen={!!deleteDialog}
                onClose={() => setDeleteDialog(null)}
                onConfirm={handleDelete}
                title={i18t('facilities.deleteItemTitle')}
                message={i18t('facilities.deleteItemMessage')}
                confirmText={i18t('common.delete')}
                isDestructive
            />

            {/* QR Label Printing */}
            <Modal isOpen={qrSheetOpen} onClose={() => setQrSheetOpen(false)} title={i18t('qrPrint.title')} size="lg">
                <QRPrintSheet facilityId={f.id} onClose={() => setQrSheetOpen(false)} />
            </Modal>

            <Modal isOpen={bulkEntry === 'import'} onClose={() => setBulkEntry(null)} title={i18t('equipmentImport.importTitle')} size="2xl">
                <EquipmentImportPanel facilityId={f.id} onImported={() => void reconcileHierarchyWrite()} />
            </Modal>
            <Modal isOpen={bulkEntry === 'copy'} onClose={() => setBulkEntry(null)} title={i18t('equipmentImport.copyTitle')} size="lg">
                <EquipmentCopyPanel facilityId={f.id} onCopied={() => void reconcileHierarchyWrite()} />
            </Modal>
        </div>
    );
}
