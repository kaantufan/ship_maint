import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { personnelAPI, ranksAPI, facilitiesAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import {
    Users,
    Plus,
    Edit,
    Trash2,
    Loader2,
    KeyRound,
    Shield,
    Building2,
    Check,
} from 'lucide-react';
import toast from 'react-hot-toast';
import HintButton from '../components/HintButton';
import SearchInput from '../components/SearchInput';
import { useTerminology } from '../hooks/useTerminology';
import Modal from '../components/Modal';
import CredentialsModal from '../components/CredentialsModal';
import ConfirmDialog from '../components/ConfirmDialog';
import { useForm } from 'react-hook-form';
import { cn } from '../lib/utils';

interface PersonnelForm {
    name: string;
    email: string;
    rankId: string;
    facilityIds: string[];
}

export default function Personnel() {
    const t = useTerminology();
    const { t: i18t } = useTranslation();
    const queryClient = useQueryClient();
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editing, setEditing] = useState<any>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const [search, setSearch] = useState('');
    const [selectedFacilities, setSelectedFacilities] = useState<string[]>([]);
    const [createdCredentials, setCreatedCredentials] = useState<{
        name: string; username: string; password: string; email: string;
    } | null>(null);

    const { register, handleSubmit, reset, setValue, watch } = useForm<PersonnelForm>();
    const selectedRankId = watch('rankId');

    const { data: personnelData, isLoading } = useQuery({
        queryKey: queryKeys.personnel.all(),
        queryFn: () => personnelAPI.getAll()
    });

    const { data: ranksData } = useQuery({
        queryKey: queryKeys.ranks.all(),
        queryFn: () => ranksAPI.getAll()
    });

    const { data: facilitiesData } = useQuery({
        queryKey: queryKeys.facilities.all(),
        queryFn: () => facilitiesAPI.getAll()
    });

    const createMutation = useMutation({
        mutationFn: (d: any) => personnelAPI.create(d),
        onSuccess: (response: any) => {
            queryClient.invalidateQueries({ queryKey: queryKeys.personnel.all() });
            const data = response?.data;
            if (data?.password) {
                setCreatedCredentials({
                    name: data.name || '',
                    username: data.username || '',
                    password: data.password,
                    email: data.email || '',
                });
            } else {
                toast.success('Personnel added! A verification email has been sent.', { duration: 5000 });
            }
            closeModal();
        },
        onError: (err: any) => toast.error(err.response?.data?.error || 'Could not add')
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: any }) => personnelAPI.update(id, data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.personnel.all() });
            toast.success('Updated');
            closeModal();
        },
        onError: (error: any) => toast.error(error.response?.data?.error || 'Could not update')
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => personnelAPI.delete(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.personnel.all() });
            toast.success('Deleted');
            setDeleteId(null);
        },
        onError: (error: any) => toast.error(error.response?.data?.error || 'Could not delete')
    });

    const resetPasswordMutation = useMutation({
        mutationFn: (id: string) => personnelAPI.resetPassword(id),
        onSuccess: (response: any, personId: string) => {
            const newPassword = response?.data?.password;
            if (newPassword) {
                const person = personnel.find((p: any) => p.id === personId);
                setCreatedCredentials({
                    name: person?.name || '',
                    username: person?.username || person?.email || '',
                    password: newPassword,
                    email: person?.email || '',
                });
            } else {
                toast.success('Password has been reset and sent to the user\'s email.', { duration: 5000 });
            }
        },
        onError: (error: any) => toast.error(error.response?.data?.error || 'Could not reset password')
    });

    const openModal = (person?: any) => {
        if (person) {
            setEditing(person);
            reset({
                name: person.name,
                email: person.email,
                rankId: person.rankId || '',
            });
            const fIds = (person.facilityAssignments || []).map((fa: any) => fa.facilityId || fa.facility?.id).filter(Boolean);
            setSelectedFacilities(fIds);
        } else {
            setEditing(null);
            reset({ name: '', email: '', rankId: '' });
            setSelectedFacilities([]);
        }
        setIsModalOpen(true);
    };

    const closeModal = () => {
        setIsModalOpen(false);
        setEditing(null);
        setSelectedFacilities([]);
        reset();
    };

    const onSubmit = (d: PersonnelForm) => {
        const payload = {
            name: d.name,
            email: d.email,
            rankId: d.rankId || undefined,
            facilityIds: selectedFacilities,
        };
        if (editing) updateMutation.mutate({ id: editing.id, data: payload });
        else createMutation.mutate(payload);
    };

    const toggleFacility = (fId: string) => {
        setSelectedFacilities(prev =>
            prev.includes(fId) ? prev.filter(id => id !== fId) : [...prev, fId]
        );
    };

    const personnel = (personnelData?.data || []).filter((p: any) => {
        if (!search) return true;
        const q = search.toLowerCase();
        return p.name?.toLowerCase().includes(q) || p.email?.toLowerCase().includes(q);
    });

    const ranks = ((ranksData?.data || []) as any[]).sort((a: any, b: any) => a.level - b.level);
    const facilities = facilitiesData?.data || [];

    const getRankName = (person: any) => {
        if (person.rank?.name) return person.rank.name;
        if (person.rankId) {
            const r = ranks.find((r: any) => r.id === person.rankId);
            return r?.name || '-';
        }
        return '-';
    };

    return (
        <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                    <div className="flex items-center gap-2">
                        <h1 className="page-title">{i18t('personnel.title')}</h1>
                        <HintButton hint={`Manage system users here. You can set authorization levels by assigning ranks to each personnel, and limit access scope with ${t.facility.toLowerCase()} assignments. Only System Admins can access this page.`} />
                    </div>
                    <p className="page-subtitle">{i18t('personnel.subtitle')}</p>
                </div>
                <button className="btn-primary" onClick={() => openModal()}>
                    <Plus size={16} className="mr-2" /> {i18t('personnel.create')}
                </button>
            </div>

            {/* Search */}
            <SearchInput value={search} onChange={setSearch} placeholder={i18t('personnel.searchPlaceholder')} />

            {/* List */}
            {isLoading ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {[1, 2, 3].map(i => (
                        <div key={i} className="h-48 skeleton rounded-lg" />
                    ))}
                </div>
            ) : personnel.length === 0 ? (
                <div className="card flex flex-col items-center py-16">
                    <div className="p-4 rounded-lg bg-n-panel-alt mb-4">
                        <Users size={32} className="text-n-muted" />
                    </div>
                    <p className="text-base font-semibold text-n-text">{i18t('personnel.noPersonnel')}</p>
                    <p className="text-sm text-n-muted mt-1">{i18t('personnel.startAdding')}</p>
                </div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4">
                    {personnel.map((person: any) => (
                        <div key={person.id} className="card group hover:shadow-panel-hover transition-all duration-200 ease-maritime">
                            <div className="flex items-start justify-between">
                                <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 rounded-full bg-n-accent/10 flex items-center justify-center text-n-accent-light font-bold text-sm">
                                        {person.name?.charAt(0)?.toUpperCase() || '?'}
                                    </div>
                                    <div>
                                        <h3 className="font-medium text-n-text">{person.name}</h3>
                                        <p className="text-xs text-n-muted font-mono">{person.username || person.email}</p>
                                    </div>
                                </div>
                                <div className="flex items-center gap-1">
                                    {person.emailVerified === false && (
                                        <span className="px-1.5 py-0.5 text-[10px] font-medium bg-n-warn/15 text-n-warn rounded-md">
                                            Unverified
                                        </span>
                                    )}
                                    <button onClick={() => openModal(person)} className="p-1.5 text-n-muted hover:text-n-text-sub transition-colors duration-200 ease-maritime">
                                        <Edit className="w-4 h-4" />
                                    </button>
                                    <button onClick={() => setDeleteId(person.id)} className="p-1.5 text-n-muted hover:text-n-crit transition-colors duration-200 ease-maritime">
                                        <Trash2 className="w-4 h-4" />
                                    </button>
                                </div>
                            </div>

                            <div className="mt-3 space-y-2">
                                <div className="flex items-center gap-2">
                                    <Shield className="w-3.5 h-3.5 text-n-muted" />
                                    <span className="text-sm text-n-text-sub">{getRankName(person)}</span>
                                    {(person.rank?.canApprove) && (
                                        <span className="badge badge-success text-xs">Approval Authorized</span>
                                    )}
                                </div>
                                <div className="flex items-center gap-2">
                                    <Building2 className="w-3.5 h-3.5 text-n-muted" />
                                    <div className="flex flex-wrap gap-1">
                                        {(person.facilityAssignments || []).length > 0 ?
                                            (person.facilityAssignments || []).slice(0, 3).map((fa: any) => (
                                                <span key={fa.facilityId || fa.facility?.id} className="badge badge-info text-xs">
                                                     {fa.facility?.name || t.facility}
                                                </span>
                                            ))
                                            : <span className="text-xs text-n-muted">Unassigned</span>
                                        }
                                        {(person.facilityAssignments || []).length > 3 && (
                                            <span className="text-xs text-n-muted">+{(person.facilityAssignments || []).length - 3}</span>
                                        )}
                                    </div>
                                </div>
                                <div className="flex items-center gap-2 text-xs text-n-muted">
                                    <span className={`badge ${person.role === 'SYSTEM_ADMIN' ? 'badge-danger' : 'badge-info'} text-xs`}>
                                        {person.role === 'SYSTEM_ADMIN' ? 'Admin' : 'Personnel'}
                                    </span>
                                </div>
                            </div>

                            <div className="mt-3 pt-3 border-t border-n-border">
                                <button
                                    onClick={() => resetPasswordMutation.mutate(person.id)}
                                    className="text-xs text-n-muted hover:text-n-accent-light flex items-center gap-1 transition-colors duration-200 ease-maritime"
                                    disabled={resetPasswordMutation.isPending}
                                >
                                    <KeyRound className="w-3 h-3" /> {i18t('personnel.resetPassword')}
                                </button>
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {/* Create/Edit Modal */}
            <Modal isOpen={isModalOpen} onClose={closeModal} title={editing ? i18t('personnel.editPersonnel') : i18t('personnel.newPersonnel')} size="md">
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div>
                        <label className="label">{i18t('personnel.fullName')} *</label>
                        <input {...register('name', { required: true })} className="input" placeholder="John Doe" />
                    </div>
                    <div>
                        <label className="label">{i18t('common.email')} *</label>
                        <input type="email" {...register('email', { required: true })} className="input" placeholder="user@example.com" />
                        {!editing && <p className="text-xs text-n-muted mt-1">A verification email will be sent. Login credentials will be generated after verification.</p>}
                    </div>
                    
                    {/* Rank Selection - Grid Cards */}
                    <div>
                        <label className="label">{i18t('personnel.rank')}</label>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-48 overflow-y-auto p-1">
                            {ranks.map((rank: any) => {
                                const isSelected = selectedRankId === rank.id;
                                return (
                                    <button
                                        key={rank.id}
                                        type="button"
                                        onClick={() => setValue('rankId', rank.id)}
                                        className={cn(
                                            'flex items-center gap-3 p-3 rounded-lg text-left transition-all',
                                            'border border-[rgb(var(--n-border))]/50',
                                            isSelected
                                                ? 'bg-[rgb(var(--n-accent))]/10 border-[rgb(var(--n-accent))]/50 ring-1 ring-[rgb(var(--n-accent))]/30'
                                                : 'bg-[rgb(var(--n-panel-alt))]/50 hover:bg-[rgb(var(--n-panel-alt))]'
                                        )}
                                    >
                                        <div className={cn(
                                            'p-2 rounded-lg flex-shrink-0',
                                            isSelected ? 'bg-[rgb(var(--n-accent))]/20' : 'bg-[rgb(var(--n-panel))]'
                                        )}>
                                            <Shield size={18} className={isSelected ? 'text-[rgb(var(--n-accent))]' : 'text-[rgb(var(--n-muted))]'} />
                                        </div>
                                        <div className="flex-1 min-w-0">
                                            <p className={cn(
                                                'font-medium text-sm truncate',
                                                isSelected ? 'text-[rgb(var(--n-accent))]' : 'text-[rgb(var(--n-text-0))]'
                                            )}>
                                                {rank.name}
                                            </p>
                                            <p className="text-xs text-[rgb(var(--n-muted))]">
                                                Level {rank.level}
                                                {rank.permissions?.length > 0 && ` · ${rank.permissions.length} permissions`}
                                            </p>
                                        </div>
                                        {isSelected && <Check size={16} className="text-[rgb(var(--n-accent))] flex-shrink-0" />}
                                    </button>
                                );
                            })}
                            {ranks.length === 0 && (
                                <p className="text-xs text-n-muted col-span-2 py-4 text-center">No ranks defined yet. Create ranks in Settings first.</p>
                            )}
                        </div>
                    </div>

                    <div>
                        <label className="label">{t.facility} Assignments</label>
                        <div className="grid grid-cols-2 gap-2 max-h-40 overflow-y-auto border border-n-border rounded-lg p-3">
                            {facilities.map((f: any) => (
                                <label key={f.id} className="flex items-center gap-2 text-sm cursor-pointer hover:bg-n-panel-alt p-1 rounded-md transition-colors duration-200 ease-maritime">
                                    <input
                                        type="checkbox"
                                        checked={selectedFacilities.includes(f.id)}
                                        onChange={() => toggleFacility(f.id)}
                                        className="rounded"
                                    />
                                    <span className="text-n-text-sub">{f.name}</span>
                                </label>
                            ))}
                            {facilities.length === 0 && <p className="text-xs text-n-muted col-span-2">No {t.facility.toLowerCase()} added yet</p>}
                        </div>
                    </div>
                    <div className="flex justify-end gap-3 pt-2">
                        <button type="button" onClick={closeModal} className="btn-secondary">{i18t('common.cancel')}</button>
                        <button type="submit" disabled={createMutation.isPending || updateMutation.isPending} className="btn-primary">
                            {(createMutation.isPending || updateMutation.isPending) ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
                            {editing ? i18t('common.update') : i18t('common.add')}
                        </button>
                    </div>
                </form>
            </Modal>

            <ConfirmDialog
                isOpen={!!deleteId}
                onClose={() => setDeleteId(null)}
                onConfirm={() => deleteId && deleteMutation.mutate(deleteId)}
                title={i18t('personnel.deletePersonnel')}
                message={i18t('personnel.deletePersonnelConfirm')}
                confirmText={i18t('common.delete')}
                isDestructive
            />

            <CredentialsModal
                isOpen={!!createdCredentials}
                onClose={() => setCreatedCredentials(null)}
                credentials={createdCredentials}
            />
        </div>
    );
}
