import { useState, useEffect, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { facilityTypesAPI, ranksAPI, maintenanceTypesAPI, authAPI, feedbackAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, isAdmin as checkIsAdmin } from '../store/authStore';
import {
    Plus,
    PencilSimple as Edit,
    Trash as Trash2,
    CircleNotch as Loader2,
    Buildings as Building2,
    Shield,
    Wrench,
    Translate as Languages,
    Palette,
    Lightning as Zap,
    Globe,
    ChatText as MessageSquare,
    Bug,
    Lightbulb,
    TrendUp as TrendingUp,
    Question as HelpCircle,
    Clock,
    Database
} from '@phosphor-icons/react';
import HintButton from '../components/HintButton';
import toast from 'react-hot-toast';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import { useForm } from 'react-hook-form';
import { useTerminology } from '../hooks/useTerminology';
import BrandingSettings from '../components/BrandingSettings';
import ApiIntegrationsSettings from '../components/ApiIntegrationsSettings';
import LanguageSelector from '../components/LanguageSelector';
import DemoDataSettings from '../components/DemoDataSettings';
import { formatDate, formatDateTime, lowerCase } from '../lib/format';

type ActiveTab = 'facilityTypes' | 'ranks' | 'maintenanceTypes' | 'terminology' | 'branding' | 'apiIntegrations' | 'language' | 'feedback' | 'demoData';

export default function SettingsPage() {
    const [searchParams, setSearchParams] = useSearchParams();
    const { t: i18t } = useTranslation();
    const { user } = useAuthStore();
    const isAdminUser = user && checkIsAdmin(user);
    const brandingEnabled = import.meta.env.VITE_ENABLE_BRANDING === 'true';

    const tabs = useMemo(() => [
        { id: 'facilityTypes' as ActiveTab, label: i18t('settings.facilityTypes.title', 'Facility Types'), icon: Building2 },
        { id: 'ranks' as ActiveTab, label: i18t('settings.ranks.title', 'Ranks'), icon: Shield },
        { id: 'maintenanceTypes' as ActiveTab, label: i18t('settings.maintenanceTypes.title', 'Maintenance Types'), icon: Wrench },
        { id: 'terminology' as ActiveTab, label: i18t('settings.terminology'), icon: Languages },
        { id: 'language' as ActiveTab, label: i18t('settings.language'), icon: Globe },
        ...(isAdminUser && brandingEnabled ? [{ id: 'branding' as ActiveTab, label: i18t('settings.branding'), icon: Palette }] : []),
        ...(isAdminUser ? [{ id: 'apiIntegrations' as ActiveTab, label: i18t('settings.apiKeys'), icon: Zap }] : []),
        ...(isAdminUser ? [{ id: 'feedback' as ActiveTab, label: i18t('settings.feedback'), icon: MessageSquare }] : []),
        ...(isAdminUser ? [{ id: 'demoData' as ActiveTab, label: i18t('settings.demoData'), icon: Database }] : []),
    ], [brandingEnabled, i18t, isAdminUser]);

    const requestedTab = searchParams.get('tab') as ActiveTab | null;
    const activeTab = requestedTab && tabs.some(tab => tab.id === requestedTab)
        ? requestedTab
        : 'facilityTypes';

    useEffect(() => {
        // Never leave an unavailable/unknown section in the address bar: it can
        // otherwise render an empty settings page after a copied deep link.
        if (requestedTab && activeTab !== requestedTab) {
            const nextParams = new URLSearchParams(searchParams);
            nextParams.delete('tab');
            setSearchParams(nextParams, { replace: true });
        }
    }, [activeTab, requestedTab, searchParams, setSearchParams]);

    const selectTab = (tab: ActiveTab) => {
        const nextParams = new URLSearchParams(searchParams);
        if (tab === 'facilityTypes') nextParams.delete('tab');
        else nextParams.set('tab', tab);
        setSearchParams(nextParams);
    };

    return (
        <div className="space-y-6">
            <div>
                <div className="flex items-center gap-2">
                    <h1 className="page-title">{i18t('settings.title')}</h1>
                    <HintButton hint={i18t('settings.configureHint')} />
                </div>
                <p className="page-subtitle">{i18t('settings.subtitle')}</p>
            </div>

            {/* Mobile section picker — native select keeps every destination
                discoverable without relying on a clipped horizontal scroller. */}
            <div className="md:hidden">
                <label htmlFor="settings-section" className="sr-only">
                    {i18t('settings.title')}
                </label>
                <select
                    id="settings-section"
                    className="select w-full"
                    value={activeTab}
                    onChange={(event) => selectTab(event.target.value as ActiveTab)}
                >
                    {tabs.map(tab => (
                        <option key={tab.id} value={tab.id}>{tab.label}</option>
                    ))}
                </select>
            </div>

            {/* Desktop tabs */}
            <div
                className="hidden md:flex gap-1 overflow-x-auto whitespace-nowrap bg-n-panel-alt rounded-[var(--n-radius-card)] p-1 border border-n-border"
                role="tablist"
                onKeyDown={(e) => {
                    const idx = tabs.findIndex(t => t.id === activeTab);
                    if (e.key === 'ArrowRight') { e.preventDefault(); selectTab(tabs[(idx + 1) % tabs.length].id); }
                    if (e.key === 'ArrowLeft') { e.preventDefault(); selectTab(tabs[(idx - 1 + tabs.length) % tabs.length].id); }
                }}
            >
                {tabs.map(tab => (
                    <button
                        key={tab.id}
                        id={`settings-tab-${tab.id}`}
                        onClick={() => selectTab(tab.id)}
                        role="tab"
                        aria-controls={`settings-panel-${tab.id}`}
                        aria-selected={activeTab === tab.id}
                        tabIndex={activeTab === tab.id ? 0 : -1}
                        className={`flex min-h-11 items-center gap-2 whitespace-nowrap px-4 py-2.5 rounded-[var(--n-radius-btn)] text-sm font-medium transition-colors duration-150 flex-1 justify-center ${
                            activeTab === tab.id
                                ? 'bg-n-panel text-n-text shadow-panel ring-1 ring-n-border'
                                : 'text-n-muted hover:text-n-text-sub'
                        }`}
                    >
                        <tab.icon size={16} />
                        {tab.label}
                    </button>
                ))}
            </div>

            {/* Tab Content */}
            <div
                id={`settings-panel-${activeTab}`}
                role="tabpanel"
                aria-labelledby={`settings-tab-${activeTab}`}
            >
                {activeTab === 'facilityTypes' && <FacilityTypesTab />}
                {activeTab === 'ranks' && <RanksTab />}
                {activeTab === 'maintenanceTypes' && <MaintenanceTypesTab />}
                {activeTab === 'terminology' && <TerminologyTab />}
                {activeTab === 'language' && <LanguageTab />}
                {activeTab === 'branding' && isAdminUser && brandingEnabled && <BrandingSettings />}
                {activeTab === 'apiIntegrations' && isAdminUser && <ApiIntegrationsSettings />}
                {activeTab === 'feedback' && isAdminUser && <FeedbackTab />}
                {activeTab === 'demoData' && isAdminUser && <DemoDataSettings />}
            </div>
        </div>
    );
}

// ==========================================
// FACILITY TYPES TAB
// ==========================================
function FacilityTypesTab() {
    const { t: i18t } = useTranslation();
    const t = useTerminology();
    const queryClient = useQueryClient();
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editing, setEditing] = useState<any>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const { register, handleSubmit, reset } = useForm<{ name: string; description?: string }>();

    const { data, isLoading } = useQuery({
        queryKey: queryKeys.facilities.types(),
        queryFn: () => facilityTypesAPI.getAll()
    });

    const createMutation = useMutation({
        mutationFn: (d: { name: string; description?: string }) => facilityTypesAPI.create(d),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: queryKeys.facilities.types() }); toast.success(i18t('common.added', 'Added')); close(); },
        onError: (error: any) => toast.error(error.response?.data?.error || i18t('common.couldNotAdd', 'Could not add'))
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: any }) => facilityTypesAPI.update(id, data),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: queryKeys.facilities.types() }); toast.success(i18t('common.updated', 'Updated')); close(); },
        onError: (error: any) => toast.error(error.response?.data?.error || i18t('common.couldNotUpdate', 'Could not update'))
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => facilityTypesAPI.delete(id),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: queryKeys.facilities.types() }); toast.success(i18t('common.deleted', 'Deleted')); setDeleteId(null); },
        onError: (error: any) => toast.error(error.response?.data?.error || i18t('common.couldNotDelete', 'Could not delete'))
    });

    const open = (item?: any) => {
        if (item) { setEditing(item); reset({ name: item.name, description: item.description || '' }); }
        else { setEditing(null); reset({ name: '', description: '' }); }
        setIsModalOpen(true);
    };
    const close = () => {
        setIsModalOpen(false);
        setEditing(null);
        // Defer reset to next microtask to avoid React state-batching race with Modal exit animation
        queueMicrotask(() => reset());
    };

    const onSubmit = (d: { name: string; description?: string }) => {
        const cleaned = { name: d.name, description: d.description?.trim() || undefined };
        if (editing) updateMutation.mutate({ id: editing.id, data: cleaned });
        else createMutation.mutate(cleaned);
    };

    const items = data?.data || [];

    return (
        <>
            <div className="mb-4 flex items-center justify-between">
                <div className="flex items-center gap-2">
                    <p className="text-sm text-n-muted">{i18t('settings.facilityTypes.count', '{{count}} {{facility}} type(s) defined', { count: items.length, facility: lowerCase(t.facility) })}</p>
                    <HintButton hint={i18t('settings.facilityTypes.hint', 'Define {{facility}} categories such as Ship, Workshop, {{facilityUpper}}. These types are offered as options when creating a new {{facility}}.', { facility: lowerCase(t.facility), facilityUpper: t.facility })} />
                </div>
                <button className="btn-primary btn-sm" onClick={() => open()}>
                    <Plus className="w-4 h-4 me-1" /> {i18t('settings.facilityTypes.new', 'New Type')}
                </button>
            </div>

            {isLoading ? (
                <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-n-accent" /></div>
            ) : (
                <div className="card overflow-hidden">
                    <table className="w-full">
                        <thead>
                            <tr className="bg-n-bg border-b border-n-border">
                                <th scope="col" className="text-start px-4 py-3 font-mono text-[10px] text-n-muted uppercase tracking-wider">{i18t('common.name')}</th>
                                <th scope="col" className="text-start px-4 py-3 font-mono text-[10px] text-n-muted uppercase tracking-wider">{i18t('common.description', 'Description')}</th>
                                <th scope="col" className="text-end px-4 py-3 font-mono text-[10px] text-n-muted uppercase tracking-wider">{i18t('common.actions')}</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-n-border">
                            {items.length === 0 && (
                                <tr><td colSpan={3} className="px-4 py-8 text-center text-sm text-n-muted">{i18t('settings.facilityTypes.empty')}</td></tr>
                            )}
                            {items.map((item: any) => (
                                <tr key={item.id} className="hover:bg-n-accent/[0.09] transition-colors duration-200 ease-maritime">
                                    <td className="px-4 py-3 font-medium text-n-text">{item.name}</td>
                                    <td className="px-4 py-3 text-sm text-n-muted">{item.description || '-'}</td>
                                    <td className="px-4 py-3">
                                        <div className="flex justify-end gap-2">
                                            <button type="button" onClick={() => open(item)} aria-label={`${i18t('common.edit')}: ${item.name}`} className="inline-flex min-h-11 min-w-11 items-center justify-center text-n-muted hover:text-n-text-sub transition-colors duration-200 ease-maritime"><Edit className="w-4 h-4" /></button>
                                            <button type="button" onClick={() => setDeleteId(item.id)} aria-label={`${i18t('common.delete')}: ${item.name}`} className="inline-flex min-h-11 min-w-11 items-center justify-center text-n-muted hover:text-n-crit transition-colors duration-200 ease-maritime"><Trash2 className="w-4 h-4" /></button>
                                        </div>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            <Modal isOpen={isModalOpen} onClose={close} title={editing ? i18t('settings.facilityTypes.editType', 'Edit Type') : i18t('settings.facilityTypes.newFacilityType', 'New {{facility}} Type', { facility: t.facility })} size="sm">
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div>
                        <label className="label">{i18t('common.name', 'Name')} *</label>
                        <input {...register('name', { required: true })} className="input" placeholder={i18t('settings.facilityTypes.namePlaceholder', 'Ship, Workshop, etc.')} />
                    </div>
                    <div>
                        <label className="label">{i18t('common.description', 'Description')}</label>
                        <input {...register('description')} className="input" />
                    </div>
                    <div className="flex justify-end gap-3 pt-2">
                        <button type="button" onClick={close} className="btn-secondary">{i18t('common.cancel', 'Cancel')}</button>
                        <button type="submit" className="btn-primary">{editing ? i18t('common.update', 'Update') : i18t('common.add', 'Add')}</button>
                    </div>
                </form>
            </Modal>

            <ConfirmDialog isOpen={!!deleteId} onClose={() => setDeleteId(null)} onConfirm={() => deleteId && deleteMutation.mutate(deleteId)} title={i18t('settings.facilityTypes.deleteTitle', 'Delete {{facility}} Type', { facility: t.facility })} message={i18t('settings.facilityTypes.deleteMessage', 'Are you sure you want to delete this type?')} confirmText={i18t('common.delete', 'Delete')} isDestructive />
        </>
    );
}

// ==========================================
// RANK PERMISSIONS DEFINITION
// ==========================================
// Only permissions something checks. Retired ids (WORK_ORDER_APPROVE, MAINTENANCE_APPROVE,
// INVENTORY_*, FACILITY_MANAGE, PERSONNEL_MANAGE, REPORT_*, SETTINGS_VIEW) are not offered,
// but a rank's stored values are kept and sent back unchanged on save.
// Existing ranks may still hold them: before enforcing a retired id anywhere, review existing ranks.
const RANK_PERMISSIONS = [
    { id: 'WORK_ORDER_CREATE', label: 'Create Work Orders', description: 'Can create new work orders' },
    { id: 'WORK_ORDER_MANAGE', label: 'Manage Work Orders', description: 'Can edit and delete work orders' },
    { id: 'MAINTENANCE_CREATE', label: 'Create Maintenance', description: 'Can create maintenance records', uiOnly: true },
    { id: 'MAINTENANCE_MANAGE', label: "Manage Others' Maintenance", description: 'Can add photos and documents to maintenance records done by others' },
    { id: 'DOCUMENT_MANAGE', label: 'Manage Manuals', description: 'Can upload, revise and edit manuals and retry document scans' },
    { id: 'CERTIFICATE_CREATE', label: 'Create Certificates', description: 'Can add certificates' },
    { id: 'CERTIFICATE_UPDATE', label: 'Edit Certificates', description: 'Can edit certificates' },
    { id: 'CERTIFICATE_DELETE', label: 'Delete Certificates', description: 'Can delete certificates' },
];

// ==========================================
// RANKS TAB
// ==========================================
function RanksTab() {
    const { t: i18t } = useTranslation();
    const queryClient = useQueryClient();
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editing, setEditing] = useState<any>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const [selectedPermissions, setSelectedPermissions] = useState<string[]>([]);
    
    const { register, handleSubmit, reset } = useForm<{ 
        name: string; 
        level: number; 
        permissions: string[];
    }>();

    const { data, isLoading } = useQuery({
        queryKey: queryKeys.ranks.all(),
        queryFn: () => ranksAPI.getAll()
    });

    const createMutation = useMutation({
        mutationFn: (d: { name: string; level: number; permissions?: string[] }) => ranksAPI.create(d),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: queryKeys.ranks.all() }); toast.success(i18t('common.added', 'Added')); close(); },
        onError: (error: any) => toast.error(error.response?.data?.error || i18t('common.couldNotAdd', 'Could not add'))
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: any }) => ranksAPI.update(id, data),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: queryKeys.ranks.all() }); toast.success(i18t('common.updated', 'Updated')); close(); },
        onError: (error: any) => toast.error(error.response?.data?.error || i18t('common.couldNotUpdate', 'Could not update'))
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => ranksAPI.delete(id),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: queryKeys.ranks.all() }); toast.success(i18t('common.deleted', 'Deleted')); setDeleteId(null); },
        onError: (error: any) => toast.error(error.response?.data?.error || i18t('common.couldNotDelete', 'Could not delete'))
    });

    const open = (item?: any) => {
        if (item) { 
            setEditing(item); 
            reset({ name: item.name, level: item.level, permissions: item.permissions || [] }); 
            setSelectedPermissions(item.permissions || []);
        }
        else { 
            setEditing(null); 
            reset({ name: '', level: 1, permissions: [] }); 
            setSelectedPermissions([]);
        }
        setIsModalOpen(true);
    };
    const close = () => {
        setIsModalOpen(false);
        setEditing(null);
        setSelectedPermissions([]);
        queueMicrotask(() => reset());
    };

    const onSubmit = (d: { name: string; level: number; permissions: string[] }) => {
        const payload = { 
            name: d.name, 
            level: Number(d.level),
            permissions: selectedPermissions,
        };
        if (editing) updateMutation.mutate({ id: editing.id, data: payload });
        else createMutation.mutate(payload);
    };

    const togglePermission = (permId: string) => {
        setSelectedPermissions(prev => 
            prev.includes(permId) 
                ? prev.filter(p => p !== permId)
                : [...prev, permId]
        );
    };

    const items = (data?.data || []).sort((a: any, b: any) => a.level - b.level);

    return (
        <>
            <div className="mb-4 flex items-center justify-between">
                <div className="flex items-center gap-2">
                    <p className="text-sm text-n-muted">{i18t('settings.ranks.count', '{{count}} rank(s) defined', { count: items.length })}</p>
                    <HintButton hint={i18t('settings.ranks.hint', 'Define personnel ranks and authority levels. Select permissions by ticking checkboxes for each rank. Each rank has only the permissions ticked for it; nothing is inherited from other ranks.')} />
                </div>
                <button className="btn-primary btn-sm" onClick={() => open()}>
                    <Plus className="w-4 h-4 me-1" /> {i18t('settings.ranks.new', 'New Rank')}
                </button>
            </div>

            {isLoading ? (
                <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-n-accent" /></div>
            ) : (
                <div className="card overflow-hidden">
                    <table className="w-full">
                        <thead>
                            <tr className="bg-n-bg border-b border-n-border">
                                <th scope="col" className="text-start px-4 py-3 font-mono text-[10px] text-n-muted uppercase tracking-wider">{i18t('common.name')}</th>
                                <th scope="col" className="text-center px-4 py-3 font-mono text-[10px] text-n-muted uppercase tracking-wider">{i18t('common.level')}</th>
                                <th scope="col" className="text-start px-4 py-3 font-mono text-[10px] text-n-muted uppercase tracking-wider">{i18t('common.permissions')}</th>
                                <th scope="col" className="text-end px-4 py-3 font-mono text-[10px] text-n-muted uppercase tracking-wider">{i18t('common.actions')}</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-n-border">
                            {items.map((item: { id: string; name: string; level: number; permissions?: string[] }) => {
                                const shownPermissions = (item.permissions || []).filter((perm: string) => RANK_PERMISSIONS.some(p => p.id === perm));
                                return (
                                <tr key={item.id} className="hover:bg-n-accent/[0.09] transition-colors duration-200 ease-maritime">
                                    <td className="px-4 py-3 font-medium text-n-text">{item.name}</td>
                                    <td className="px-4 py-3 text-center text-sm text-n-muted">{item.level}</td>
                                    <td className="px-4 py-3">
                                        <div className="flex flex-wrap gap-1">
                                            {shownPermissions.length > 0 ? (
                                                shownPermissions.slice(0, 4).map((perm: string) => {
                                                    const permDef = RANK_PERMISSIONS.find(p => p.id === perm);
                                                    return (
                                                        <span key={perm} className="badge badge-info text-[10px]">
                                                            {i18t(`settings.ranks.permissions.${perm}.label`, permDef?.label || perm)}
                                                        </span>
                                                    );
                                                })
                                            ) : (
                                                <span className="text-xs text-n-muted">{i18t('settings.ranks.noPermissions', 'No permissions')}</span>
                                            )}
                                            {shownPermissions.length > 4 && (
                                                <span className="text-xs text-n-muted">+{shownPermissions.length - 4} {i18t('common.more', 'more')}</span>
                                            )}
                                        </div>
                                    </td>
                                    <td className="px-4 py-3">
                                        <div className="flex justify-end gap-2">
                                            <button type="button" onClick={() => open(item)} aria-label={`${i18t('common.edit')}: ${item.name}`} className="inline-flex min-h-11 min-w-11 items-center justify-center text-n-muted hover:text-n-text-sub transition-colors duration-200 ease-maritime"><Edit className="w-4 h-4" /></button>
                                            <button type="button" onClick={() => setDeleteId(item.id)} aria-label={`${i18t('common.delete')}: ${item.name}`} className="inline-flex min-h-11 min-w-11 items-center justify-center text-n-muted hover:text-n-crit transition-colors duration-200 ease-maritime"><Trash2 className="w-4 h-4" /></button>
                                        </div>
                                    </td>
                                </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}

            <Modal isOpen={isModalOpen} onClose={close} title={editing ? i18t('settings.ranks.editRank', 'Edit Rank') : i18t('settings.ranks.newRank', 'New Rank')} size="lg">
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="label">{i18t('common.name', 'Name')} *</label>
                            <input {...register('name', { required: true })} className="input" placeholder={i18t('settings.ranks.namePlaceholder', 'Chief Engineer')} />
                        </div>
                        <div>
                            <label className="label">{i18t('settings.ranks.level', 'Level')} *</label>
                            <input type="number" {...register('level', { required: true, valueAsNumber: true })} className="input" min={1} max={100} />
                            <p className="text-xs text-n-muted mt-1">{i18t('settings.ranks.levelHint', 'Low number = high authority')}</p>
                        </div>
                    </div>
                    
                    {/* Permissions Grid */}
                    <div>
                        <label className="label">{i18t('settings.ranks.permissionsLabel', 'Permissions')}</label>
                        <p className="text-xs text-n-muted mb-3">{i18t('settings.ranks.permissionsHint', 'Tick checkboxes to grant permissions to this rank')}</p>
                        {!editing && <p className="text-xs text-n-warn mb-3">{i18t('settings.ranks.newRankHint', 'A new duty starts with nothing ticked: people with it can do nothing that needs a permission until you tick it.')}</p>}
                        <div className="grid grid-cols-2 md:grid-cols-3 gap-3 max-h-72 overflow-y-auto p-3 bg-n-panel-alt/50 rounded-card border border-n-border/50">
                            {RANK_PERMISSIONS.map((perm) => {
                                const isSelected = selectedPermissions.includes(perm.id);
                                return (
                                    <label 
                                        key={perm.id} 
                                        className={`flex items-start gap-2 p-3 rounded-lg cursor-pointer transition-all ${
                                            isSelected 
                                                ? 'bg-n-accent/10 border border-n-accent/30' 
                                                : 'bg-n-panel border border-transparent hover:border-n-border/50'
                                        }`}
                                    >
                                        <div className="flex items-center h-5">
                                            <input
                                                type="checkbox"
                                                checked={isSelected}
                                                onChange={() => togglePermission(perm.id)}
                                                className="w-4 h-4 rounded border-n-border text-n-accent focus:ring-n-accent/25"
                                            />
                                        </div>
                                        <div className="flex-1">
                                            <p className={`text-sm font-medium ${isSelected ? 'text-n-accent' : 'text-n-text'}`}>
                                                {i18t(`settings.ranks.permissions.${perm.id}.label`, perm.label)}
                                            </p>
                                            <p className="text-[10px] text-n-muted leading-tight mt-0.5">
                                                {i18t(`settings.ranks.permissions.${perm.id}.description`, perm.description)}
                                            </p>
                                            {perm.uiOnly && (
                                                <p className="text-[10px] text-n-warn leading-tight mt-0.5">
                                                    {i18t('settings.ranks.uiOnlyNote', 'Only hides buttons in the web app; the server does not check this yet.')}
                                                </p>
                                            )}
                                        </div>
                                    </label>
                                );
                            })}
                        </div>
                    </div>

                    <div className="flex justify-end gap-3 pt-2">
                        <button type="button" onClick={close} className="btn-secondary">{i18t('common.cancel', 'Cancel')}</button>
                        <button type="submit" className="btn-primary">{editing ? i18t('common.update', 'Update') : i18t('common.add', 'Add')}</button>
                    </div>
                </form>
            </Modal>

            <ConfirmDialog isOpen={!!deleteId} onClose={() => setDeleteId(null)} onConfirm={() => deleteId && deleteMutation.mutate(deleteId)} title={i18t('settings.ranks.deleteTitle', 'Delete Rank')} message={i18t('settings.ranks.deleteMessage', 'Are you sure you want to delete this rank?')} confirmText={i18t('common.delete', 'Delete')} isDestructive />
        </>
    );
}

// ==========================================
// MAINTENANCE TYPES TAB
// ==========================================
function MaintenanceTypesTab() {
    const { t: i18t } = useTranslation();
    const queryClient = useQueryClient();
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editing, setEditing] = useState<any>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const { register, handleSubmit, reset } = useForm<{ name: string; description?: string; color?: string }>();

    const { data, isLoading } = useQuery({
        queryKey: queryKeys.maintenance.types(),
        queryFn: () => maintenanceTypesAPI.getAll()
    });

    const createMutation = useMutation({
        mutationFn: (d: { name: string; description?: string; color?: string }) => maintenanceTypesAPI.create(d),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: queryKeys.maintenance.types() }); toast.success(i18t('common.added', 'Added')); close(); },
        onError: (error: any) => toast.error(error.response?.data?.error || i18t('common.couldNotAdd', 'Could not add'))
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: any }) => maintenanceTypesAPI.update(id, data),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: queryKeys.maintenance.types() }); toast.success(i18t('common.updated', 'Updated')); close(); },
        onError: (error: any) => toast.error(error.response?.data?.error || i18t('common.couldNotUpdate', 'Could not update'))
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => maintenanceTypesAPI.delete(id),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: queryKeys.maintenance.types() }); toast.success(i18t('common.deleted', 'Deleted')); setDeleteId(null); },
        onError: (error: any) => toast.error(error.response?.data?.error || i18t('common.couldNotDelete', 'Could not delete'))
    });

    const open = (item?: any) => {
        if (item) { setEditing(item); reset({ name: item.name, description: item.description || '', color: item.color || '#3B82F6' }); }
        else { setEditing(null); reset({ name: '', description: '', color: '#3B82F6' }); }
        setIsModalOpen(true);
    };
    const close = () => {
        setIsModalOpen(false);
        setEditing(null);
        // Defer reset to next microtask to avoid React state-batching race with Modal exit animation
        queueMicrotask(() => reset());
    };

    const onSubmit = (d: { name: string; description?: string; color?: string }) => {
        const cleaned = { name: d.name, description: d.description?.trim() || undefined, color: d.color || undefined };
        if (editing) updateMutation.mutate({ id: editing.id, data: cleaned });
        else createMutation.mutate(cleaned);
    };

    const items = data?.data || [];

    return (
        <>
            <div className="mb-4 flex items-center justify-between">
                <div className="flex items-center gap-2">
                    <p className="text-sm text-n-muted">{i18t('settings.maintenanceTypes.count', '{{count}} maintenance type(s) defined', { count: items.length })}</p>
                    <HintButton hint={i18t('settings.maintenanceTypes.hint', 'Define maintenance categories such as Periodic Maintenance, Troubleshooting, Overhaul. These types can be selected when creating a maintenance record.')} />
                </div>
                <button className="btn-primary btn-sm" onClick={() => open()}>
                    <Plus className="w-4 h-4 me-1" /> {i18t('settings.maintenanceTypes.new', 'New Maintenance Type')}
                </button>
            </div>

            {isLoading ? (
                <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-n-accent" /></div>
            ) : (
                <div className="card overflow-hidden">
                    <table className="w-full">
                        <thead>
                            <tr className="bg-n-bg border-b border-n-border">
                                <th scope="col" className="text-start px-4 py-3 font-mono text-[10px] text-n-muted uppercase tracking-wider">{i18t('common.name')}</th>
                                <th scope="col" className="text-start px-4 py-3 font-mono text-[10px] text-n-muted uppercase tracking-wider">{i18t('common.description', 'Description')}</th>
                                <th scope="col" className="text-center px-4 py-3 font-mono text-[10px] text-n-muted uppercase tracking-wider">{i18t('common.color')}</th>
                                <th scope="col" className="text-end px-4 py-3 font-mono text-[10px] text-n-muted uppercase tracking-wider">{i18t('common.actions')}</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-n-border">
                            {items.map((item: any) => (
                                <tr key={item.id} className="hover:bg-n-accent/[0.09] transition-colors duration-200 ease-maritime">
                                    <td className="px-4 py-3 font-medium text-n-text">{item.name}</td>
                                    <td className="px-4 py-3 text-sm text-n-muted">{item.description || '-'}</td>
                                    <td className="px-4 py-3 text-center">
                                        <span className="inline-block w-5 h-5 rounded-full border border-n-border" style={{ backgroundColor: item.color || '#3B82F6' }} />
                                    </td>
                                    <td className="px-4 py-3">
                                        <div className="flex justify-end gap-2">
                                            <button type="button" onClick={() => open(item)} aria-label={`${i18t('common.edit')}: ${item.name}`} className="inline-flex min-h-11 min-w-11 items-center justify-center text-n-muted hover:text-n-text-sub transition-colors duration-200 ease-maritime"><Edit className="w-4 h-4" /></button>
                                            <button type="button" onClick={() => setDeleteId(item.id)} aria-label={`${i18t('common.delete')}: ${item.name}`} className="inline-flex min-h-11 min-w-11 items-center justify-center text-n-muted hover:text-n-crit transition-colors duration-200 ease-maritime"><Trash2 className="w-4 h-4" /></button>
                                        </div>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            <Modal isOpen={isModalOpen} onClose={close} title={editing ? i18t('settings.maintenanceTypes.editType', 'Edit Maintenance Type') : i18t('settings.maintenanceTypes.newType', 'New Maintenance Type')} size="sm">
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div>
                        <label className="label">{i18t('common.name', 'Name')} *</label>
                        <input {...register('name', { required: true })} className="input" placeholder={i18t('settings.maintenanceTypes.namePlaceholder', 'Periodic Maintenance')} />
                    </div>
                    <div>
                        <label className="label">{i18t('common.description', 'Description')}</label>
                        <input {...register('description')} className="input" />
                    </div>
                    <div>
                        <label className="label">{i18t('settings.maintenanceTypes.color', 'Color')}</label>
                        <div className="flex items-center gap-2">
                            <input type="color" {...register('color')} className="w-10 h-10 rounded-lg cursor-pointer" />
                            <span className="text-sm text-n-muted">{i18t('settings.maintenanceTypes.colorHint', 'Used in maintenance calendar')}</span>
                        </div>
                    </div>
                    <div className="flex justify-end gap-3 pt-2">
                        <button type="button" onClick={close} className="btn-secondary">{i18t('common.cancel', 'Cancel')}</button>
                        <button type="submit" className="btn-primary">{editing ? i18t('common.update', 'Update') : i18t('common.add', 'Add')}</button>
                    </div>
                </form>
            </Modal>

            <ConfirmDialog isOpen={!!deleteId} onClose={() => setDeleteId(null)} onConfirm={() => deleteId && deleteMutation.mutate(deleteId)} title={i18t('settings.maintenanceTypes.deleteTitle', 'Delete Maintenance Type')} message={i18t('settings.maintenanceTypes.deleteMessage', 'Are you sure you want to delete this maintenance type?')} confirmText={i18t('common.delete', 'Delete')} isDestructive />
        </>
    );
}

// ==========================================
// TERMINOLOGY TAB
// ==========================================
function TerminologyTab() {
    const { t: i18t } = useTranslation();
    const t = useTerminology();
    const { updateUser } = useAuthStore();
    const [form, setForm] = useState({
        facility: t.facility,
        facilities: t.facilities,
        system: t.system,
        systems: t.systems,
        part: t.part,
        parts: t.parts,
    });
    const [saving, setSaving] = useState(false);

    const handleSave = async () => {
        setSaving(true);
        try {
            await authAPI.updateTerminology(form);
            updateUser({ terminology: form });
            toast.success(i18t('settings.terminologyUpdated'));
        } catch {
            toast.error(i18t('common.couldNotUpdate'));
        } finally {
            setSaving(false);
        }
    };

    const handleReset = () => {
        setForm({
            facility: 'Facility',
            facilities: 'Facilities',
            system: 'System',
            systems: 'Systems',
            part: 'Part',
            parts: 'Parts',
        });
    };

    const fields = [
        { key: 'facility', labelKey: 'settings.facilitySingular', placeholder: 'Ship, Factory, Facility...' },
        { key: 'facilities', labelKey: 'settings.facilityPlural', placeholder: 'Ships, Factories, Facilities...' },
        { key: 'system', labelKey: 'settings.systemSingular', placeholder: 'Department, Engine Room...' },
        { key: 'systems', labelKey: 'settings.systemPlural', placeholder: 'Departments, Engine Rooms...' },
        { key: 'part', labelKey: 'settings.partSingular', placeholder: 'Equipment, Device, Part...' },
        { key: 'parts', labelKey: 'settings.partPlural', placeholder: 'Equipment, Devices, Parts...' },
    ] as const;

    return (
        <div className="space-y-4">
            <div className="flex items-center gap-2">
                <p className="text-sm text-n-muted">{i18t("settings.terminologySubtitle")}</p>
                <HintButton hint={i18t('settings.terminologyTab.hint')} />
            </div>

            <div className="card p-6">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {fields.map(({ key, labelKey, placeholder }) => (
                        <div key={key}>
                            <label className="label">{i18t(labelKey)}</label>
                            <input
                                value={form[key]}
                                onChange={e => setForm(prev => ({ ...prev, [key]: e.target.value }))}
                                className="input"
                                placeholder={i18t(`settings.terminologyTab.fields.${key}.placeholder`, placeholder)}
                            />
                        </div>
                    ))}
                </div>

                <div className="flex items-center justify-between pt-6 mt-4 border-t border-n-border">
                    <button onClick={handleReset} className="btn-secondary text-sm">
                        {i18t("settings.terminologyTab.resetToDefault", "Reset to Default")}
                    </button>
                    <button onClick={handleSave} disabled={saving} className="btn-primary">
                        {saving && <Loader2 className="w-4 h-4 animate-spin me-2" />}
                        {i18t("common.save", "Save")}
                    </button>
                </div>
            </div>

            {/* Preview */}
            <div className="card p-6">
                <h3 className="text-sm font-semibold text-n-text mb-3">{i18t("settings.terminologyTab.preview", "Preview")}</h3>
                <div className="text-sm text-n-muted space-y-1">
                    <p>{i18t('settings.navigation')}: <span className="font-medium text-n-text">{form.facilities}</span></p>
                    <p>{i18t('settings.hierarchy')}: <span className="font-medium text-n-text">{form.facility} → {form.system} → {form.part}</span></p>
                    <p>{i18t('settings.plural')}: <span className="font-medium text-n-text">{form.facilities}, {form.systems}, {form.parts}</span></p>
                </div>
            </div>
        </div>
    );
}

// ==========================================
// LANGUAGE TAB
// ==========================================
function LanguageTab() {
    const { t } = useTranslation();
    return (
        <div className="space-y-4">
            <p className="text-sm text-n-muted">{t('settings.language')}</p>
            <div className="card p-6">
                <label className="label mb-3">{t('settings.language')}</label>
                <LanguageSelector />
            </div>
        </div>
    );
}

// ==========================================
// FEEDBACK TAB (Admin only)
// ==========================================

const typeIcons: Record<string, any> = {
    BUG: Bug,
    FEATURE_REQUEST: Lightbulb,
    IMPROVEMENT: TrendingUp,
    OTHER: HelpCircle,
};

const typeLabels: Record<string, string> = {
    BUG: 'Bug',
    FEATURE_REQUEST: 'Feature',
    IMPROVEMENT: 'Improvement',
    OTHER: 'Other',
};

const typeColors: Record<string, string> = {
    BUG: 'var(--n-crit)',
    FEATURE_REQUEST: 'var(--n-warn)',
    IMPROVEMENT: 'var(--n-ok)',
    OTHER: 'var(--n-muted)',
};

const statusLabels: Record<string, string> = {
    NEW: 'New',
    REVIEWED: 'Reviewed',
    IN_PROGRESS: 'In Progress',
    RESOLVED: 'Resolved',
    DISMISSED: 'Dismissed',
};

const statusColors: Record<string, string> = {
    NEW: 'var(--n-accent)',
    REVIEWED: 'var(--n-warn)',
    IN_PROGRESS: 'var(--n-info)',
    RESOLVED: 'var(--n-ok)',
    DISMISSED: 'var(--n-muted)',
};

function FeedbackTab() {
    const { t: i18t } = useTranslation();
    const queryClient = useQueryClient();
    const [filterStatus, setFilterStatus] = useState<string>('');
    const [filterType, setFilterType] = useState<string>('');
    const [selectedFeedback, setSelectedFeedback] = useState<any>(null);
    const [adminNote, setAdminNote] = useState('');
    const [confirmDeleteFeedback, setConfirmDeleteFeedback] = useState(false);

    const { data: feedbackData, isLoading } = useQuery({
        queryKey: ['feedback', filterStatus, filterType],
        queryFn: () => feedbackAPI.list({
            ...(filterStatus ? { status: filterStatus } : {}),
            ...(filterType ? { type: filterType } : {}),
            limit: 50,
        }),
    });

    const { data: statsData } = useQuery({
        queryKey: ['feedback-stats'],
        queryFn: () => feedbackAPI.stats(),
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, updates }: { id: string; updates: { status?: string; adminNote?: string } }) =>
            feedbackAPI.update(id, updates),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['feedback'] });
            queryClient.invalidateQueries({ queryKey: ['feedback-stats'] });
            toast.success(i18t('common.updated'));
            setSelectedFeedback(null);
        },
        onError: () => toast.error(i18t('common.couldNotUpdate')),
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => feedbackAPI.delete(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['feedback'] });
            queryClient.invalidateQueries({ queryKey: ['feedback-stats'] });
            toast.success(i18t('common.deleted'));
            setSelectedFeedback(null);
        },
        onError: () => toast.error(i18t('common.couldNotDelete')),
    });

    const stats = statsData?.data;
    const feedbackList = feedbackData?.data || [];

    return (
        <div className="space-y-5">
            {/* Stats cards */}
            {stats && (
                <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                    {['NEW', 'REVIEWED', 'IN_PROGRESS', 'RESOLVED', 'DISMISSED'].map(status => (
                        <button
                            key={status}
                            onClick={() => setFilterStatus(filterStatus === status ? '' : status)}
                            className={`card p-3 text-center transition-all duration-200 ${
                                filterStatus === status ? 'ring-2 ring-[rgb(var(--n-accent))]' : ''
                            }`}
                        >
                            <p className="text-2xl font-bold text-n-text">{stats.byStatus?.[status] || 0}</p>
                            <p className="text-xs text-n-muted mt-0.5">{i18t(`settings.feedbackStatus.${status}`, statusLabels[status])}</p>
                        </button>
                    ))}
                </div>
            )}

            {/* Filters */}
            <div className="flex gap-2 flex-wrap">
                <select
                    value={filterType}
                    onChange={(e) => setFilterType(e.target.value)}
                    className="input text-sm w-auto"
                >
                    <option value="">{i18t("settings.feedbackAllTypes")}</option>
                    <option value="BUG">{i18t('feedback.type.BUG')}</option>
                    <option value="FEATURE_REQUEST">{i18t('feedback.type.FEATURE_REQUEST')}</option>
                    <option value="IMPROVEMENT">{i18t('feedback.type.IMPROVEMENT')}</option>
                    <option value="OTHER">{i18t('feedback.type.OTHER')}</option>
                </select>
                {(filterStatus || filterType) && (
                    <button
                        onClick={() => { setFilterStatus(''); setFilterType(''); }}
                        className="text-xs text-n-accent hover:text-n-accent-light font-medium px-3 py-2"
                    >
                        {i18t('common.clearFilters')}
                    </button>
                )}
            </div>

            {/* Feedback list */}
            {isLoading ? (
                <div className="flex justify-center py-12">
                    <Loader2 className="w-6 h-6 animate-spin text-n-muted" />
                </div>
            ) : feedbackList.length === 0 ? (
                <div className="card p-12 text-center">
                    <MessageSquare size={40} className="mx-auto text-n-muted mb-3" />
                    <p className="text-n-muted text-sm">{i18t("settings.feedbackEmpty")}</p>
                </div>
            ) : (
                <div className="space-y-2">
                    {feedbackList.map((fb: any) => {
                        const TypeIcon = typeIcons[fb.type] || HelpCircle;
                        return (
                            <div
                                key={fb.id}
                                onClick={() => {
                                    setSelectedFeedback(fb);
                                    setAdminNote(fb.adminNote || '');
                                }}
                                className="card p-4 cursor-pointer hover:ring-1 hover:ring-[rgb(var(--n-accent)/0.3)] transition-all duration-200"
                            >
                                <div className="flex items-start gap-3">
                                    <div
                                        className="w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0 mt-0.5"
                                        style={{ background: `rgb(${typeColors[fb.type]} / 0.12)` }}
                                    >
                                        <TypeIcon size={18} style={{ color: `rgb(${typeColors[fb.type]})` }} />
                                    </div>
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center gap-2 flex-wrap">
                                            <h4 className="text-sm font-semibold text-n-text truncate">{fb.title}</h4>
                                            <span
                                                className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
                                                style={{
                                                    background: `rgb(${statusColors[fb.status]} / 0.12)`,
                                                    color: `rgb(${statusColors[fb.status]})`,
                                                }}
                                            >
                                                {i18t(`settings.feedbackStatus.${fb.status}`, statusLabels[fb.status])}
                                            </span>
                                        </div>
                                        <p className="text-xs text-n-muted mt-1 line-clamp-2">{fb.description}</p>
                                        <div className="flex items-center gap-3 mt-2 text-[11px] text-n-muted">
                                            <span>{fb.user?.name}</span>
                                            <span className="flex items-center gap-1">
                                                <Clock size={11} />
                                                {formatDate(fb.createdAt)}
                                            </span>
                                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium"
                                                style={{ background: `rgb(${typeColors[fb.type]} / 0.1)`, color: `rgb(${typeColors[fb.type]})` }}>
                                                {i18t(`feedback.type.${fb.type}`, typeLabels[fb.type])}
                                            </span>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {/* Detail modal */}
            {selectedFeedback && (
                <Modal isOpen={!!selectedFeedback} onClose={() => setSelectedFeedback(null)} title={i18t('settings.feedbackDetail')}>
                    <div className="space-y-4">
                        <div>
                            <p className="text-xs text-n-muted uppercase tracking-wide mb-1">{i18t('common.type')}</p>
                            <span className="text-sm font-medium text-n-text">{i18t(`feedback.type.${selectedFeedback.type}`, typeLabels[selectedFeedback.type])}</span>
                        </div>
                        <div>
                            <p className="text-xs text-n-muted uppercase tracking-wide mb-1">{i18t('feedback.titlePlaceholder')}</p>
                            <p className="text-sm font-semibold text-n-text">{selectedFeedback.title}</p>
                        </div>
                        <div>
                            <p className="text-xs text-n-muted uppercase tracking-wide mb-1">{i18t('common.description', 'Description')}</p>
                            <p className="text-sm text-n-text-sub whitespace-pre-wrap">{selectedFeedback.description || '-'}</p>
                        </div>
                        <div>
                            <p className="text-xs text-n-muted uppercase tracking-wide mb-1">{i18t('settings.feedbackFrom')}</p>
                            <p className="text-sm text-n-text">{selectedFeedback.user?.name || '-'} ({selectedFeedback.user?.email || '-'})</p>
                        </div>
                        <div>
                            <p className="text-xs text-n-muted uppercase tracking-wide mb-1">{i18t('common.date')}</p>
                            <p className="text-sm text-n-text">{formatDateTime(selectedFeedback.createdAt)}</p>
                        </div>

                        {/* Status update */}
                        <div>
                            <label className="label">{i18t('common.status')}</label>
                            <select
                                value={selectedFeedback.status}
                                onChange={(e) => {
                                    updateMutation.mutate({
                                        id: selectedFeedback.id,
                                        updates: { status: e.target.value },
                                    });
                                }}
                                className="input text-sm"
                            >
                                {Object.entries(statusLabels).map(([val, label]) => (
                                    <option key={val} value={val}>{i18t(`settings.feedbackStatus.${val}`, label)}</option>
                                ))}
                            </select>
                        </div>

                        {/* Admin note */}
                        <div>
                            <label className="label">{i18t('settings.feedbackAdminNote', 'Admin Note')}</label>
                            <textarea
                                value={adminNote}
                                onChange={(e) => setAdminNote(e.target.value)}
                                rows={3}
                                className="input text-sm resize-none"
                                placeholder={i18t('settings.feedbackNotePlaceholder', 'Add an internal note...')}
                            />
                            <button
                                onClick={() => updateMutation.mutate({
                                    id: selectedFeedback.id,
                                    updates: { adminNote },
                                })}
                                disabled={updateMutation.isPending}
                                className="btn-accent text-xs px-4 py-2 mt-2"
                            >
                                {updateMutation.isPending ? i18t('common.saving') : i18t('settings.feedbackSaveNote', 'Save Note')}
                            </button>
                        </div>

                        {/* Delete */}
                        <div className="pt-3 border-t border-n-border">
                            <button
                                type="button"
                                onClick={() => setConfirmDeleteFeedback(true)}
                                className="min-h-11 text-xs text-n-crit hover:text-n-crit/80 font-medium"
                            >
                                {i18t('settings.feedbackDelete', 'Delete Feedback')}
                            </button>
                        </div>
                    </div>
                </Modal>
            )}

            <ConfirmDialog
                isOpen={confirmDeleteFeedback && !!selectedFeedback}
                onClose={() => setConfirmDeleteFeedback(false)}
                onConfirm={() => {
                    setConfirmDeleteFeedback(false);
                    if (selectedFeedback) deleteMutation.mutate(selectedFeedback.id);
                }}
                title={i18t('settings.feedbackDelete', 'Delete Feedback')}
                message={i18t('settings.feedbackDeleteConfirm', 'Delete this feedback?')}
                confirmText={i18t('common.delete', 'Delete')}
                isDestructive
            />
        </div>
    );
}
