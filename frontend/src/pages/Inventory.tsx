import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useForm } from 'react-hook-form';
import {
    ArrowsClockwise as RefreshCw,
    CircleNotch as Loader2,
    Package,
    PencilSimple as Edit,
    Plus,
    Trash as Trash2,
    Warning as AlertTriangle,
} from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import type {
    InventoryAdjustmentCommand,
    InventoryCreateInput,
    InventoryFacilityAssignmentInput,
    InventoryItem,
    InventoryUpdateInput,
} from '@shared/types';
import ConfirmDialog from '../components/ConfirmDialog';
import HintButton from '../components/HintButton';
import Modal from '../components/Modal';
import SearchInput from '../components/SearchInput';
import StockLevelBar from '../components/StockLevelBar';
import { useTerminology } from '../hooks/useTerminology';
import { facilitiesAPI, inventoryAPI, suppliersAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import {
    clearInventoryCommand,
    getInventoryCommand,
    getUnresolvedInventoryCommands,
    type InventoryCommandPayload,
} from '../services/inventoryCommandRegistry';
import { assertInventorySuccess, normalizeInventoryFailure } from '../services/inventoryFailure';
import { useAuthStore } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';

interface CatalogForm {
    name: string;
    partNumber: string;
    description: string;
    unit: string;
    minimumStock: number;
    location: string;
    supplierId: string;
    facilityId: string;
}

interface AdjustmentForm {
    type: 'RESTOCK' | 'REMOVE' | 'COUNT_CORRECTION';
    quantity: number;
    newQuantity: number;
    reason: string;
}

interface MappingForm {
    facilityId: string;
    reason: string;
}

interface FacilityOption {
    id: string;
    name: string;
}

interface SupplierOption {
    id: string;
    name: string;
}

const emptyCatalog: CatalogForm = {
    name: '',
    partNumber: '',
    description: '',
    unit: 'pcs',
    minimumStock: 0,
    location: '',
    supplierId: '',
    facilityId: '',
};

const emptyAdjustment: AdjustmentForm = {
    type: 'RESTOCK',
    quantity: 1,
    newQuantity: 0,
    reason: '',
};

const localizedFailureKeys: Record<string, string> = {
    PART_NUMBER_CONFLICT: 'inventory.partNumberConflict',
    INVENTORY_ITEM_IN_USE: 'inventory.itemInUse',
    INVENTORY_FACILITY_IMMUTABLE: 'inventory.facilityImmutable',
    INVENTORY_FACILITY_UNASSIGNED: 'inventory.facilityUnassigned',
    FACILITY_ACCESS_DENIED: 'inventory.facilityAccessDenied',
    INVENTORY_STOCK_OVERFLOW: 'inventory.stockOverflow',
    INVENTORY_VERSION_CONFLICT: 'inventory.versionConflict',
    INSUFFICIENT_STOCK: 'inventory.insufficientStockRetry',
    IDEMPOTENCY_KEY_REUSED: 'inventory.idempotencyKeyReused',
    LEGACY_INVENTORY_MAPPING_CONFLICT: 'inventory.mappingConflict',
};

function failureTranslationKey(code: string | undefined, fallback: string): string {
    return code ? localizedFailureKeys[code] ?? fallback : fallback;
}

export default function Inventory() {
    const { t } = useTranslation();
    const terminology = useTerminology();
    const queryClient = useQueryClient();
    const user = useAuthStore((state) => state.user);
    const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
    const currentFacilityId = useFacilityStore((state) => state.currentFacilityId);
    const principal = isAuthenticated && user
        ? `${user.companyId}:${user.id}`
        : null;

    const [facilityFilter, setFacilityFilter] = useState(currentFacilityId ?? '');
    const [searchQuery, setSearchQuery] = useState('');
    const [showLowStock, setShowLowStock] = useState(false);
    const [showShortageOnly, setShowShortageOnly] = useState(false);
    const [catalogOpen, setCatalogOpen] = useState(false);
    const [editingItem, setEditingItem] = useState<InventoryItem | null>(null);
    const [deleteTarget, setDeleteTarget] = useState<InventoryItem | null>(null);
    const [adjustingItem, setAdjustingItem] = useState<InventoryItem | null>(null);
    const [adjustmentUncertain, setAdjustmentUncertain] = useState(false);
    const [adjustmentNotice, setAdjustmentNotice] = useState<string | null>(null);
    const [showLegacy, setShowLegacy] = useState(false);
    const [mappingItem, setMappingItem] = useState<InventoryItem | null>(null);
    const [mappingUncertain, setMappingUncertain] = useState(false);
    const [submittingAdjustment, setSubmittingAdjustment] = useState(false);
    const [submittingMapping, setSubmittingMapping] = useState(false);
    const [submittingDelete, setSubmittingDelete] = useState(false);

    const adjustmentSubmitLock = useRef(false);
    const mappingSubmitLock = useRef(false);
    const deleteSubmitLock = useRef(false);
    const rehydrationPrincipal = useRef<string | null>(null);

    const catalogForm = useForm<CatalogForm>({ defaultValues: emptyCatalog });
    const adjustmentForm = useForm<AdjustmentForm>({ defaultValues: emptyAdjustment });
    const mappingForm = useForm<MappingForm>({ defaultValues: { facilityId: '', reason: '' } });
    const adjustmentType = adjustmentForm.watch('type');

    const capabilitiesQuery = useQuery({
        queryKey: queryKeys.inventory.capabilities(),
        queryFn: inventoryAPI.getCapabilities,
    });
    const capabilities = capabilitiesQuery.isSuccess && !capabilitiesQuery.isFetching && !capabilitiesQuery.isError
        ? capabilitiesQuery.data?.data
        : undefined;
    const canManageCatalog = capabilities?.manageCatalog === true;
    const canAdjust = capabilities?.adjust === true;
    const canAssignLegacyFacility = capabilities?.assignLegacyFacility === true;

    const facilitiesQuery = useQuery({
        queryKey: queryKeys.facilities.all(),
        queryFn: facilitiesAPI.getAll,
    });
    const facilities = useMemo(
        () => (facilitiesQuery.data?.data ?? []) as FacilityOption[],
        [facilitiesQuery.data?.data],
    );
    const facilitiesReady = facilitiesQuery.isSuccess
        && !facilitiesQuery.isFetching
        && !facilitiesQuery.isError
        && facilities.length > 0;
    const facilityIds = useMemo(() => new Set(facilities.map((facility) => facility.id)), [facilities]);

    const inventoryParams = {
        facilityId: facilityFilter || undefined,
        search: searchQuery.trim() || undefined,
        lowStock: showLowStock || undefined,
        shortageOnly: showShortageOnly || undefined,
    };
    const inventoryQuery = useQuery({
        queryKey: queryKeys.inventory.list(inventoryParams),
        queryFn: () => inventoryAPI.getAll(inventoryParams),
    });

    const suppliersQuery = useQuery({
        queryKey: queryKeys.suppliers.all(),
        queryFn: suppliersAPI.getAll,
        enabled: canManageCatalog,
    });
    const suppliers = (suppliersQuery.data?.data ?? []) as SupplierOption[];

    const legacyQuery = useQuery({
        queryKey: queryKeys.inventory.legacy(),
        queryFn: inventoryAPI.getLegacyUnassigned,
        enabled: canAssignLegacyFacility && showLegacy,
    });

    const invalidateInventory = useCallback(async () => {
        await Promise.all(queryKeys.inventory.mutableRoots().map((queryKey) => (
            queryClient.invalidateQueries({ queryKey })
        )));
    }, [queryClient]);

    const closeCatalog = useCallback(() => {
        setCatalogOpen(false);
        setEditingItem(null);
        catalogForm.reset(emptyCatalog);
    }, [catalogForm]);

    const createMutation = useMutation({
        mutationFn: async (input: InventoryCreateInput) => assertInventorySuccess(await inventoryAPI.create(input)),
    });
    const updateMutation = useMutation({
        mutationFn: async ({ id, input }: { id: string; input: InventoryUpdateInput }) => (
            assertInventorySuccess(await inventoryAPI.update(id, input))
        ),
    });
    const deleteMutation = useMutation({
        mutationFn: async (item: InventoryItem) => assertInventorySuccess(await inventoryAPI.delete(item.id, item.version)),
    });
    const adjustmentMutation = useMutation({
        mutationFn: async ({ id, command }: { id: string; command: InventoryAdjustmentCommand }) => (
            assertInventorySuccess(await inventoryAPI.adjust(id, command))
        ),
    });
    const mappingMutation = useMutation({
        mutationFn: async ({ id, input }: { id: string; input: InventoryFacilityAssignmentInput }) => (
            assertInventorySuccess(await inventoryAPI.assignFacility(id, input))
        ),
    });

    const openCatalog = (item?: InventoryItem) => {
        if (!canManageCatalog || (!item && !facilitiesReady)) return;
        setEditingItem(item ?? null);
        const defaultFacilityId = facilityIds.has(facilityFilter)
            ? facilityFilter
            : currentFacilityId && facilityIds.has(currentFacilityId)
                ? currentFacilityId
                : '';
        catalogForm.reset(item ? {
            name: item.name,
            partNumber: item.partNumber ?? '',
            description: item.description ?? '',
            unit: item.unit,
            minimumStock: item.minimumStock,
            location: item.location ?? '',
            supplierId: item.supplierId ?? '',
            facilityId: item.facilityId ?? '',
        } : { ...emptyCatalog, facilityId: defaultFacilityId });
        setCatalogOpen(true);
    };

    const submitCatalog = async (values: CatalogForm) => {
        if (!canManageCatalog
            || (!editingItem && (!facilitiesReady || !facilityIds.has(values.facilityId)))) {
            closeCatalog();
            return;
        }
        const catalog = {
            name: values.name.trim(),
            unit: values.unit,
            minimumStock: Number(values.minimumStock),
            partNumber: values.partNumber.trim() || null,
            description: values.description.trim() || null,
            location: values.location.trim() || null,
            supplierId: values.supplierId || null,
        };
        try {
            if (editingItem) {
                await updateMutation.mutateAsync({
                    id: editingItem.id,
                    input: { ...catalog, expectedVersion: editingItem.version },
                });
                toast.success(t('common.updated'));
            } else {
                await createMutation.mutateAsync({ ...catalog, facilityId: values.facilityId });
                toast.success(t('inventory.itemAdded'));
            }
            await invalidateInventory();
            closeCatalog();
        } catch (error) {
            const failure = normalizeInventoryFailure(error);
            if (failure.code === 'INVENTORY_VERSION_CONFLICT') {
                toast.error(t('inventory.versionConflict'));
                await invalidateInventory();
                closeCatalog();
                return;
            }
            toast.error(t(failureTranslationKey(
                failure.code,
                editingItem ? 'common.couldNotUpdate' : 'common.couldNotAdd',
            )));
        }
    };

    const closeDelete = useCallback(() => {
        if (deleteSubmitLock.current) return;
        setDeleteTarget(null);
    }, []);

    const confirmDelete = async () => {
        if (!deleteTarget || !canManageCatalog || deleteSubmitLock.current) {
            if (!deleteSubmitLock.current) setDeleteTarget(null);
            return;
        }
        deleteSubmitLock.current = true;
        setSubmittingDelete(true);
        try {
            await deleteMutation.mutateAsync(deleteTarget);
            toast.success(t('common.deleted'));
            setDeleteTarget(null);
            await invalidateInventory();
        } catch (error) {
            const failure = normalizeInventoryFailure(error);
            if (failure.code === 'INVENTORY_VERSION_CONFLICT') {
                toast.error(t('inventory.versionConflict'));
                setDeleteTarget(null);
                await invalidateInventory();
                return;
            }
            toast.error(t(failureTranslationKey(failure.code, 'common.couldNotDelete')));
            if (failure.code === 'INVENTORY_ITEM_IN_USE') {
                setDeleteTarget(null);
                await invalidateInventory();
            }
        } finally {
            deleteSubmitLock.current = false;
            setSubmittingDelete(false);
        }
    };

    const openAdjustment = (item: InventoryItem) => {
        if (!canAdjust) return;
        setAdjustmentUncertain(false);
        setAdjustmentNotice(null);
        setAdjustingItem(item);
        adjustmentForm.reset({ ...emptyAdjustment, newQuantity: item.currentStock });
    };

    const closeAdjustment = () => {
        if (submittingAdjustment) return;
        setAdjustmentUncertain(false);
        setAdjustmentNotice(null);
        setAdjustingItem(null);
        adjustmentForm.reset(emptyAdjustment);
    };

    const submitAdjustment = async (values: AdjustmentForm) => {
        if (!adjustingItem || !principal || !canAdjust || adjustmentSubmitLock.current) {
            if (!canAdjust) setAdjustingItem(null);
            return;
        }
        const item = adjustingItem;
        adjustmentSubmitLock.current = true;
        setSubmittingAdjustment(true);
        setAdjustmentNotice(null);
        const reason = values.reason.trim();
        const payload: InventoryCommandPayload = values.type === 'COUNT_CORRECTION'
            ? { type: values.type, newQuantity: Number(values.newQuantity), reason, expectedVersion: item.version }
            : values.type === 'REMOVE'
                ? { type: values.type, quantity: Number(values.quantity), reason, expectedVersion: item.version }
                : {
                    type: values.type,
                    quantity: Number(values.quantity),
                    ...(reason ? { reason } : {}),
                    expectedVersion: item.version,
                };
        const registered = getInventoryCommand(principal, 'adjustment', item.id, payload);
        const command = { ...payload, idempotencyKey: registered.idempotencyKey } as InventoryAdjustmentCommand;
        try {
            await adjustmentMutation.mutateAsync({ id: item.id, command });
            clearInventoryCommand(principal, 'adjustment', item.id);
            toast.success(t('inventory.movementSaved'));
            await invalidateInventory();
            setAdjustingItem(null);
            adjustmentForm.reset(emptyAdjustment);
            setAdjustmentUncertain(false);
        } catch (error) {
            const failure = normalizeInventoryFailure(error);
            if (!failure.definitive) {
                setAdjustmentUncertain(true);
                toast.error(t('inventory.uncertainRetry'));
                return;
            }
            clearInventoryCommand(principal, 'adjustment', item.id);
            setAdjustmentUncertain(false);
            if (failure.code === 'INVENTORY_VERSION_CONFLICT') {
                toast.error(t('inventory.versionConflict'));
                await invalidateInventory();
                setAdjustingItem(null);
                return;
            }
            if (failure.code === 'INSUFFICIENT_STOCK') {
                try {
                    const refreshed = assertInventorySuccess(await inventoryAPI.getById(item.id));
                    setAdjustingItem(refreshed.data);
                    setAdjustmentNotice('inventory.insufficientStockRetry');
                    await invalidateInventory();
                } catch {
                    setAdjustmentNotice('inventory.refreshFailed');
                }
                return;
            }
            if (failure.code === 'IDEMPOTENCY_KEY_REUSED') {
                toast.error(t('inventory.idempotencyKeyReused'));
                return;
            }
            toast.error(t(failureTranslationKey(failure.code, 'common.operationFailed')));
        } finally {
            adjustmentSubmitLock.current = false;
            setSubmittingAdjustment(false);
        }
    };

    const openMapping = (item: InventoryItem) => {
        if (!canAssignLegacyFacility || !facilitiesReady) return;
        setMappingUncertain(false);
        setMappingItem(item);
        mappingForm.reset({ facilityId: '', reason: '' });
    };

    const closeMapping = useCallback(() => {
        if (mappingSubmitLock.current) return;
        setMappingUncertain(false);
        setMappingItem(null);
        mappingForm.reset({ facilityId: '', reason: '' });
    }, [mappingForm]);

    const submitMapping = async (values: MappingForm) => {
        if (!mappingItem
            || !principal
            || !canAssignLegacyFacility
            || !facilitiesReady
            || !facilityIds.has(values.facilityId)
            || mappingSubmitLock.current) {
            if (!canAssignLegacyFacility || !facilitiesReady) setMappingItem(null);
            return;
        }
        const item = mappingItem;
        mappingSubmitLock.current = true;
        setSubmittingMapping(true);
        const payload = {
            facilityId: values.facilityId,
            expectedVersion: item.version,
            reason: values.reason.trim(),
        };
        const registered = getInventoryCommand(principal, 'facility-mapping', item.id, payload);
        const input: InventoryFacilityAssignmentInput = {
            ...payload,
            idempotencyKey: registered.idempotencyKey,
        };
        try {
            await mappingMutation.mutateAsync({ id: item.id, input });
            clearInventoryCommand(principal, 'facility-mapping', item.id);
            toast.success(t('inventory.facilityAssigned'));
            setMappingItem(null);
            mappingForm.reset({ facilityId: '', reason: '' });
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: queryKeys.inventory.legacy() }),
                invalidateInventory(),
            ]);
        } catch (error) {
            const failure = normalizeInventoryFailure(error);
            if (!failure.definitive) {
                setMappingUncertain(true);
                toast.error(t('inventory.uncertainRetry'));
                return;
            }
            clearInventoryCommand(principal, 'facility-mapping', item.id);
            setMappingUncertain(false);
            if (failure.code === 'IDEMPOTENCY_KEY_REUSED') toast.error(t('inventory.idempotencyKeyReused'));
            else if (failure.code === 'LEGACY_INVENTORY_MAPPING_CONFLICT') toast.error(t('inventory.mappingConflict'));
            else if (failure.code === 'INVENTORY_VERSION_CONFLICT') {
                toast.error(t('inventory.versionConflict'));
                setMappingItem(null);
                await queryClient.invalidateQueries({ queryKey: queryKeys.inventory.legacy() });
            } else if (failure.code === 'INVENTORY_FACILITY_IMMUTABLE') {
                toast.error(t('inventory.facilityImmutable'));
                setMappingItem(null);
                await Promise.all([
                    queryClient.invalidateQueries({ queryKey: queryKeys.inventory.legacy() }),
                    invalidateInventory(),
                ]);
            } else toast.error(t(failureTranslationKey(failure.code, 'common.operationFailed')));
        } finally {
            mappingSubmitLock.current = false;
            setSubmittingMapping(false);
        }
    };

    useEffect(() => {
        if (canManageCatalog) return;
        closeCatalog();
        setDeleteTarget(null);
    }, [canManageCatalog, closeCatalog]);

    useEffect(() => {
        if (canAdjust) return;
        setAdjustingItem(null);
        setAdjustmentUncertain(false);
        setAdjustmentNotice(null);
        adjustmentForm.reset(emptyAdjustment);
    }, [adjustmentForm, canAdjust]);

    useEffect(() => {
        if (canAssignLegacyFacility && facilitiesReady) return;
        setMappingItem(null);
        setMappingUncertain(false);
        mappingForm.reset({ facilityId: '', reason: '' });
    }, [canAssignLegacyFacility, facilitiesReady, mappingForm]);

    useEffect(() => {
        if (!facilitiesReady) {
            if (catalogOpen && !editingItem) closeCatalog();
            return;
        }
        if (facilityFilter && !facilityIds.has(facilityFilter)) setFacilityFilter('');
        if (catalogOpen && !editingItem) {
            const selectedFacility = catalogForm.getValues('facilityId');
            if (selectedFacility && !facilityIds.has(selectedFacility)) closeCatalog();
        }
        if (mappingItem) {
            const selectedFacility = mappingForm.getValues('facilityId');
            if (selectedFacility && !facilityIds.has(selectedFacility)) closeMapping();
        }
    }, [
        catalogForm,
        catalogOpen,
        closeCatalog,
        closeMapping,
        editingItem,
        facilitiesReady,
        facilityFilter,
        facilityIds,
        mappingForm,
        mappingItem,
    ]);

    useEffect(() => {
        if (!principal || rehydrationPrincipal.current === principal) return;
        const unresolved = getUnresolvedInventoryCommands(principal);
        const command = unresolved.find((candidate) => (
            candidate.kind === 'adjustment'
                ? canAdjust
                : canAssignLegacyFacility
                    && facilitiesReady
                    && 'facilityId' in candidate.payload
                    && facilityIds.has(candidate.payload.facilityId)
        ));
        if (!command) return;
        rehydrationPrincipal.current = principal;
        let cancelled = false;
        void (async () => {
            try {
                const response = assertInventorySuccess(await inventoryAPI.getById(command.itemId));
                if (cancelled) return;
                if (response.data.id !== command.itemId) throw new Error('Inventory command item mismatch');
                if (command.kind === 'adjustment' && 'type' in command.payload) {
                    const payload = command.payload;
                    setAdjustingItem({ ...response.data, version: payload.expectedVersion });
                    setAdjustmentUncertain(true);
                    setAdjustmentNotice(null);
                    adjustmentForm.reset({
                        type: payload.type,
                        quantity: payload.type === 'COUNT_CORRECTION' ? 1 : payload.quantity,
                        newQuantity: payload.type === 'COUNT_CORRECTION' ? payload.newQuantity : response.data.currentStock,
                        reason: payload.reason ?? '',
                    });
                } else if (command.kind === 'facility-mapping' && 'facilityId' in command.payload) {
                    setShowLegacy(true);
                    setMappingItem({ ...response.data, version: command.payload.expectedVersion });
                    setMappingUncertain(true);
                    mappingForm.reset({
                        facilityId: command.payload.facilityId,
                        reason: command.payload.reason,
                    });
                }
            } catch {
                rehydrationPrincipal.current = null;
            }
        })();
        return () => { cancelled = true; };
    }, [
        adjustmentForm,
        canAdjust,
        canAssignLegacyFacility,
        facilitiesReady,
        facilityIds,
        mappingForm,
        principal,
    ]);

    const items = [...(inventoryQuery.data?.data ?? [])].sort((left, right) => left.name.localeCompare(right.name));

    const itemActions = (item: InventoryItem) => (
        <div className="flex justify-end gap-1">
            {canAdjust && (
                <button
                    type="button"
                    onClick={() => openAdjustment(item)}
                    className="min-h-11 min-w-11 rounded-lg p-2 text-n-muted hover:text-n-ok focus-visible:outline focus-visible:outline-2"
                    aria-label={t('inventory.adjustItemTitle', { name: item.name })}
                    title={t('inventory.adjustItemTitle', { name: item.name })}
                >
                    <RefreshCw className="h-4 w-4" />
                </button>
            )}
            {canManageCatalog && (
                <>
                    <button type="button" onClick={() => openCatalog(item)} className="min-h-11 min-w-11 rounded-lg p-2 text-n-muted hover:text-n-text-sub" aria-label={t('inventory.editItemTitle', { name: item.name })}>
                        <Edit className="h-4 w-4" />
                    </button>
                    <button type="button" onClick={() => setDeleteTarget(item)} className="min-h-11 min-w-11 rounded-lg p-2 text-n-muted hover:text-n-crit" aria-label={t('inventory.deleteItemTitle', { name: item.name })}>
                        <Trash2 className="h-4 w-4" />
                    </button>
                </>
            )}
        </div>
    );

    return (
        <div className="space-y-6">
            <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                    <div className="flex items-center gap-2">
                        <h1 className="page-title">{t('inventory.title')}</h1>
                        <HintButton hint={t('inventory.hint', { part: terminology.part.toLowerCase(), lowStock: t('inventory.lowStock') })} />
                    </div>
                    <p className="page-subtitle">{t('inventory.subtitle')}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                    {canAssignLegacyFacility && (
                        <button type="button" className="btn-secondary min-h-11" onClick={() => setShowLegacy((value) => !value)}>
                            {t('inventory.legacyReconciliation')}
                        </button>
                    )}
                    {canManageCatalog && (
                        <button type="button" className="btn-primary min-h-11" onClick={() => openCatalog()} disabled={!facilitiesReady}>
                            <Plus className="mr-2 h-5 w-5" />{t('common.newItem')}
                        </button>
                    )}
                </div>
            </header>

            {capabilitiesQuery.isError && (
                <div role="alert" className="card border border-n-crit/30 p-4">
                    <p className="text-sm text-n-crit">{t('inventory.capabilitiesFailed')}</p>
                    <button type="button" className="btn-secondary mt-3 min-h-11" onClick={() => capabilitiesQuery.refetch()}>{t('common.retry')}</button>
                </div>
            )}

            {(facilitiesQuery.isLoading || facilitiesQuery.isFetching) && (
                <div role="status" className="card p-4 text-sm text-n-muted">
                    {t('inventory.facilitiesLoading')}
                </div>
            )}
            {facilitiesQuery.isError && (
                <div role="alert" className="card border border-n-crit/30 p-4">
                    <p className="text-sm text-n-crit">{t('inventory.facilitiesLoadFailed')}</p>
                    <button type="button" className="btn-secondary mt-3 min-h-11" onClick={() => facilitiesQuery.refetch()}>{t('inventory.retryFacilities')}</button>
                </div>
            )}
            {facilitiesQuery.isSuccess && !facilitiesQuery.isFetching && facilities.length === 0 && (
                <div role="alert" className="card border border-n-warn/30 p-4 text-sm text-n-warn">
                    {t('inventory.noAccessibleFacilities')}
                </div>
            )}

            <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(240px,1fr)_280px_auto_auto]">
                <SearchInput value={searchQuery} onChange={setSearchQuery} placeholder={t('inventory.searchPlaceholder')} />
                <label className="sr-only" htmlFor="inventory-facility-filter">{t('inventory.facilityFilter')}</label>
                <select id="inventory-facility-filter" className="select min-h-11" aria-label={t('inventory.facilityFilter')} value={facilityFilter} onChange={(event) => setFacilityFilter(event.target.value)} disabled={!facilitiesReady}>
                    <option value="">{t('inventory.allFacilities')}</option>
                    {facilities.map((facility) => <option key={facility.id} value={facility.id}>{facility.name}</option>)}
                </select>
                <button type="button" onClick={() => setShowLowStock((value) => !value)} className={`min-h-11 rounded-lg border px-3 text-sm ${showLowStock ? 'border-n-warn text-n-warn' : 'border-n-border text-n-text-sub'}`} aria-pressed={showLowStock}>
                    {t('inventory.lowStock')}
                </button>
                <button type="button" onClick={() => setShowShortageOnly((value) => !value)} className={`min-h-11 rounded-lg border px-3 text-sm ${showShortageOnly ? 'border-n-warn text-n-warn' : 'border-n-border text-n-text-sub'}`} aria-pressed={showShortageOnly}>
                    {t('inventory.shortageOnly')}
                </button>
            </section>

            {inventoryQuery.isLoading ? (
                <div className="card space-y-3 p-6" aria-label={t('inventory.loading')}>
                    {[1, 2, 3].map((value) => <div key={value} className="h-12 skeleton rounded-lg" />)}
                </div>
            ) : inventoryQuery.isError ? (
                <div role="alert" className="card flex flex-col items-center p-10 text-center">
                    <AlertTriangle className="mb-3 h-8 w-8 text-n-crit" />
                    <p className="font-semibold text-n-text">{t('inventory.loadFailed')}</p>
                    <button type="button" className="btn-secondary mt-4 min-h-11" onClick={() => inventoryQuery.refetch()}>{t('common.retry')}</button>
                </div>
            ) : items.length === 0 ? (
                <div className="card flex flex-col items-center py-16 text-center">
                    <Package size={32} className="mb-4 text-n-muted" />
                    <p className="font-semibold text-n-text">{t('common.noItemsFound')}</p>
                    <p className="mt-1 text-sm text-n-muted">{t('inventory.emptyForFilters')}</p>
                </div>
            ) : (
                <>
                    <div data-testid="inventory-desktop" className="card hidden overflow-x-auto md:block">
                        <table className="w-full">
                            <thead><tr className="border-b border-n-border text-left text-xs uppercase text-n-muted">
                                <th className="px-4 py-3">{t('inventory.item')}</th>
                                <th className="px-4 py-3">{t('inventory.facility')}</th>
                                <th className="px-4 py-3">{t('inventory.partNo')}</th>
                                <th className="px-4 py-3 text-center">{t('inventory.stock')}</th>
                                <th className="px-4 py-3 text-center">{t('inventory.min')}</th>
                                <th className="px-4 py-3">{t('inventory.location')}</th>
                                <th className="px-4 py-3"><span className="sr-only">{t('common.actions')}</span></th>
                            </tr></thead>
                            <tbody className="divide-y divide-n-border/50">
                                {items.map((item) => (
                                    <tr key={item.id} data-inventory-item className="hover:bg-n-accent/[0.09]">
                                        <td className="px-4 py-3"><p className="font-medium text-n-text">{item.name}</p><p className="text-xs text-n-muted">{item.description}</p></td>
                                        <td className="px-4 py-3 text-sm text-n-muted">{item.facility?.name ?? t('inventory.unassigned')}</td>
                                        <td className="px-4 py-3 text-sm text-n-muted">{item.partNumber ?? t('inventory.notAvailable')}</td>
                                        <td className="px-4 py-3 text-center font-semibold">{item.currentStock}</td>
                                        <td className="px-4 py-3 text-center"><span>{item.minimumStock}</span><StockLevelBar current={item.currentStock} min={item.minimumStock} /></td>
                                        <td className="px-4 py-3 text-sm text-n-muted">{item.location ?? t('inventory.notAvailable')}</td>
                                        <td className="px-4 py-3">{itemActions(item)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <div data-testid="inventory-mobile" className="grid gap-3 md:hidden">
                        {items.map((item) => (
                            <article key={item.id} data-inventory-item className="card p-4">
                                <div className="flex items-start justify-between gap-3">
                                    <div><h2 className="font-semibold text-n-text">{item.name}</h2><p className="text-sm text-n-muted">{item.facility?.name ?? t('inventory.unassigned')}</p></div>
                                    <span className="rounded-lg bg-n-panel-alt px-3 py-1 font-semibold">{item.currentStock} {t(`units.${item.unit}`, item.unit)}</span>
                                </div>
                                <dl className="mt-3 grid grid-cols-2 gap-2 text-sm"><div><dt className="text-n-muted">{t('inventory.partNo')}</dt><dd>{item.partNumber ?? t('inventory.notAvailable')}</dd></div><div><dt className="text-n-muted">{t('inventory.location')}</dt><dd>{item.location ?? t('inventory.notAvailable')}</dd></div></dl>
                                <div className="mt-2">{itemActions(item)}</div>
                            </article>
                        ))}
                    </div>
                </>
            )}

            {canAssignLegacyFacility && showLegacy && (
                <section className="card space-y-4 p-5" aria-labelledby="legacy-heading">
                    <div><h2 id="legacy-heading" className="text-lg font-semibold">{t('inventory.legacyReconciliation')}</h2><p className="mt-1 text-sm text-n-warn">{t('inventory.legacyBlocker')}</p></div>
                    {!facilitiesReady && (
                        <p role="alert" className="rounded-lg bg-n-warn/10 p-3 text-sm text-n-warn">{t('inventory.mappingFacilitiesBlocked')}</p>
                    )}
                    {legacyQuery.isLoading ? <p>{t('inventory.legacyLoading')}</p> : legacyQuery.isError ? (
                        <div role="alert"><p>{t('inventory.legacyLoadFailed')}</p><button type="button" className="btn-secondary mt-2 min-h-11" onClick={() => legacyQuery.refetch()}>{t('common.retry')}</button></div>
                    ) : (legacyQuery.data?.data.length ?? 0) === 0 ? <p>{t('inventory.noLegacyItems')}</p> : (
                        <ul className="divide-y divide-n-border">{legacyQuery.data?.data.map((item) => <li key={item.id} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between"><div><p className="font-medium">{item.name}</p><p className="text-sm text-n-muted">{item.partNumber ?? t('inventory.notAvailable')}</p></div><button type="button" className="btn-secondary min-h-11" onClick={() => openMapping(item)} aria-label={t('inventory.assignFacilityTitle', { name: item.name })} disabled={!facilitiesReady}>{t('inventory.assignFacilityAction')}</button></li>)}</ul>
                    )}
                </section>
            )}

            <Modal isOpen={catalogOpen} onClose={closeCatalog} title={editingItem ? t('common.editItem') : t('inventory.newItem')} size="lg">
                <form onSubmit={catalogForm.handleSubmit(submitCatalog)} className="space-y-4">
                    {!editingItem && <div className="rounded-lg bg-n-accent/10 p-3 text-sm text-n-text-sub">{t('inventory.openingStockZero')}</div>}
                    <div className="grid gap-4 sm:grid-cols-2">
                        <div><label className="label" htmlFor="inventory-name">{t('inventory.itemName')}</label><input id="inventory-name" className="input" {...catalogForm.register('name', { required: t('common.nameRequired') })} />{catalogForm.formState.errors.name && <p className="mt-1 text-sm text-n-crit">{catalogForm.formState.errors.name.message}</p>}</div>
                        {!editingItem && <div><label className="label" htmlFor="inventory-create-facility">{t('inventory.facility')}</label><select id="inventory-create-facility" className="select" {...catalogForm.register('facilityId', { required: t('inventory.facilityRequired') })}><option value="">{t('common.select')}</option>{facilities.map((facility) => <option key={facility.id} value={facility.id}>{facility.name}</option>)}</select>{catalogForm.formState.errors.facilityId && <p className="mt-1 text-sm text-n-crit">{catalogForm.formState.errors.facilityId.message}</p>}</div>}
                        <div><label className="label" htmlFor="inventory-part-number">{t('inventory.partNumberLabel', { part: terminology.part })}</label><input id="inventory-part-number" className="input" placeholder={t('inventory.partNumberPlaceholder')} {...catalogForm.register('partNumber')} /></div>
                        <div><label className="label" htmlFor="inventory-unit">{t('inventory.unit')}</label><select id="inventory-unit" className="select" {...catalogForm.register('unit', { required: true })}>{['pcs', 'kg', 'lt', 'mt', 'box', 'set'].map((unit) => <option key={unit} value={unit}>{t(`units.${unit}`, unit)}</option>)}</select></div>
                        <div><label className="label" htmlFor="inventory-minimum">{t('inventory.minimumStock')}</label><input id="inventory-minimum" type="number" min="0" className="input" {...catalogForm.register('minimumStock', { required: true, valueAsNumber: true, min: { value: 0, message: t('inventory.stockMin') } })} /></div>
                        <div><label className="label" htmlFor="inventory-location">{t('inventory.location')}</label><input id="inventory-location" className="input" placeholder={t('inventory.locationPlaceholder')} {...catalogForm.register('location')} /></div>
                        <div><label className="label" htmlFor="inventory-supplier">{t('inventory.supplier')}</label><select id="inventory-supplier" className="select" {...catalogForm.register('supplierId')}><option value="">{t('common.select')}</option>{suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}</select></div>
                    </div>
                    <div><label className="label" htmlFor="inventory-description">{t('common.description')}</label><textarea id="inventory-description" className="input" rows={2} {...catalogForm.register('description')} /></div>
                    <div className="flex justify-end gap-3"><button type="button" className="btn-secondary min-h-11" onClick={closeCatalog}>{t('common.cancel')}</button><button type="submit" className="btn-primary min-h-11" disabled={!canManageCatalog || (!editingItem && !facilitiesReady) || createMutation.isPending || updateMutation.isPending}>{(createMutation.isPending || updateMutation.isPending) && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{editingItem ? t('common.update') : t('common.add')}</button></div>
                </form>
            </Modal>

            <Modal isOpen={Boolean(adjustingItem)} onClose={closeAdjustment} title={t('inventory.adjustItemTitle', { name: adjustingItem?.name ?? '' })} size="sm">
                <form onSubmit={adjustmentForm.handleSubmit(submitAdjustment)} className="space-y-4">
                    <p className="text-sm text-n-muted">{t('inventory.availableStockValue', { count: adjustingItem?.currentStock ?? 0 })}</p>
                    {adjustmentNotice && <p role="alert" className="rounded-lg bg-n-warn/10 p-3 text-sm text-n-warn">{t(adjustmentNotice)}</p>}
                    {adjustmentUncertain && <p role="alert" className="rounded-lg bg-n-warn/10 p-3 text-sm text-n-warn">{t('inventory.uncertainRetry')}</p>}
                    <div><label className="label" htmlFor="inventory-adjustment-type">{t('inventory.movementType')}</label><select id="inventory-adjustment-type" className="select" {...adjustmentForm.register('type')}><option value="RESTOCK">{t('inventory.restock')}</option><option value="REMOVE">{t('inventory.remove')}</option><option value="COUNT_CORRECTION">{t('inventory.countCorrection')}</option></select></div>
                    {adjustmentType === 'COUNT_CORRECTION' ? <div><label className="label" htmlFor="inventory-new-quantity">{t('inventory.countedStock')}</label><input id="inventory-new-quantity" type="number" min="0" className="input" {...adjustmentForm.register('newQuantity', { required: true, valueAsNumber: true, min: 0 })} /></div> : <div><label className="label" htmlFor="inventory-quantity">{t('inventory.quantity')}</label><input id="inventory-quantity" type="number" min="1" className="input" {...adjustmentForm.register('quantity', { required: true, valueAsNumber: true, min: 1 })} /></div>}
                    <div><label className="label" htmlFor="inventory-reason">{t('inventory.movementReason')}</label><textarea id="inventory-reason" className="input" rows={3} {...adjustmentForm.register('reason', { validate: (value) => adjustmentType === 'RESTOCK' || value.trim().length > 0 || t('inventory.reasonRequired') })} />{adjustmentForm.formState.errors.reason && <p className="mt-1 text-sm text-n-crit">{adjustmentForm.formState.errors.reason.message}</p>}</div>
                    <div className="flex justify-end gap-3"><button type="button" className="btn-secondary min-h-11" onClick={closeAdjustment}>{t('common.cancel')}</button><button type="submit" className="btn-primary min-h-11" disabled={!canAdjust || submittingAdjustment}>{submittingAdjustment && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{adjustmentUncertain ? t('inventory.retrySameCommand') : t('common.save')}</button></div>
                </form>
            </Modal>

            <Modal isOpen={Boolean(mappingItem)} onClose={closeMapping} title={t('inventory.assignFacilityTitle', { name: mappingItem?.name ?? '' })} size="sm">
                <form onSubmit={mappingForm.handleSubmit(submitMapping)} className="space-y-4">
                    <p className="rounded-lg bg-n-warn/10 p-3 text-sm text-n-warn">{t('inventory.mappingNoGuess')}</p>
                    {mappingUncertain && <p role="alert" className="text-sm text-n-warn">{t('inventory.uncertainRetry')}</p>}
                    <div><label className="label" htmlFor="inventory-mapping-facility">{t('inventory.facility')}</label><select id="inventory-mapping-facility" className="select" {...mappingForm.register('facilityId', { required: t('inventory.facilityRequired') })}><option value="">{t('common.select')}</option>{facilities.map((facility) => <option key={facility.id} value={facility.id}>{facility.name}</option>)}</select>{mappingForm.formState.errors.facilityId && <p className="mt-1 text-sm text-n-crit">{mappingForm.formState.errors.facilityId.message}</p>}</div>
                    <div><label className="label" htmlFor="inventory-mapping-reason">{t('inventory.mappingReason')}</label><textarea id="inventory-mapping-reason" className="input" rows={3} {...mappingForm.register('reason', { validate: (value) => value.trim().length > 0 || t('inventory.reasonRequired') })} />{mappingForm.formState.errors.reason && <p className="mt-1 text-sm text-n-crit">{mappingForm.formState.errors.reason.message}</p>}</div>
                    <div className="flex justify-end gap-3"><button type="button" className="btn-secondary min-h-11" onClick={closeMapping}>{t('common.cancel')}</button><button type="submit" className="btn-primary min-h-11" disabled={!canAssignLegacyFacility || !facilitiesReady || submittingMapping}>{submittingMapping && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{mappingUncertain ? t('inventory.retrySameCommand') : t('inventory.assignFacilityAction')}</button></div>
                </form>
            </Modal>

            <ConfirmDialog isOpen={Boolean(deleteTarget)} onClose={closeDelete} onConfirm={confirmDelete} title={t('inventory.deleteItem')} message={t('common.deleteConfirm')} confirmText={t('common.delete')} cancelText={t('common.cancel')} isLoading={submittingDelete} isDestructive />
        </div>
    );
}
