import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { personnelAPI, vesselsAPI, partsAPI } from '../services/api';
import { getRankDisplayName } from '../store/authStore';
import {
    Users,
    Plus,
    Edit,
    Loader2,
    Key,
    Copy,
    Check,
    UserX,
    UserCheck
} from 'lucide-react';
import toast from 'react-hot-toast';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import { useForm } from 'react-hook-form';

interface PersonnelForm {
    name: string;
    email: string;
    rank: string;
    vesselIds: string[];
    partIds: string[];
}

const RANK_OPTIONS = [
    { value: 'CHIEF_ENGINEER', label: 'Chief Engineer' },
    { value: 'SECOND_ENGINEER', label: '2nd Engineer' },
    { value: 'THIRD_ENGINEER', label: '3rd Engineer' },
    { value: 'ETO', label: 'Electro-Technical Officer' },
    { value: 'JUNIOR_ENGINEER', label: 'Junior Engineer' },
];

export default function Personnel() {
    const queryClient = useQueryClient();
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editingUser, setEditingUser] = useState<any>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const [resetPasswordId, setResetPasswordId] = useState<string | null>(null);
    const [credentialsModal, setCredentialsModal] = useState<{ email: string; password: string } | null>(null);
    const [copiedField, setCopiedField] = useState<string | null>(null);

    const { register, handleSubmit, reset, watch, formState: { errors } } = useForm<PersonnelForm>({
        defaultValues: { vesselIds: [], partIds: [] }
    });

    const selectedVesselIds = watch('vesselIds') || [];

    // Queries
    const { data: personnelData, isLoading, isError } = useQuery({
        queryKey: ['personnel'],
        queryFn: () => personnelAPI.getAll()
    });

    const { data: vesselsData } = useQuery({
        queryKey: ['vessels'],
        queryFn: () => vesselsAPI.getAll()
    });

    const { data: partsData } = useQuery({
        queryKey: ['parts-for-assignment', selectedVesselIds],
        queryFn: () => {
            if (selectedVesselIds.length === 1) {
                return partsAPI.getAll({ vesselId: selectedVesselIds[0] });
            }
            return partsAPI.getAll();
        }
    });

    // Mutations
    const createMutation = useMutation({
        mutationFn: (data: PersonnelForm) => personnelAPI.create(data),
        onSuccess: (result) => {
            queryClient.invalidateQueries({ queryKey: ['personnel'] });
            setIsModalOpen(false);
            reset();
            // Show generated credentials
            setCredentialsModal({
                email: result.data.email,
                password: result.data.generatedPassword
            });
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error || 'Failed to create personnel');
        }
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: any }) => personnelAPI.update(id, data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['personnel'] });
            toast.success('Personnel updated');
            closeModal();
        },
        onError: () => toast.error('Failed to update personnel')
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => personnelAPI.delete(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['personnel'] });
            toast.success('Personnel deactivated');
            setDeleteId(null);
        },
        onError: () => toast.error('Failed to deactivate personnel')
    });

    const resetPasswordMutation = useMutation({
        mutationFn: (id: string) => personnelAPI.resetPassword(id),
        onSuccess: (result) => {
            setCredentialsModal({
                email: '',
                password: result.data.generatedPassword
            });
        },
        onError: () => toast.error('Failed to reset password')
    });

    const reactivateMutation = useMutation({
        mutationFn: (id: string) => personnelAPI.update(id, { isActive: true }),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['personnel'] });
            toast.success('Personnel reactivated');
        },
        onError: () => toast.error('Failed to reactivate')
    });

    const openModal = (user?: any) => {
        if (user) {
            setEditingUser(user);
            reset({
                name: user.name,
                email: user.email,
                rank: user.rank || 'JUNIOR_ENGINEER',
                vesselIds: user.vesselAssignments?.map((a: any) => a.vessel.id) || [],
                partIds: user.partAssignments?.map((a: any) => a.part.id) || []
            });
        } else {
            setEditingUser(null);
            reset({ name: '', email: '', rank: 'JUNIOR_ENGINEER', vesselIds: [], partIds: [] });
        }
        setIsModalOpen(true);
    };

    const closeModal = () => {
        setIsModalOpen(false);
        setEditingUser(null);
        reset();
    };

    const onSubmit = (data: PersonnelForm) => {
        if (editingUser) {
            updateMutation.mutate({ id: editingUser.id, data });
        } else {
            createMutation.mutate(data);
        }
    };

    const copyToClipboard = (text: string, field: string) => {
        navigator.clipboard.writeText(text);
        setCopiedField(field);
        setTimeout(() => setCopiedField(null), 2000);
    };

    if (isLoading) {
        return (
            <div className="flex items-center justify-center h-64">
                <Loader2 className="w-8 h-8 animate-spin text-maritime-600" />
            </div>
        );
    }

    if (isError) {
        return (
            <div className="flex flex-col items-center justify-center h-64 text-center">
                <Users className="w-12 h-12 text-red-400 mb-4" />
                <p className="text-lg font-medium text-gray-900 dark:text-white">Failed to load personnel</p>
                <p className="text-gray-500 mt-1">Please check your connection and try again.</p>
            </div>
        );
    }

    const personnel = personnelData?.data || [];
    const vessels = vesselsData?.data || [];
    const parts = partsData?.data || [];

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex items-center justify-between">
                <div>
                    <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Personnel Management</h1>
                    <p className="text-gray-500 mt-1">{personnel.length} personnel registered</p>
                </div>
                <button className="btn-primary" onClick={() => openModal()}>
                    <Plus className="w-5 h-5 mr-2" />
                    Add Personnel
                </button>
            </div>

            {/* Personnel Table */}
            {personnel.length === 0 ? (
                <div className="card p-12 text-center">
                    <Users className="w-12 h-12 mx-auto text-gray-300 mb-4" />
                    <p className="text-gray-500">No personnel added yet</p>
                    <button className="btn-primary mt-4" onClick={() => openModal()}>
                        <Plus className="w-4 h-4 mr-2" />
                        Add First Personnel
                    </button>
                </div>
            ) : (
                <div className="card overflow-hidden">
                    <div className="overflow-x-auto">
                        <table className="w-full">
                            <thead>
                                <tr className="bg-gray-50 dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700">
                                    <th className="text-left px-4 py-3 text-sm font-medium text-gray-500">Name</th>
                                    <th className="text-left px-4 py-3 text-sm font-medium text-gray-500">Email</th>
                                    <th className="text-left px-4 py-3 text-sm font-medium text-gray-500">Rank</th>
                                    <th className="text-left px-4 py-3 text-sm font-medium text-gray-500">Vessels</th>
                                    <th className="text-left px-4 py-3 text-sm font-medium text-gray-500">Status</th>
                                    <th className="text-right px-4 py-3 text-sm font-medium text-gray-500">Actions</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                                {personnel.map((p: any) => (
                                    <tr key={p.id} className={`hover:bg-gray-50 dark:hover:bg-gray-700/50 ${!p.isActive ? 'opacity-50' : ''}`}>
                                        <td className="px-4 py-3">
                                            <span className="font-medium text-gray-900 dark:text-white">{p.name}</span>
                                        </td>
                                        <td className="px-4 py-3 text-sm text-gray-500">{p.email}</td>
                                        <td className="px-4 py-3 text-sm text-gray-500">
                                            {getRankDisplayName(p.rank)}
                                        </td>
                                        <td className="px-4 py-3 text-sm text-gray-500">
                                            {p.vesselAssignments?.map((a: any) => a.vessel.name).join(', ') || '-'}
                                        </td>
                                        <td className="px-4 py-3">
                                            <span className={`badge ${p.isActive ? 'badge-success' : 'badge-danger'}`}>
                                                {p.isActive ? 'Active' : 'Inactive'}
                                            </span>
                                        </td>
                                        <td className="px-4 py-3">
                                            <div className="flex justify-end gap-2">
                                                <button
                                                    onClick={() => openModal(p)}
                                                    className="p-2 text-gray-400 hover:text-maritime-600"
                                                    title="Edit"
                                                >
                                                    <Edit className="w-4 h-4" />
                                                </button>
                                                <button
                                                    onClick={() => setResetPasswordId(p.id)}
                                                    className="p-2 text-gray-400 hover:text-yellow-600"
                                                    title="Reset Password"
                                                >
                                                    <Key className="w-4 h-4" />
                                                </button>
                                                {p.isActive ? (
                                                    <button
                                                        onClick={() => setDeleteId(p.id)}
                                                        className="p-2 text-gray-400 hover:text-red-600"
                                                        title="Deactivate"
                                                    >
                                                        <UserX className="w-4 h-4" />
                                                    </button>
                                                ) : (
                                                    <button
                                                        onClick={() => reactivateMutation.mutate(p.id)}
                                                        className="p-2 text-gray-400 hover:text-green-600"
                                                        title="Reactivate"
                                                    >
                                                        <UserCheck className="w-4 h-4" />
                                                    </button>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* Add/Edit Modal */}
            <Modal
                isOpen={isModalOpen}
                onClose={closeModal}
                title={editingUser ? 'Edit Personnel' : 'Add Personnel'}
                size="lg"
            >
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label className="label">Full Name *</label>
                            <input
                                {...register('name', { required: 'Name is required' })}
                                className="input"
                                placeholder="John Doe"
                            />
                            {errors.name && <p className="text-sm text-red-500 mt-1">{errors.name.message}</p>}
                        </div>
                        <div>
                            <label className="label">Email *</label>
                            <input
                                type="email"
                                {...register('email', { required: 'Email is required' })}
                                className="input"
                                placeholder="john@company.com"
                                disabled={!!editingUser}
                            />
                            {errors.email && <p className="text-sm text-red-500 mt-1">{errors.email.message}</p>}
                        </div>
                    </div>

                    <div>
                        <label className="label">Rank *</label>
                        <select {...register('rank', { required: 'Rank is required' })} className="input">
                            {RANK_OPTIONS.map(r => (
                                <option key={r.value} value={r.value}>{r.label}</option>
                            ))}
                        </select>
                    </div>

                    <div>
                        <label className="label">Vessel Assignments</label>
                        <div className="max-h-40 overflow-y-auto border rounded-lg p-2 space-y-1">
                            {vessels.length === 0 ? (
                                <p className="text-sm text-gray-500 p-2">No vessels available</p>
                            ) : vessels.map((v: any) => (
                                <label key={v.id} className="flex items-center gap-2 p-1 hover:bg-gray-50 dark:hover:bg-gray-700 rounded cursor-pointer">
                                    <input
                                        type="checkbox"
                                        value={v.id}
                                        {...register('vesselIds')}
                                        className="rounded"
                                    />
                                    <span className="text-sm">{v.name}</span>
                                    <span className="text-xs text-gray-400">IMO: {v.imoNumber}</span>
                                </label>
                            ))}
                        </div>
                    </div>

                    <div>
                        <label className="label">Part Assignments</label>
                        <div className="max-h-40 overflow-y-auto border rounded-lg p-2 space-y-1">
                            {parts.length === 0 ? (
                                <p className="text-sm text-gray-500 p-2">No parts available</p>
                            ) : parts.map((p: any) => (
                                <label key={p.id} className="flex items-center gap-2 p-1 hover:bg-gray-50 dark:hover:bg-gray-700 rounded cursor-pointer">
                                    <input
                                        type="checkbox"
                                        value={p.id}
                                        {...register('partIds')}
                                        className="rounded"
                                    />
                                    <span className="text-sm">{p.name}</span>
                                    <span className="text-xs text-gray-400">
                                        {p.machine?.system?.vessel?.name} → {p.machine?.name}
                                    </span>
                                </label>
                            ))}
                        </div>
                    </div>

                    <div className="flex justify-end gap-3 pt-4">
                        <button type="button" onClick={closeModal} className="btn-secondary">Cancel</button>
                        <button type="submit" className="btn-primary" disabled={createMutation.isPending || updateMutation.isPending}>
                            {(createMutation.isPending || updateMutation.isPending) && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                            {editingUser ? 'Update' : 'Create'}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Credentials Modal */}
            <Modal
                isOpen={!!credentialsModal}
                onClose={() => setCredentialsModal(null)}
                title="Generated Credentials"
                size="sm"
            >
                {credentialsModal && (
                    <div className="space-y-4">
                        <div className="bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg p-4">
                            <p className="text-sm text-yellow-800 dark:text-yellow-200 font-medium">
                                Save these credentials now! The password will not be shown again.
                            </p>
                        </div>

                        {credentialsModal.email && (
                            <div>
                                <label className="text-sm text-gray-500">Email</label>
                                <div className="flex items-center gap-2 mt-1">
                                    <code className="flex-1 bg-gray-100 dark:bg-gray-700 px-3 py-2 rounded text-sm font-mono">
                                        {credentialsModal.email}
                                    </code>
                                    <button
                                        onClick={() => copyToClipboard(credentialsModal.email, 'email')}
                                        className="p-2 hover:bg-gray-100 dark:hover:bg-gray-700 rounded"
                                    >
                                        {copiedField === 'email' ? <Check className="w-4 h-4 text-green-500" /> : <Copy className="w-4 h-4" />}
                                    </button>
                                </div>
                            </div>
                        )}

                        <div>
                            <label className="text-sm text-gray-500">Password</label>
                            <div className="flex items-center gap-2 mt-1">
                                <code className="flex-1 bg-gray-100 dark:bg-gray-700 px-3 py-2 rounded text-sm font-mono">
                                    {credentialsModal.password}
                                </code>
                                <button
                                    onClick={() => copyToClipboard(credentialsModal.password, 'password')}
                                    className="p-2 hover:bg-gray-100 dark:hover:bg-gray-700 rounded"
                                >
                                    {copiedField === 'password' ? <Check className="w-4 h-4 text-green-500" /> : <Copy className="w-4 h-4" />}
                                </button>
                            </div>
                        </div>

                        <div className="flex justify-end pt-2">
                            <button onClick={() => setCredentialsModal(null)} className="btn-primary">Done</button>
                        </div>
                    </div>
                )}
            </Modal>

            {/* Deactivate Confirmation */}
            <ConfirmDialog
                isOpen={!!deleteId}
                onClose={() => setDeleteId(null)}
                onConfirm={() => deleteId && deleteMutation.mutate(deleteId)}
                title="Deactivate Personnel"
                message="Are you sure you want to deactivate this personnel? They will no longer be able to log in."
                confirmText="Deactivate"
                isDestructive
            />

            {/* Reset Password Confirmation */}
            <ConfirmDialog
                isOpen={!!resetPasswordId}
                onClose={() => setResetPasswordId(null)}
                onConfirm={() => {
                    if (resetPasswordId) {
                        resetPasswordMutation.mutate(resetPasswordId);
                        setResetPasswordId(null);
                    }
                }}
                title="Reset Password"
                message="Are you sure you want to reset this user's password? A new password will be generated."
                confirmText="Reset Password"
            />
        </div>
    );
}
