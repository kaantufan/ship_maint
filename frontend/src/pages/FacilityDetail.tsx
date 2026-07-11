import { useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { facilitiesAPI, systemsAPI, partsAPI, runningHoursAPI, bomAPI, inventoryAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, isAdmin } from '../store/authStore';
import { useTerminology } from '../hooks/useTerminology';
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
    X
} from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import HintButton from '../components/HintButton';
import QRCodeButton from '../components/QRCodeButton';
import QRPrintSheet from '../components/QRPrintSheet';
import ManualMeasurementForm from '../components/measurements/ManualMeasurementForm';
import { useForm } from 'react-hook-form';
import { format } from 'date-fns';

export default function FacilityDetail() {
    const { id } = useParams<{ id: string }>();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const user = useAuthStore((state) => state.user);
    const t = useTerminology();
    const { t: i18t } = useTranslation();
    const canManage = isAdmin(user);

    // Expansion states
    const [expandedSystems, setExpandedSystems] = useState<Set<string>>(new Set());

    // Modal states
    const [systemModal, setSystemModal] = useState<{ isOpen: boolean; editing?: any }>({ isOpen: false });
    const [partModal, setPartModal] = useState<{ isOpen: boolean; editing?: any; systemId?: string }>({ isOpen: false });
    const [deleteDialog, setDeleteDialog] = useState<{ isOpen: boolean; type: string; id: string } | null>(null);
    const [qrSheetOpen, setQrSheetOpen] = useState(false);

    // Form hooks
    const systemForm = useForm<{ name: string; description?: string }>();
    const partForm = useForm<{ name: string; partNumber?: string; description?: string; criticality?: string; maintenanceIntervalDays?: number; warningDaysBefore?: number; runningHoursEnabled?: boolean; currentRunningHours?: number; maintenanceIntervalHours?: number; warningHoursBefore?: number; substitutePartNumber?: string; substitutePartNote?: string }>();

    // Running hours modal state
    const [runningHoursModal, setRunningHoursModal] = useState<{ isOpen: boolean; part?: any }>({ isOpen: false });
    const [rhReading, setRhReading] = useState('');
    const [rhNotes, setRhNotes] = useState('');
    const [rhLoading, setRhLoading] = useState(false);

    // Manual measurement modal state
    const [measurementModal, setMeasurementModal] = useState<{ isOpen: boolean; part?: any }>({ isOpen: false });

    // BOM modal state
    const [bomModal, setBomModal] = useState<{ isOpen: boolean; part?: any }>({ isOpen: false });
    const [bomNewItemId, setBomNewItemId] = useState('');
    const [bomNewQty, setBomNewQty] = useState('1');
    const [bomNewNotes, setBomNewNotes] = useState('');
    const [bomLoading, setBomLoading] = useState(false);

    // Queries
    const { data: facility, isLoading } = useQuery({
        queryKey: queryKeys.facilities.detail(id!),
        queryFn: () => facilitiesAPI.getById(id!),
        enabled: !!id
    });

    // BOM query — only when bomModal is open
    const { data: bomData, refetch: refetchBom } = useQuery({
        queryKey: queryKeys.bom.byPart(bomModal.part?.id),
        queryFn: () => bomAPI.getByPart(bomModal.part!.id),
        enabled: bomModal.isOpen && !!bomModal.part
    });

    // Inventory items for BOM dropdown
    const { data: inventoryData } = useQuery({
        queryKey: queryKeys.inventory.forBom(),
        queryFn: () => inventoryAPI.getAll({ limit: 500 }),
        enabled: bomModal.isOpen
    });

    // Mutations
    const systemMutations = {
        create: useMutation({
            mutationFn: (data: any) => systemsAPI.create({ ...data, facilityId: id }),
            onSuccess: () => { queryClient.invalidateQueries({ queryKey: queryKeys.facilities.detail(id!) }); toast.success(i18t('facilities.systemAdded', { system: t.system })); setSystemModal({ isOpen: false }); },
            onError: (error: any) => toast.error(error.response?.data?.error || i18t('facilities.systemAddFailed', { system: t.system }))
        }),
        update: useMutation({
            mutationFn: ({ systemId, data }: { systemId: string; data: any }) => systemsAPI.update(systemId, data),
            onSuccess: () => { queryClient.invalidateQueries({ queryKey: queryKeys.facilities.detail(id!) }); toast.success(i18t('facilities.systemUpdated', { system: t.system })); setSystemModal({ isOpen: false }); },
            onError: (error: any) => toast.error(error.response?.data?.error || i18t('facilities.systemUpdateFailed', { system: t.system }))
        }),
        delete: useMutation({
            mutationFn: (systemId: string) => systemsAPI.delete(systemId),
            onSuccess: () => { queryClient.invalidateQueries({ queryKey: queryKeys.facilities.detail(id!) }); toast.success(i18t('facilities.systemDeleted', { system: t.system })); setDeleteDialog(null); },
            onError: (error: any) => toast.error(error.response?.data?.error || i18t('facilities.systemDeleteFailed', { system: t.system }))
        })
    };

    const partMutations = {
        create: useMutation({
            mutationFn: (data: any) => partsAPI.create(data),
            onSuccess: () => { queryClient.invalidateQueries({ queryKey: queryKeys.facilities.detail(id!) }); toast.success(i18t('facilities.partAdded', { part: t.part })); setPartModal({ isOpen: false }); },
            onError: (error: any) => toast.error(error.response?.data?.error || i18t('facilities.partAddFailed', { part: t.part }))
        }),
        update: useMutation({
            mutationFn: ({ partId, data }: { partId: string; data: any }) => partsAPI.update(partId, data),
            onSuccess: () => { queryClient.invalidateQueries({ queryKey: queryKeys.facilities.detail(id!) }); toast.success(i18t('facilities.partUpdated', { part: t.part })); setPartModal({ isOpen: false }); },
            onError: (error: any) => toast.error(error.response?.data?.error || i18t('facilities.partUpdateFailed', { part: t.part }))
        }),
        delete: useMutation({
            mutationFn: (partId: string) => partsAPI.delete(partId),
            onSuccess: () => { queryClient.invalidateQueries({ queryKey: queryKeys.facilities.detail(id!) }); toast.success(i18t('facilities.partDeleted', { part: t.part })); setDeleteDialog(null); },
            onError: (error: any) => toast.error(error.response?.data?.error || i18t('facilities.partDeleteFailed', { part: t.part }))
        })
    };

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
            systemForm.reset({ name: system.name, description: system.description || '' });
            setSystemModal({ isOpen: true, editing: system });
        } else {
            systemForm.reset({ name: '', description: '' });
            setSystemModal({ isOpen: true });
        }
    };

    const openPartModal = (systemId: string, part?: any) => {
        if (part) {
            partForm.reset({
                ...part,
                runningHoursEnabled: part.runningHoursEnabled || false,
                currentRunningHours: part.currentRunningHours || 0,
                maintenanceIntervalHours: part.maintenanceIntervalHours || undefined,
                warningHoursBefore: part.warningHoursBefore || 50,
                substitutePartNumber: part.substitutePartNumber || '',
                substitutePartNote: part.substitutePartNote || ''
            });
            setPartModal({ isOpen: true, editing: part, systemId });
        } else {
            partForm.reset({ name: '', partNumber: '', description: '', criticality: 'MEDIUM', maintenanceIntervalDays: 90, warningDaysBefore: 7, runningHoursEnabled: false, currentRunningHours: 0, maintenanceIntervalHours: undefined, warningHoursBefore: 50, substitutePartNumber: '', substitutePartNote: '' });
            setPartModal({ isOpen: true, systemId });
        }
    };

    // Submit handlers
    const handleSystemSubmit = (data: any) => {
        const cleaned = { name: data.name, description: data.description?.trim() || undefined };
        if (systemModal.editing) {
            systemMutations.update.mutate({ systemId: systemModal.editing.id, data: cleaned });
        } else {
            systemMutations.create.mutate(cleaned);
        }
    };

    const handlePartSubmit = (data: any) => {
        const cleaned = {
            ...data,
            partNumber: data.partNumber?.trim() || undefined,
            description: data.description?.trim() || undefined,
            maintenanceIntervalDays: data.maintenanceIntervalDays ? Number(data.maintenanceIntervalDays) : undefined,
            warningDaysBefore: data.warningDaysBefore ? Number(data.warningDaysBefore) : undefined,
            maintenanceIntervalHours: data.maintenanceIntervalHours ? Number(data.maintenanceIntervalHours) : undefined,
            warningHoursBefore: data.warningHoursBefore ? Number(data.warningHoursBefore) : undefined,
            currentRunningHours: data.currentRunningHours ? Number(data.currentRunningHours) : undefined,
            substitutePartNumber: data.substitutePartNumber?.trim() || undefined,
            substitutePartNote: data.substitutePartNote?.trim() || undefined,
        };
        if (partModal.editing) {
            partMutations.update.mutate({ partId: partModal.editing.id, data: cleaned });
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
    const handleRunningHoursSubmit = async () => {
        if (!runningHoursModal.part || !rhReading) return;
        const reading = parseFloat(rhReading);
        if (isNaN(reading) || reading < 0) {
            toast.error(i18t('runningHours.invalidValue'));
            return;
        }
        if (reading < (runningHoursModal.part.currentRunningHours || 0)) {
            toast.error(i18t('runningHours.valueTooLow', { current: runningHoursModal.part.currentRunningHours }));
            return;
        }
        setRhLoading(true);
        try {
            await runningHoursAPI.update(runningHoursModal.part.id, reading, rhNotes || undefined);
            toast.success(i18t('runningHours.updated'));
            queryClient.invalidateQueries({ queryKey: queryKeys.facilities.detail(id!) });
            setRunningHoursModal({ isOpen: false });
            setRhReading('');
            setRhNotes('');
        } catch (err: any) {
            toast.error(err.response?.data?.error || i18t('runningHours.updateFailed'));
        } finally {
            setRhLoading(false);
        }
    };

    // BOM handlers
    const handleBomAdd = async () => {
        if (!bomModal.part || !bomNewItemId) return;
        const qty = parseInt(bomNewQty);
        if (isNaN(qty) || qty < 1) {
            toast.error(i18t('bom.qtyMin'));
            return;
        }
        setBomLoading(true);
        try {
            await bomAPI.create(bomModal.part.id, {
                inventoryItemId: bomNewItemId,
                quantity: qty,
                notes: bomNewNotes || undefined
            });
            toast.success(i18t('bom.added'));
            refetchBom();
            setBomNewItemId('');
            setBomNewQty('1');
            setBomNewNotes('');
        } catch (err: any) {
            toast.error(err.response?.data?.error || i18t('bom.addFailed'));
        } finally {
            setBomLoading(false);
        }
    };

    const handleBomDelete = async (bomId: string) => {
        if (!bomModal.part) return;
        try {
            await bomAPI.delete(bomModal.part.id, bomId);
            toast.success(i18t('bom.removed'));
            refetchBom();
        } catch (err: any) {
            toast.error(err.response?.data?.error || i18t('bom.removeFailed'));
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
            <div className="flex items-center gap-4">
                <button onClick={() => navigate('/facilities')} className="p-2 rounded-lg hover:bg-n-panel-alt transition-colors duration-200 ease-maritime">
                    <ArrowLeft size={20} />
                </button>
                <div className="flex items-center gap-3">
                    <div className="w-12 h-12 rounded-lg bg-n-panel-alt flex items-center justify-center">
                        <Building2 size={24} className="text-n-muted" />
                    </div>
                    <div>
                        <h1 className="page-title">{f.name}</h1>
                        <p className="page-subtitle">
                            {f.facilityType?.name || i18t('sectors.default')}
                            {f.identifier && ` • ${f.identifier}`}
                            {f.flag && ` • ${f.flag}`}
                        </p>
                    </div>
                    <QRCodeButton entityType="facility" entityId={f.id} entityName={f.name} />
                    {canManage && (
                        <button onClick={() => setQrSheetOpen(true)} className="btn-secondary btn-sm">
                            <Printer className="w-4 h-4 mr-1" />
                            {i18t('qrPrint.printLabels')}
                        </button>
                    )}
                </div>
            </div>

            {/* Systems - 2 level hierarchy: System -> Part */}
            <div className="card overflow-hidden">
                <div className="px-5 py-4 border-b border-n-border flex items-center justify-between">
                    <h2 className="font-semibold text-n-text flex items-center gap-2">
                        <Settings size={18} />
                        {t.systems} ({f.systems?.length || 0})
                        <HintButton hint={`Manage the technical ${t.systems.toLowerCase()} (Main Engine, Generator, etc.) and ${t.parts.toLowerCase()} of each ${t.system.toLowerCase()} belonging to this ${t.facility.toLowerCase()} from here. You can start automatic maintenance tracking by defining maintenance intervals and criticality levels for ${t.parts.toLowerCase()}.`} />
                    </h2>
                    {canManage && (
                        <button onClick={() => openSystemModal()} className="btn-primary btn-sm">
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
                            <p className="text-sm font-medium text-n-text">{i18t('facilities.noSystems', { system: t.system.toLowerCase() })}</p>
                        </div>
                    ) : (
                        f.systems.map((system: any) => (
                            <div key={system.id} className="px-5 py-4">
                                {/* System Row */}
                                <div className="flex items-center justify-between">
                                    <button
                                        onClick={() => toggleSystem(system.id)}
                                        className="flex items-center gap-2 text-left flex-1 group"
                                    >
                                        {expandedSystems.has(system.id) ? (
                                            <ChevronDown size={18} className="text-n-muted group-hover:text-n-text-sub transition-colors duration-200 ease-maritime" />
                                        ) : (
                                            <ChevronRight size={18} className="text-n-muted group-hover:text-n-text-sub transition-colors duration-200 ease-maritime" />
                                        )}
                                        <span className="font-medium text-n-text">{system.name}</span>
                                        <span className="text-xs text-n-muted bg-n-panel-alt px-2.5 py-1 rounded-lg font-bold">({system.parts?.length || 0} {t.part.toLowerCase()})</span>
                                    </button>
                                    {canManage && (
                                        <div className="flex gap-1">
                                            <button onClick={() => openPartModal(system.id)} className="p-1.5 rounded-lg text-n-muted hover:text-n-accent-light hover:bg-n-accent/10 transition-colors duration-200 ease-maritime" title={i18t('facilities.addPart', { part: t.part })}>
                                                <Plus size={16} />
                                            </button>
                                            <button onClick={() => openSystemModal(system)} className="p-1.5 rounded-lg text-n-muted hover:text-n-text-sub hover:bg-n-panel-alt transition-colors duration-200 ease-maritime" title={i18t('common.edit')}>
                                                <Edit size={16} />
                                            </button>
                                            <button onClick={() => setDeleteDialog({ isOpen: true, type: 'system', id: system.id })} className="p-1.5 rounded-lg text-n-muted hover:text-n-crit hover:bg-n-crit/10 transition-colors duration-200 ease-maritime" title={i18t('common.delete')}>
                                                <Trash2 size={16} />
                                            </button>
                                        </div>
                                    )}
                                </div>

                                {/* Parts (expanded) - directly under system */}
                                {expandedSystems.has(system.id) && system.parts && (
                                    <div className="mt-3 ml-7 space-y-1">
                                        {system.parts.length === 0 ? (
                                            <p className="text-sm text-n-muted py-2">{i18t('facilities.noParts', { part: t.part.toLowerCase() })}</p>
                                        ) : (
                                            system.parts.map((part: any) => (
                                                <div key={part.id} className="flex items-center justify-between py-2 px-3 bg-n-panel-alt rounded-lg">
                                                    <div className="flex items-center gap-2 flex-wrap">
                                                        <Wrench className="w-4 h-4 text-n-ok" />
                                                        <span className={`w-2 h-2 rounded-full ${
                                                            part.criticality === 'CRITICAL' ? 'bg-n-accent' :
                                                            part.criticality === 'HIGH' ? 'bg-n-crit' :
                                                            part.criticality === 'MEDIUM' ? 'bg-n-warn' :
                                                                'bg-n-ok'
                                                            }`} />
                                                        <span className="text-sm text-n-text">{part.name}</span>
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
                                                            <span className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-lg bg-n-accent/15 text-n-accent-light font-bold">
                                                                <Gauge className="w-3 h-3" />
                                                                {Math.round(part.currentRunningHours || 0)}h
                                                                {part.nextMaintenanceHours != null && (
                                                                    <span className={`ml-1 ${
                                                                        (part.nextMaintenanceHours - (part.currentRunningHours || 0)) <= 0 ? 'text-n-crit font-semibold' :
                                                                        (part.nextMaintenanceHours - (part.currentRunningHours || 0)) <= (part.warningHoursBefore || 50) ? 'text-n-warn' :
                                                                        ''
                                                                    }`}>
                                                                        / {Math.round(part.nextMaintenanceHours)}h
                                                                    </span>
                                                                )}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="flex gap-1 items-center">
                                                        {/* QR Code */}
                                                        <QRCodeButton entityType="part" entityId={part.id} entityName={part.name} variant="icon" />
                                                        {/* Manual Measurement Button */}
                                                        <button
                                                            onClick={() => setMeasurementModal({ isOpen: true, part })}
                                                            className="p-1.5 rounded-lg text-n-accent-light hover:text-n-accent-light hover:bg-n-accent/10 transition-colors duration-200 ease-maritime"
                                                            title={i18t('measurements.addButton')}
                                                        >
                                                            <Thermometer className="w-3.5 h-3.5" />
                                                        </button>
                                                        {/* BOM Button */}
                                                        {canManage && (
                                                            <button
                                                                onClick={() => { setBomModal({ isOpen: true, part }); setBomNewItemId(''); setBomNewQty('1'); setBomNewNotes(''); }}
                                                                className="p-1.5 rounded-lg text-n-ok hover:text-n-ok hover:bg-n-ok/10 transition-colors duration-200 ease-maritime"
                                                                title={i18t('bom.title')}
                                                            >
                                                                <Package className="w-3.5 h-3.5" />
                                                            </button>
                                                        )}
                                                        {/* Running Hours Update Button */}
                                                        {part.runningHoursEnabled && (
                                                            <button
                                                                onClick={() => { setRunningHoursModal({ isOpen: true, part }); setRhReading(''); setRhNotes(''); }}
                                                                className="p-1.5 rounded-lg text-n-accent-light hover:text-n-accent-light hover:bg-n-accent/10 transition-colors duration-200 ease-maritime"
                                                                title={i18t('runningHours.updateCounter')}
                                                            >
                                                                <Clock className="w-3.5 h-3.5" />
                                                            </button>
                                                        )}
                                                        {canManage && (
                                                            <>
                                                                <button onClick={() => openPartModal(system.id, part)} className="text-n-muted hover:text-n-text-sub transition-colors duration-200 ease-maritime">
                                                                    <Edit className="w-3 h-3" />
                                                                </button>
                                                                <button onClick={() => setDeleteDialog({ isOpen: true, type: 'part', id: part.id })} className="text-n-muted hover:text-n-crit transition-colors duration-200 ease-maritime">
                                                                    <Trash2 className="w-3 h-3" />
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
                        <label className="label">{i18t('facilities.systemNameLabel', { system: t.system })} *</label>
                        <input {...systemForm.register('name', { required: true })} className="input" placeholder={i18t('facilities.systemNamePlaceholder', { system: t.system })} />
                    </div>
                    <div>
                        <label className="label">{i18t('common.description')}</label>
                        <textarea {...systemForm.register('description')} className="input" rows={3} />
                    </div>
                    <div className="flex justify-end gap-3 pt-4">
                        <button type="button" onClick={() => setSystemModal({ isOpen: false })} className="btn-secondary">{i18t('common.cancel')}</button>
                        <button type="submit" className="btn-primary">{systemModal.editing ? i18t('common.update') : i18t('common.add')}</button>
                    </div>
                </form>
            </Modal>

            {/* Part Modal */}
            <Modal isOpen={partModal.isOpen} onClose={() => setPartModal({ isOpen: false })} title={`${partModal.editing ? i18t('common.edit') : i18t('common.new')} ${t.part}`}>
                <form onSubmit={partForm.handleSubmit(handlePartSubmit)} className="space-y-4">
                    <div>
                        <label className="label">{i18t('facilities.partNameLabel', { part: t.part })} *</label>
                        <input {...partForm.register('name', { required: true })} className="input" placeholder={i18t('facilities.partNamePlaceholder')} />
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="label">{i18t('facilities.partNumberLabel', { part: t.part })}</label>
                            <input {...partForm.register('partNumber')} className="input" />
                        </div>
                        <div>
                            <label className="label">{i18t('parts.criticality')}</label>
                            <select {...partForm.register('criticality')} className="input">
                                <option value="LOW">{i18t('workOrders.low')}</option>
                                <option value="MEDIUM">{i18t('workOrders.medium')}</option>
                                <option value="HIGH">{i18t('workOrders.high')}</option>
                                <option value="CRITICAL">{i18t('workOrders.critical')}</option>
                            </select>
                        </div>
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="label">{i18t('parts.maintIntervalDays')}</label>
                            <input type="number" {...partForm.register('maintenanceIntervalDays', { valueAsNumber: true })} className="input" />
                        </div>
                        <div>
                            <label className="label">{i18t('parts.warningDays')}</label>
                            <input type="number" {...partForm.register('warningDaysBefore', { valueAsNumber: true })} className="input" />
                        </div>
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
                                    <div>
                                        <label className="label text-xs">{i18t('runningHours.currentCounter')}</label>
                                        <input type="number" step="0.1" {...partForm.register('currentRunningHours', { valueAsNumber: true })} className="input" placeholder="0" />
                                    </div>
                                    <div>
                                        <label className="label text-xs">{i18t('runningHours.maintIntervalHours')}</label>
                                        <input type="number" step="0.1" {...partForm.register('maintenanceIntervalHours', { valueAsNumber: true })} className="input" placeholder="500" />
                                    </div>
                                </div>
                                <div>
                                    <label className="label text-xs">{i18t('runningHours.warningThreshold')}</label>
                                    <input type="number" step="0.1" {...partForm.register('warningHoursBefore', { valueAsNumber: true })} className="input w-1/2" placeholder="50" />
                                    <p className="text-xs text-n-muted mt-1">{i18t('runningHours.warningHint')}</p>
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Substitute Part Section */}
                    <div className="border-t border-n-border pt-4">
                        <p className="text-sm font-medium text-n-text mb-3">{i18t('parts.substituteInfo')}</p>
                        <div className="grid grid-cols-2 gap-4">
                            <div>
                                <label className="label text-xs">{i18t('parts.substituteNumber')}</label>
                                <input {...partForm.register('substitutePartNumber')} className="input" placeholder={i18t('parts.substituteNumberPlaceholder')} />
                            </div>
                            <div className="col-span-2">
                                <label className="label text-xs">{i18t('parts.substituteNote')}</label>
                                <textarea {...partForm.register('substitutePartNote')} className="input" rows={2} placeholder={i18t('parts.substituteNotePlaceholder')} />
                            </div>
                        </div>
                    </div>

                    <div>
                        <label className="label">{i18t('common.description')}</label>
                        <textarea {...partForm.register('description')} className="input" rows={2} />
                    </div>
                    <div className="flex justify-end gap-3 pt-4">
                        <button type="button" onClick={() => setPartModal({ isOpen: false })} className="btn-secondary">{i18t('common.cancel')}</button>
                        <button type="submit" className="btn-primary">{partModal.editing ? i18t('common.update') : i18t('common.add')}</button>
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
                        <label className="label">{i18t('runningHours.newValueLabel')} *</label>
                        <input
                            type="number"
                            step="0.1"
                            value={rhReading}
                            onChange={(e) => setRhReading(e.target.value)}
                            className="input"
                            placeholder={`>= ${Math.round(runningHoursModal.part?.currentRunningHours || 0)}`}
                            min={runningHoursModal.part?.currentRunningHours || 0}
                        />
                    </div>
                    <div>
                        <label className="label">{i18t('measurements.note')}</label>
                        <input
                            value={rhNotes}
                            onChange={(e) => setRhNotes(e.target.value)}
                            className="input"
                            placeholder={i18t('runningHours.notePlaceholder')}
                        />
                    </div>
                    <div className="flex justify-end gap-3 pt-2">
                        <button onClick={() => setRunningHoursModal({ isOpen: false })} className="btn-secondary">{i18t('common.cancel')}</button>
                        <button onClick={handleRunningHoursSubmit} disabled={rhLoading || !rhReading} className="btn-primary">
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
            <Modal isOpen={bomModal.isOpen} onClose={() => setBomModal({ isOpen: false })} title={i18t('bom.modalTitle', { part: bomModal.part?.name || '' })}>
                <div className="space-y-4">
                    {/* Current BOM Entries */}
                    <div>
                        <h4 className="text-sm font-medium text-n-text-sub mb-2">{i18t('bom.definedMaterials')}</h4>
                        {(!bomData?.data || bomData.data.length === 0) ? (
                            <div className="text-center py-6 bg-n-panel-alt rounded-lg">
                                <Package className="w-8 h-8 text-n-muted mx-auto mb-2" />
                                <p className="text-sm text-n-muted">{i18t('bom.empty')}</p>
                                <p className="text-xs text-n-muted mt-1">{i18t('bom.emptyHint')}</p>
                            </div>
                        ) : (
                            <div className="space-y-1.5 max-h-60 overflow-y-auto">
                                {bomData.data.map((bom: any) => (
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
                                                <span className={`text-xs ${(bom.inventoryItem?.currentStock || 0) < bom.quantity ? 'text-n-crit font-semibold' : 'text-n-muted'}`}>
                                                    ({i18t('bom.stockLabel', { count: bom.inventoryItem?.currentStock || 0 })})
                                                </span>
                                                {bom.notes && <span className="text-xs text-n-muted italic">— {bom.notes}</span>}
                                            </div>
                                        </div>
                                        <button
                                            onClick={() => handleBomDelete(bom.id)}
                                            className="p-1.5 text-n-muted hover:text-n-crit hover:bg-n-crit/10 rounded-lg transition-colors duration-200 ease-maritime flex-shrink-0"
                                            title={i18t('common.remove')}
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
                                <label className="label text-xs">{i18t('bom.inventoryItem')} *</label>
                                <select
                                    value={bomNewItemId}
                                    onChange={(e) => setBomNewItemId(e.target.value)}
                                    className="input"
                                >
                                    <option value="">{i18t('common.select2')}</option>
                                    {(inventoryData?.data || [])
                                        .filter((item: any) => !bomData?.data?.some((b: any) => b.inventoryItemId === item.id))
                                        .map((item: any) => (
                                            <option key={item.id} value={item.id}>
                                                {item.name}{item.partNumber ? ` (#${item.partNumber})` : ''} — Stock: {item.currentStock} {item.unit}
                                            </option>
                                        ))
                                    }
                                </select>
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="label text-xs">{i18t('purchaseOrders.item.quantity')} *</label>
                                    <input
                                        type="number"
                                        min="1"
                                        value={bomNewQty}
                                        onChange={(e) => setBomNewQty(e.target.value)}
                                        className="input"
                                    />
                                </div>
                                <div>
                                    <label className="label text-xs">{i18t('common.note')}</label>
                                    <input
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
        </div>
    );
}
