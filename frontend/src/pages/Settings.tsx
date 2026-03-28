import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { facilityTypesAPI, ranksAPI, maintenanceTypesAPI, authAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, isAdmin as checkIsAdmin } from '../store/authStore';
import {
    Plus,
    Edit,
    Trash2,
    Loader2,
    Building2,
    Shield,
    Wrench,
    Languages,
    Palette,
    Zap,
    Globe
} from 'lucide-react';
import HintButton from '../components/HintButton';
import toast from 'react-hot-toast';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import { useForm } from 'react-hook-form';
import { useTerminology } from '../hooks/useTerminology';
import BrandingSettings from '../components/BrandingSettings';
import ApiIntegrationsSettings from '../components/ApiIntegrationsSettings';
import LanguageSelector from '../components/LanguageSelector';

type ActiveTab = 'facilityTypes' | 'ranks' | 'maintenanceTypes' | 'terminology' | 'branding' | 'apiIntegrations' | 'language';

export default function SettingsPage() {
    const [activeTab, setActiveTab] = useState<ActiveTab>('facilityTypes');
    const { t: i18t } = useTranslation();
    const { user } = useAuthStore();
    const isAdminUser = user && checkIsAdmin(user);

    const tabs = [
        { id: 'facilityTypes' as ActiveTab, label: i18t('settings.facilityTypes'), icon: Building2 },
        { id: 'ranks' as ActiveTab, label: i18t('settings.ranks'), icon: Shield },
        { id: 'maintenanceTypes' as ActiveTab, label: i18t('settings.maintenanceTypes'), icon: Wrench },
        { id: 'terminology' as ActiveTab, label: i18t('settings.terminology'), icon: Languages },
        { id: 'language' as ActiveTab, label: i18t('settings.language'), icon: Globe },
        ...(isAdminUser ? [{ id: 'branding' as ActiveTab, label: i18t('settings.branding'), icon: Palette }] : []),
        ...(isAdminUser ? [{ id: 'apiIntegrations' as ActiveTab, label: i18t('settings.apiKeys'), icon: Zap }] : []),
    ];

    return (
        <div className="space-y-6">
            <div>
                <div className="flex items-center gap-2">
                    <h1 className="page-title">{i18t('settings.title')}</h1>
                    <HintButton hint={i18t('settings.configureHint')} />
                </div>
                <p className="page-subtitle">{i18t('settings.subtitle')}</p>
            </div>

            {/* Tabs */}
            <div className="flex gap-1 bg-n-panel-alt rounded-lg p-1 border border-n-border">
                {tabs.map(tab => (
                    <button
                        key={tab.id}
                        onClick={() => setActiveTab(tab.id)}
                        className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium transition-all duration-200 ease-maritime flex-1 justify-center ${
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
            {activeTab === 'facilityTypes' && <FacilityTypesTab />}
            {activeTab === 'ranks' && <RanksTab />}
            {activeTab === 'maintenanceTypes' && <MaintenanceTypesTab />}
            {activeTab === 'terminology' && <TerminologyTab />}
            {activeTab === 'language' && <LanguageTab />}
            {activeTab === 'branding' && isAdminUser && <BrandingSettings />}
            {activeTab === 'apiIntegrations' && isAdminUser && <ApiIntegrationsSettings />}
        </div>
    );
}

// ==========================================
// FACILITY TYPES TAB
// ==========================================
function FacilityTypesTab() {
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
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: queryKeys.facilities.types() }); toast.success('Added'); close(); },
        onError: (error: any) => toast.error(error.response?.data?.error || 'Could not add')
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: any }) => facilityTypesAPI.update(id, data),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: queryKeys.facilities.types() }); toast.success('Updated'); close(); },
        onError: (error: any) => toast.error(error.response?.data?.error || 'Could not update')
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => facilityTypesAPI.delete(id),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: queryKeys.facilities.types() }); toast.success('Deleted'); setDeleteId(null); },
        onError: (error: any) => toast.error(error.response?.data?.error || 'Could not delete')
    });

    const open = (item?: any) => {
        if (item) { setEditing(item); reset({ name: item.name, description: item.description || '' }); }
        else { setEditing(null); reset({ name: '', description: '' }); }
        setIsModalOpen(true);
    };
    const close = () => { setIsModalOpen(false); setEditing(null); reset(); };

    const onSubmit = (d: { name: string; description?: string }) => {
        const cleaned = { name: d.name, description: d.description?.trim() || undefined };
        if (editing) updateMutation.mutate({ id: editing.id, data: cleaned });
        else createMutation.mutate(cleaned);
    };

    const items = data?.data || [];

    return (
        <>
            <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                    <p className="text-sm text-n-muted">{items.length} {t.facility.toLowerCase()} type(s) defined</p>
                    <HintButton hint={`Define ${t.facility.toLowerCase()} categories such as Ship, Workshop, ${t.facility}. These types are offered as options when creating a new ${t.facility.toLowerCase()}.`} />
                </div>
                <button className="btn-primary btn-sm" onClick={() => open()}>
                    <Plus className="w-4 h-4 mr-1" /> New Type
                </button>
            </div>

            {isLoading ? (
                <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-n-accent" /></div>
            ) : (
                <div className="card overflow-hidden">
                    <table className="w-full">
                        <thead>
                            <tr className="bg-n-panel-alt border-b border-n-border">
                                <th className="text-left px-4 py-3 text-sm font-medium text-n-muted">Name</th>
                                <th className="text-left px-4 py-3 text-sm font-medium text-n-muted">Description</th>
                                <th className="text-right px-4 py-3 text-sm font-medium text-n-muted">Actions</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-n-border">
                            {items.map((item: any) => (
                                <tr key={item.id} className="hover:bg-n-panel-alt transition-colors duration-200 ease-maritime">
                                    <td className="px-4 py-3 font-medium text-n-text">{item.name}</td>
                                    <td className="px-4 py-3 text-sm text-n-muted">{item.description || '-'}</td>
                                    <td className="px-4 py-3">
                                        <div className="flex justify-end gap-2">
                                            <button onClick={() => open(item)} className="p-1.5 text-n-muted hover:text-n-text-sub transition-colors duration-200 ease-maritime"><Edit className="w-4 h-4" /></button>
                                            <button onClick={() => setDeleteId(item.id)} className="p-1.5 text-n-muted hover:text-n-crit transition-colors duration-200 ease-maritime"><Trash2 className="w-4 h-4" /></button>
                                        </div>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            <Modal isOpen={isModalOpen} onClose={close} title={editing ? 'Edit Type' : `New ${t.facility} Type`} size="sm">
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div>
                        <label className="label">Name *</label>
                        <input {...register('name', { required: true })} className="input" placeholder="Ship, Workshop, etc." />
                    </div>
                    <div>
                        <label className="label">Description</label>
                        <input {...register('description')} className="input" />
                    </div>
                    <div className="flex justify-end gap-3 pt-2">
                        <button type="button" onClick={close} className="btn-secondary">Cancel</button>
                        <button type="submit" className="btn-primary">{editing ? 'Update' : 'Add'}</button>
                    </div>
                </form>
            </Modal>

            <ConfirmDialog isOpen={!!deleteId} onClose={() => setDeleteId(null)} onConfirm={() => deleteId && deleteMutation.mutate(deleteId)} title={`Delete ${t.facility} Type`} message="Are you sure you want to delete this type?" confirmText="Delete" isDestructive />
        </>
    );
}

// ==========================================
// RANKS TAB
// ==========================================
function RanksTab() {
    const queryClient = useQueryClient();
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editing, setEditing] = useState<any>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const { register, handleSubmit, reset } = useForm<{ name: string; level: number; canApprove: boolean }>();

    const { data, isLoading } = useQuery({
        queryKey: queryKeys.ranks.all(),
        queryFn: () => ranksAPI.getAll()
    });

    const createMutation = useMutation({
        mutationFn: (d: { name: string; level: number; canApprove?: boolean }) => ranksAPI.create(d),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: queryKeys.ranks.all() }); toast.success('Added'); close(); },
        onError: (error: any) => toast.error(error.response?.data?.error || 'Could not add')
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: any }) => ranksAPI.update(id, data),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: queryKeys.ranks.all() }); toast.success('Updated'); close(); },
        onError: (error: any) => toast.error(error.response?.data?.error || 'Could not update')
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => ranksAPI.delete(id),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: queryKeys.ranks.all() }); toast.success('Deleted'); setDeleteId(null); },
        onError: (error: any) => toast.error(error.response?.data?.error || 'Could not delete')
    });

    const open = (item?: any) => {
        if (item) { setEditing(item); reset({ name: item.name, level: item.level, canApprove: item.canApprove }); }
        else { setEditing(null); reset({ name: '', level: 1, canApprove: false }); }
        setIsModalOpen(true);
    };
    const close = () => { setIsModalOpen(false); setEditing(null); reset(); };

    const onSubmit = (d: { name: string; level: number; canApprove: boolean }) => {
        const payload = { ...d, level: Number(d.level) };
        if (editing) updateMutation.mutate({ id: editing.id, data: payload });
        else createMutation.mutate(payload);
    };

    const items = (data?.data || []).sort((a: any, b: any) => a.level - b.level);

    return (
        <>
            <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                    <p className="text-sm text-n-muted">{items.length} rank(s) defined</p>
                    <HintButton hint="Define personnel ranks and authority levels. Ranks with 'Approval authority' enabled can approve maintenance records." />
                </div>
                <button className="btn-primary btn-sm" onClick={() => open()}>
                    <Plus className="w-4 h-4 mr-1" /> New Rank
                </button>
            </div>

            {isLoading ? (
                <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-n-accent" /></div>
            ) : (
                <div className="card overflow-hidden">
                    <table className="w-full">
                        <thead>
                            <tr className="bg-n-panel-alt border-b border-n-border">
                                <th className="text-left px-4 py-3 text-sm font-medium text-n-muted">Name</th>
                                <th className="text-center px-4 py-3 text-sm font-medium text-n-muted">Level</th>
                                <th className="text-center px-4 py-3 text-sm font-medium text-n-muted">Approval Authority</th>
                                <th className="text-right px-4 py-3 text-sm font-medium text-n-muted">Actions</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-n-border">
                            {items.map((item: any) => (
                                <tr key={item.id} className="hover:bg-n-panel-alt transition-colors duration-200 ease-maritime">
                                    <td className="px-4 py-3 font-medium text-n-text">{item.name}</td>
                                    <td className="px-4 py-3 text-center text-sm text-n-muted">{item.level}</td>
                                    <td className="px-4 py-3 text-center">
                                        <span className={`badge ${item.canApprove ? 'badge-success' : 'badge-danger'}`}>
                                            {item.canApprove ? 'Yes' : 'No'}
                                        </span>
                                    </td>
                                    <td className="px-4 py-3">
                                        <div className="flex justify-end gap-2">
                                            <button onClick={() => open(item)} className="p-1.5 text-n-muted hover:text-n-text-sub transition-colors duration-200 ease-maritime"><Edit className="w-4 h-4" /></button>
                                            <button onClick={() => setDeleteId(item.id)} className="p-1.5 text-n-muted hover:text-n-crit transition-colors duration-200 ease-maritime"><Trash2 className="w-4 h-4" /></button>
                                        </div>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            <Modal isOpen={isModalOpen} onClose={close} title={editing ? 'Edit Rank' : 'New Rank'} size="sm">
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div>
                        <label className="label">Name *</label>
                        <input {...register('name', { required: true })} className="input" placeholder="Chief Engineer" />
                    </div>
                    <div>
                        <label className="label">Level *</label>
                        <input type="number" {...register('level', { required: true, valueAsNumber: true })} className="input" min={1} max={100} />
                        <p className="text-xs text-n-muted mt-1">Low number = high authority</p>
                    </div>
                    <div className="flex items-center gap-2">
                        <input type="checkbox" {...register('canApprove')} id="canApprove" className="rounded" />
                        <label htmlFor="canApprove" className="text-sm text-n-text-sub">Can approve maintenance records</label>
                    </div>
                    <div className="flex justify-end gap-3 pt-2">
                        <button type="button" onClick={close} className="btn-secondary">Cancel</button>
                        <button type="submit" className="btn-primary">{editing ? 'Update' : 'Add'}</button>
                    </div>
                </form>
            </Modal>

            <ConfirmDialog isOpen={!!deleteId} onClose={() => setDeleteId(null)} onConfirm={() => deleteId && deleteMutation.mutate(deleteId)} title="Delete Rank" message="Are you sure you want to delete this rank?" confirmText="Delete" isDestructive />
        </>
    );
}

// ==========================================
// MAINTENANCE TYPES TAB
// ==========================================
function MaintenanceTypesTab() {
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
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: queryKeys.maintenance.types() }); toast.success('Added'); close(); },
        onError: (error: any) => toast.error(error.response?.data?.error || 'Could not add')
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: any }) => maintenanceTypesAPI.update(id, data),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: queryKeys.maintenance.types() }); toast.success('Updated'); close(); },
        onError: (error: any) => toast.error(error.response?.data?.error || 'Could not update')
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => maintenanceTypesAPI.delete(id),
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: queryKeys.maintenance.types() }); toast.success('Deleted'); setDeleteId(null); },
        onError: (error: any) => toast.error(error.response?.data?.error || 'Could not delete')
    });

    const open = (item?: any) => {
        if (item) { setEditing(item); reset({ name: item.name, description: item.description || '', color: item.color || '#3B82F6' }); }
        else { setEditing(null); reset({ name: '', description: '', color: '#3B82F6' }); }
        setIsModalOpen(true);
    };
    const close = () => { setIsModalOpen(false); setEditing(null); reset(); };

    const onSubmit = (d: { name: string; description?: string; color?: string }) => {
        const cleaned = { name: d.name, description: d.description?.trim() || undefined, color: d.color || undefined };
        if (editing) updateMutation.mutate({ id: editing.id, data: cleaned });
        else createMutation.mutate(cleaned);
    };

    const items = data?.data || [];

    return (
        <>
            <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                    <p className="text-sm text-n-muted">{items.length} maintenance type(s) defined</p>
                    <HintButton hint="Define maintenance categories such as Periodic Maintenance, Troubleshooting, Overhaul. These types can be selected when creating a maintenance record." />
                </div>
                <button className="btn-primary btn-sm" onClick={() => open()}>
                    <Plus className="w-4 h-4 mr-1" /> New Maintenance Type
                </button>
            </div>

            {isLoading ? (
                <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-n-accent" /></div>
            ) : (
                <div className="card overflow-hidden">
                    <table className="w-full">
                        <thead>
                            <tr className="bg-n-panel-alt border-b border-n-border">
                                <th className="text-left px-4 py-3 text-sm font-medium text-n-muted">Name</th>
                                <th className="text-left px-4 py-3 text-sm font-medium text-n-muted">Description</th>
                                <th className="text-center px-4 py-3 text-sm font-medium text-n-muted">Color</th>
                                <th className="text-right px-4 py-3 text-sm font-medium text-n-muted">Actions</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-n-border">
                            {items.map((item: any) => (
                                <tr key={item.id} className="hover:bg-n-panel-alt transition-colors duration-200 ease-maritime">
                                    <td className="px-4 py-3 font-medium text-n-text">{item.name}</td>
                                    <td className="px-4 py-3 text-sm text-n-muted">{item.description || '-'}</td>
                                    <td className="px-4 py-3 text-center">
                                        <span className="inline-block w-5 h-5 rounded-full border border-n-border" style={{ backgroundColor: item.color || '#3B82F6' }} />
                                    </td>
                                    <td className="px-4 py-3">
                                        <div className="flex justify-end gap-2">
                                            <button onClick={() => open(item)} className="p-1.5 text-n-muted hover:text-n-text-sub transition-colors duration-200 ease-maritime"><Edit className="w-4 h-4" /></button>
                                            <button onClick={() => setDeleteId(item.id)} className="p-1.5 text-n-muted hover:text-n-crit transition-colors duration-200 ease-maritime"><Trash2 className="w-4 h-4" /></button>
                                        </div>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            <Modal isOpen={isModalOpen} onClose={close} title={editing ? 'Edit Maintenance Type' : 'New Maintenance Type'} size="sm">
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div>
                        <label className="label">Name *</label>
                        <input {...register('name', { required: true })} className="input" placeholder="Periodic Maintenance" />
                    </div>
                    <div>
                        <label className="label">Description</label>
                        <input {...register('description')} className="input" />
                    </div>
                    <div>
                        <label className="label">Color</label>
                        <div className="flex items-center gap-2">
                            <input type="color" {...register('color')} className="w-10 h-10 rounded-lg cursor-pointer" />
                            <span className="text-sm text-n-muted">Used in maintenance calendar</span>
                        </div>
                    </div>
                    <div className="flex justify-end gap-3 pt-2">
                        <button type="button" onClick={close} className="btn-secondary">Cancel</button>
                        <button type="submit" className="btn-primary">{editing ? 'Update' : 'Add'}</button>
                    </div>
                </form>
            </Modal>

            <ConfirmDialog isOpen={!!deleteId} onClose={() => setDeleteId(null)} onConfirm={() => deleteId && deleteMutation.mutate(deleteId)} title="Delete Maintenance Type" message="Are you sure you want to delete this maintenance type?" confirmText="Delete" isDestructive />
        </>
    );
}

// ==========================================
// TERMINOLOGY TAB
// ==========================================
function TerminologyTab() {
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
            toast.success('Terminology updated');
        } catch {
            toast.error('Could not update terminology');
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
        { key: 'facility', label: 'Facility (singular)', placeholder: 'Ship, Factory, Facility...' },
        { key: 'facilities', label: 'Facilities (plural)', placeholder: 'Ships, Factories, Facilities...' },
        { key: 'system', label: 'System (singular)', placeholder: 'Department, Engine Room...' },
        { key: 'systems', label: 'Systems (plural)', placeholder: 'Departments, Engine Rooms...' },
        { key: 'part', label: 'Part (singular)', placeholder: 'Equipment, Device, Part...' },
        { key: 'parts', label: 'Parts (plural)', placeholder: 'Equipment, Devices, Parts...' },
    ] as const;

    return (
        <div className="space-y-4">
            <div className="flex items-center gap-2">
                <p className="text-sm text-n-muted">Customize core concepts to match your industry</p>
                <HintButton hint="Default terminology uses the 'Facility → System → Part' hierarchy. You can change this to match your industry. For example, use 'Ship → Engine Room → Equipment' for maritime or 'Factory → Production Line → Machine' for manufacturing." />
            </div>

            <div className="card p-6">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {fields.map(({ key, label, placeholder }) => (
                        <div key={key}>
                            <label className="label">{label}</label>
                            <input
                                value={form[key]}
                                onChange={e => setForm(prev => ({ ...prev, [key]: e.target.value }))}
                                className="input"
                                placeholder={placeholder}
                            />
                        </div>
                    ))}
                </div>

                <div className="flex items-center justify-between pt-6 mt-4 border-t border-n-border">
                    <button onClick={handleReset} className="btn-secondary text-sm">
                        Reset to Default
                    </button>
                    <button onClick={handleSave} disabled={saving} className="btn-primary">
                        {saving && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
                        Save
                    </button>
                </div>
            </div>

            {/* Preview */}
            <div className="card p-6">
                <h3 className="text-sm font-semibold text-n-text mb-3">Preview</h3>
                <div className="text-sm text-n-muted space-y-1">
                    <p>Navigation: <span className="font-medium text-n-text">{form.facilities}</span></p>
                    <p>Hierarchy: <span className="font-medium text-n-text">{form.facility} → {form.system} → {form.part}</span></p>
                    <p>Plural: <span className="font-medium text-n-text">{form.facilities}, {form.systems}, {form.parts}</span></p>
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
