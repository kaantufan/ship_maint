import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { vesselsAPI } from '../services/api';
import { useAuthStore, isAdmin } from '../store/authStore';
import {
    Ship,
    Plus,
    Edit,
    Trash2,
    Loader2,
    Settings
} from 'lucide-react';
import toast from 'react-hot-toast';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import { useForm } from 'react-hook-form';

interface VesselForm {
    name: string;
    imoNumber: string;
    flag?: string;
    vesselType?: string;
}

export default function Vessels() {
    const user = useAuthStore((state) => state.user);
    const queryClient = useQueryClient();
    const canManage = isAdmin(user);

    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editingVessel, setEditingVessel] = useState<any>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);

    const { register, handleSubmit, reset, formState: { errors } } = useForm<VesselForm>();

    const { data, isLoading, isError } = useQuery({
        queryKey: ['vessels'],
        queryFn: () => vesselsAPI.getAll()
    });

    const createMutation = useMutation({
        mutationFn: (vessel: VesselForm) => vesselsAPI.create(vessel),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['vessels'] });
            toast.success('Vessel added');
            closeModal();
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error || 'Failed to add vessel');
        }
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, data }: { id: string; data: VesselForm }) => vesselsAPI.update(id, data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['vessels'] });
            toast.success('Vessel updated');
            closeModal();
        },
        onError: () => {
            toast.error('Failed to update vessel');
        }
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => vesselsAPI.delete(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['vessels'] });
            toast.success('Vessel deleted');
            setDeleteId(null);
        },
        onError: () => {
            toast.error('Failed to delete vessel');
        }
    });

    const openModal = (vessel?: any) => {
        if (vessel) {
            setEditingVessel(vessel);
            reset({
                name: vessel.name,
                imoNumber: vessel.imoNumber,
                flag: vessel.flag || '',
                vesselType: vessel.vesselType || ''
            });
        } else {
            setEditingVessel(null);
            reset({ name: '', imoNumber: '', flag: '', vesselType: '' });
        }
        setIsModalOpen(true);
    };

    const closeModal = () => {
        setIsModalOpen(false);
        setEditingVessel(null);
        reset();
    };

    const onSubmit = (data: VesselForm) => {
        if (editingVessel) {
            updateMutation.mutate({ id: editingVessel.id, data });
        } else {
            createMutation.mutate(data);
        }
    };

    if (isLoading) {
        return (
            <div className="flex items-center justify-center h-64">
                <div className="flex flex-col items-center gap-3">
                    <Loader2 className="w-8 h-8 animate-spin text-maritime-500" />
                    <span className="text-sm text-gray-400 font-medium">Loading vessels...</span>
                </div>
            </div>
        );
    }

    if (isError) {
        return (
            <div className="flex flex-col items-center justify-center h-64 text-center">
                <div className="w-16 h-16 rounded-2xl bg-red-50 dark:bg-red-900/20 flex items-center justify-center mb-4">
                    <Ship className="w-8 h-8 text-red-400" />
                </div>
                <p className="text-lg font-semibold text-gray-900 dark:text-white">Failed to load vessels</p>
                <p className="text-gray-500 mt-1 text-sm">Please check your connection and try again.</p>
            </div>
        );
    }

    const vessels = data?.data || [];

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex items-center justify-between">
                <div>
                    <h1 className="text-2xl font-bold text-gray-900 dark:text-white tracking-tight">Vessels</h1>
                    <p className="text-sm text-gray-500 mt-0.5">{vessels.length} vessels registered</p>
                </div>
                {canManage && (
                    <button className="btn-primary" onClick={() => openModal()}>
                        <Plus className="w-4 h-4 mr-2" />
                        New Vessel
                    </button>
                )}
            </div>

            {/* Vessel Grid */}
            {vessels.length === 0 ? (
                <div className="card p-12 text-center">
                    <Ship className="w-12 h-12 mx-auto text-gray-300 mb-4" />
                    <p className="text-gray-500">No vessels added yet</p>
                    {canManage && (
                        <button className="btn-primary mt-4" onClick={() => openModal()}>
                            <Plus className="w-4 h-4 mr-2" />
                            Add First Vessel
                        </button>
                    )}
                </div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {vessels.map((vessel: any) => (
                        <div key={vessel.id} className="card-interactive">
                            <div className="p-5">
                                <div className="flex items-start justify-between">
                                    <div className="flex items-center gap-3">
                                        <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-maritime-100 to-maritime-50 dark:from-maritime-900/40 dark:to-maritime-800/20 flex items-center justify-center">
                                            <Ship className="w-5 h-5 text-maritime-600" />
                                        </div>
                                        <div>
                                            <h3 className="font-semibold text-gray-900 dark:text-white text-sm">
                                                {vessel.name}
                                            </h3>
                                            <p className="text-xs text-gray-500">
                                                IMO: {vessel.imoNumber}
                                            </p>
                                        </div>
                                    </div>
                                    {canManage && (
                                        <div className="flex gap-1">
                                            <button
                                                onClick={(e) => { e.stopPropagation(); openModal(vessel); }}
                                                className="p-1.5 text-gray-400 hover:text-maritime-600 hover:bg-maritime-50 dark:hover:bg-maritime-900/20 rounded-lg transition-all"
                                            >
                                                <Edit className="w-3.5 h-3.5" />
                                            </button>
                                            <button
                                                onClick={(e) => { e.stopPropagation(); setDeleteId(vessel.id); }}
                                                className="p-1.5 text-gray-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-lg transition-all"
                                            >
                                                <Trash2 className="w-3.5 h-3.5" />
                                            </button>
                                        </div>
                                    )}
                                </div>

                                <div className="mt-4 flex items-center gap-4 text-sm text-gray-500">
                                    {vessel.flag && <span>🏳️ {vessel.flag}</span>}
                                    {vessel.vesselType && <span>{vessel.vesselType}</span>}
                                </div>

                                <div className="mt-4 pt-3 border-t border-gray-100 dark:border-gray-700/50">
                                    <div className="flex items-center justify-between">
                                        <span className="text-xs text-gray-500 font-medium">
                                            {vessel._count?.systems || 0} systems
                                        </span>
                                        <Link
                                            to={`/vessels/${vessel.id}`}
                                            className="inline-flex items-center gap-1.5 text-xs font-semibold text-maritime-600 hover:text-maritime-700 transition-colors"
                                        >
                                            <Settings className="w-3.5 h-3.5" />
                                            Manage
                                        </Link>
                                    </div>
                                </div>
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {/* Add/Edit Modal */}
            <Modal
                isOpen={isModalOpen}
                onClose={closeModal}
                title={editingVessel ? 'Edit Vessel' : 'New Vessel'}
            >
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div>
                        <label className="label">Vessel Name *</label>
                        <input
                            {...register('name', { required: 'Vessel name is required' })}
                            className="input"
                            placeholder="MV Example Star"
                        />
                        {errors.name && (
                            <p className="text-sm text-red-500 mt-1">{errors.name.message}</p>
                        )}
                    </div>

                    <div>
                        <label className="label">IMO Number *</label>
                        <input
                            {...register('imoNumber', {
                                required: 'IMO number is required',
                                pattern: {
                                    value: /^\d{7}$/,
                                    message: 'Enter a 7-digit IMO number'
                                }
                            })}
                            className="input"
                            placeholder="1234567"
                        />
                        {errors.imoNumber && (
                            <p className="text-sm text-red-500 mt-1">{errors.imoNumber.message}</p>
                        )}
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="label">Flag</label>
                            <input
                                {...register('flag')}
                                className="input"
                                placeholder="Turkey"
                            />
                        </div>
                        <div>
                            <label className="label">Vessel Type</label>
                            <input
                                {...register('vesselType')}
                                className="input"
                                placeholder="Bulk Carrier"
                            />
                        </div>
                    </div>

                    <div className="flex justify-end gap-3 pt-4">
                        <button type="button" onClick={closeModal} className="btn-secondary">
                            Cancel
                        </button>
                        <button
                            type="submit"
                            className="btn-primary"
                            disabled={createMutation.isPending || updateMutation.isPending}
                        >
                            {(createMutation.isPending || updateMutation.isPending) && (
                                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                            )}
                            {editingVessel ? 'Update' : 'Add'}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Delete Confirmation */}
            <ConfirmDialog
                isOpen={!!deleteId}
                onClose={() => setDeleteId(null)}
                onConfirm={() => deleteId && deleteMutation.mutate(deleteId)}
                title="Delete Vessel"
                message="Are you sure you want to delete this vessel? All systems, machines, and parts will also be deleted."
                confirmText="Delete"
                isDestructive
            />
        </div>
    );
}
