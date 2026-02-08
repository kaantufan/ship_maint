import { useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { vesselsAPI, systemsAPI, machinesAPI, partsAPI } from '../services/api';
import { useAuthStore, isAdmin } from '../store/authStore';
import {
    ArrowLeft,
    Ship,
    Plus,
    Edit,
    Trash2,
    Loader2,
    ChevronDown,
    ChevronRight,
    Settings,
    Wrench
} from 'lucide-react';
import toast from 'react-hot-toast';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import { useForm } from 'react-hook-form';
import { format } from 'date-fns';

export default function VesselDetail() {
    const { id } = useParams<{ id: string }>();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const user = useAuthStore((state) => state.user);
    const canManage = isAdmin(user);

    // Expansion states
    const [expandedSystems, setExpandedSystems] = useState<Set<string>>(new Set());
    const [expandedMachines, setExpandedMachines] = useState<Set<string>>(new Set());

    // Modal states
    const [systemModal, setSystemModal] = useState<{ isOpen: boolean; editing?: any }>({ isOpen: false });
    const [machineModal, setMachineModal] = useState<{ isOpen: boolean; editing?: any; systemId?: string }>({ isOpen: false });
    const [partModal, setPartModal] = useState<{ isOpen: boolean; editing?: any; machineId?: string }>({ isOpen: false });
    const [deleteDialog, setDeleteDialog] = useState<{ isOpen: boolean; type: string; id: string } | null>(null);

    // Form hooks
    const systemForm = useForm<{ name: string; description?: string }>();
    const machineForm = useForm<{ name: string; manufacturer?: string; model?: string; serialNumber?: string; description?: string }>();
    const partForm = useForm<{ name: string; partNumber?: string; description?: string; criticality?: string; maintenanceIntervalDays?: number; warningDaysBefore?: number }>();

    // Queries
    const { data: vessel, isLoading, isError } = useQuery({
        queryKey: ['vessel', id],
        queryFn: () => vesselsAPI.getById(id!),
        enabled: !!id
    });

    // Mutations
    const systemMutations = {
        create: useMutation({
            mutationFn: (data: any) => systemsAPI.create({ ...data, vesselId: id }),
            onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['vessel', id] }); toast.success('System added'); setSystemModal({ isOpen: false }); },
            onError: () => toast.error('Failed to add system')
        }),
        update: useMutation({
            mutationFn: ({ systemId, data }: { systemId: string; data: any }) => systemsAPI.update(systemId, data),
            onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['vessel', id] }); toast.success('System updated'); setSystemModal({ isOpen: false }); },
            onError: () => toast.error('Failed to update system')
        }),
        delete: useMutation({
            mutationFn: (systemId: string) => systemsAPI.delete(systemId),
            onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['vessel', id] }); toast.success('System deleted'); setDeleteDialog(null); },
            onError: () => toast.error('Failed to delete system')
        })
    };

    const machineMutations = {
        create: useMutation({
            mutationFn: (data: any) => machinesAPI.create(data),
            onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['vessel', id] }); toast.success('Machine added'); setMachineModal({ isOpen: false }); },
            onError: () => toast.error('Failed to add machine')
        }),
        update: useMutation({
            mutationFn: ({ machineId, data }: { machineId: string; data: any }) => machinesAPI.update(machineId, data),
            onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['vessel', id] }); toast.success('Machine updated'); setMachineModal({ isOpen: false }); },
            onError: () => toast.error('Failed to update machine')
        }),
        delete: useMutation({
            mutationFn: (machineId: string) => machinesAPI.delete(machineId),
            onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['vessel', id] }); toast.success('Machine deleted'); setDeleteDialog(null); },
            onError: () => toast.error('Failed to delete machine')
        })
    };

    const partMutations = {
        create: useMutation({
            mutationFn: (data: any) => partsAPI.create(data),
            onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['vessel', id] }); toast.success('Part added'); setPartModal({ isOpen: false }); },
            onError: () => toast.error('Failed to add part')
        }),
        update: useMutation({
            mutationFn: ({ partId, data }: { partId: string; data: any }) => partsAPI.update(partId, data),
            onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['vessel', id] }); toast.success('Part updated'); setPartModal({ isOpen: false }); },
            onError: () => toast.error('Failed to update part')
        }),
        delete: useMutation({
            mutationFn: (partId: string) => partsAPI.delete(partId),
            onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['vessel', id] }); toast.success('Part deleted'); setDeleteDialog(null); },
            onError: () => toast.error('Failed to delete part')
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

    const toggleMachine = (machineId: string) => {
        setExpandedMachines(prev => {
            const next = new Set(prev);
            if (next.has(machineId)) next.delete(machineId);
            else next.add(machineId);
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

    const openMachineModal = (systemId: string, machine?: any) => {
        if (machine) {
            machineForm.reset(machine);
            setMachineModal({ isOpen: true, editing: machine, systemId });
        } else {
            machineForm.reset({ name: '', manufacturer: '', model: '', serialNumber: '', description: '' });
            setMachineModal({ isOpen: true, systemId });
        }
    };

    const openPartModal = (machineId: string, part?: any) => {
        if (part) {
            partForm.reset(part);
            setPartModal({ isOpen: true, editing: part, machineId });
        } else {
            partForm.reset({ name: '', partNumber: '', description: '', criticality: 'MEDIUM', maintenanceIntervalDays: 90, warningDaysBefore: 7 });
            setPartModal({ isOpen: true, machineId });
        }
    };

    // Submit handlers
    const handleSystemSubmit = (data: any) => {
        if (systemModal.editing) {
            systemMutations.update.mutate({ systemId: systemModal.editing.id, data });
        } else {
            systemMutations.create.mutate(data);
        }
    };

    const handleMachineSubmit = (data: any) => {
        if (machineModal.editing) {
            machineMutations.update.mutate({ machineId: machineModal.editing.id, data });
        } else {
            machineMutations.create.mutate({ ...data, systemId: machineModal.systemId });
        }
    };

    const handlePartSubmit = (data: any) => {
        if (partModal.editing) {
            partMutations.update.mutate({ partId: partModal.editing.id, data });
        } else {
            partMutations.create.mutate({ ...data, machineId: partModal.machineId });
        }
    };

    const handleDelete = () => {
        if (!deleteDialog) return;
        const { type, id } = deleteDialog;
        if (type === 'system') systemMutations.delete.mutate(id);
        else if (type === 'machine') machineMutations.delete.mutate(id);
        else if (type === 'part') partMutations.delete.mutate(id);
    };

    if (isLoading) {
        return (
            <div className="flex items-center justify-center h-64">
                <Loader2 className="w-8 h-8 animate-spin text-maritime-600" />
            </div>
        );
    }

    if (!vessel?.data) {
        return (
            <div className="text-center py-12">
                <Ship className="w-12 h-12 mx-auto text-gray-300 mb-4" />
                <p className="text-gray-500">{isError ? 'Failed to load vessel data' : 'Vessel not found'}</p>
                <button onClick={() => navigate('/vessels')} className="btn-primary mt-4">
                    Back to Vessels
                </button>
            </div>
        );
    }

    const v = vessel.data;

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex items-center gap-4">
                <button onClick={() => navigate('/vessels')} className="p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700">
                    <ArrowLeft className="w-5 h-5" />
                </button>
                <div className="flex items-center gap-3">
                    <div className="w-12 h-12 rounded-lg bg-maritime-100 dark:bg-maritime-900 flex items-center justify-center">
                        <Ship className="w-6 h-6 text-maritime-600" />
                    </div>
                    <div>
                        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">{v.name}</h1>
                        <p className="text-gray-500">IMO: {v.imoNumber} {v.flag && `• ${v.flag}`}</p>
                    </div>
                </div>
            </div>

            {/* Systems */}
            <div className="card">
                <div className="p-4 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between">
                    <h2 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                        <Settings className="w-5 h-5" />
                        Systems ({v.systems?.length || 0})
                    </h2>
                    {canManage && (
                        <button onClick={() => openSystemModal()} className="btn-primary btn-sm">
                            <Plus className="w-4 h-4 mr-1" />
                            Add System
                        </button>
                    )}
                </div>

                <div className="divide-y divide-gray-200 dark:divide-gray-700">
                    {(!v.systems || v.systems.length === 0) ? (
                        <div className="p-8 text-center text-gray-500">
                            <Settings className="w-10 h-10 mx-auto mb-2 text-gray-300" />
                            <p>No systems added yet</p>
                        </div>
                    ) : (
                        v.systems.map((system: any) => (
                            <div key={system.id} className="p-4">
                                {/* System Row */}
                                <div className="flex items-center justify-between">
                                    <button
                                        onClick={() => toggleSystem(system.id)}
                                        className="flex items-center gap-2 text-left flex-1"
                                    >
                                        {expandedSystems.has(system.id) ? (
                                            <ChevronDown className="w-5 h-5 text-gray-400" />
                                        ) : (
                                            <ChevronRight className="w-5 h-5 text-gray-400" />
                                        )}
                                        <span className="font-medium text-gray-900 dark:text-white">{system.name}</span>
                                        <span className="text-sm text-gray-500">({system.machines?.length || 0} machines)</span>
                                    </button>
                                    {canManage && (
                                        <div className="flex gap-2">
                                            <button onClick={() => openMachineModal(system.id)} className="text-maritime-600 hover:text-maritime-700 text-sm">
                                                <Plus className="w-4 h-4" />
                                            </button>
                                            <button onClick={() => openSystemModal(system)} className="text-gray-400 hover:text-gray-600">
                                                <Edit className="w-4 h-4" />
                                            </button>
                                            <button onClick={() => setDeleteDialog({ isOpen: true, type: 'system', id: system.id })} className="text-gray-400 hover:text-red-600">
                                                <Trash2 className="w-4 h-4" />
                                            </button>
                                        </div>
                                    )}
                                </div>

                                {/* Machines (expanded) */}
                                {expandedSystems.has(system.id) && system.machines && (
                                    <div className="mt-3 ml-7 space-y-2">
                                        {system.machines.map((machine: any) => (
                                            <div key={machine.id} className="border border-gray-200 dark:border-gray-700 rounded-lg p-3">
                                                {/* Machine Row */}
                                                <div className="flex items-center justify-between">
                                                    <button
                                                        onClick={() => toggleMachine(machine.id)}
                                                        className="flex items-center gap-2 text-left flex-1"
                                                    >
                                                        {expandedMachines.has(machine.id) ? (
                                                            <ChevronDown className="w-4 h-4 text-gray-400" />
                                                        ) : (
                                                            <ChevronRight className="w-4 h-4 text-gray-400" />
                                                        )}
                                                        <Wrench className="w-4 h-4 text-green-600" />
                                                        <span className="text-gray-900 dark:text-white">{machine.name}</span>
                                                        <span className="text-xs text-gray-500">({machine.parts?.length || 0} parts)</span>
                                                    </button>
                                                    {canManage && (
                                                        <div className="flex gap-2">
                                                            <button onClick={() => openPartModal(machine.id)} className="text-maritime-600 hover:text-maritime-700 text-sm">
                                                                <Plus className="w-4 h-4" />
                                                            </button>
                                                            <button onClick={() => openMachineModal(system.id, machine)} className="text-gray-400 hover:text-gray-600">
                                                                <Edit className="w-4 h-4" />
                                                            </button>
                                                            <button onClick={() => setDeleteDialog({ isOpen: true, type: 'machine', id: machine.id })} className="text-gray-400 hover:text-red-600">
                                                                <Trash2 className="w-4 h-4" />
                                                            </button>
                                                        </div>
                                                    )}
                                                </div>

                                                {/* Parts (expanded) */}
                                                {expandedMachines.has(machine.id) && machine.parts && machine.parts.length > 0 && (
                                                    <div className="mt-2 ml-6 space-y-1">
                                                        {machine.parts.map((part: any) => (
                                                            <div key={part.id} className="flex items-center justify-between py-2 px-3 bg-gray-50 dark:bg-gray-700/50 rounded">
                                                                <div className="flex items-center gap-2">
                                                                    <span className={`w-2 h-2 rounded-full ${part.criticality === 'HIGH' ? 'bg-red-500' :
                                                                        part.criticality === 'MEDIUM' ? 'bg-yellow-500' :
                                                                            'bg-green-500'
                                                                        }`} />
                                                                    <span className="text-sm text-gray-900 dark:text-white">{part.name}</span>
                                                                    {part.nextMaintenanceDate && (
                                                                        <span className="text-xs text-gray-500">
                                                                            Next: {format(new Date(part.nextMaintenanceDate), 'd MMM yyyy')}
                                                                        </span>
                                                                    )}
                                                                </div>
                                                                {canManage && (
                                                                    <div className="flex gap-1">
                                                                        <button onClick={() => openPartModal(machine.id, part)} className="text-gray-400 hover:text-gray-600">
                                                                            <Edit className="w-3 h-3" />
                                                                        </button>
                                                                        <button onClick={() => setDeleteDialog({ isOpen: true, type: 'part', id: part.id })} className="text-gray-400 hover:text-red-600">
                                                                            <Trash2 className="w-3 h-3" />
                                                                        </button>
                                                                    </div>
                                                                )}
                                                            </div>
                                                        ))}
                                                    </div>
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        ))
                    )}
                </div>
            </div>

            {/* System Modal */}
            <Modal isOpen={systemModal.isOpen} onClose={() => setSystemModal({ isOpen: false })} title={systemModal.editing ? 'Edit System' : 'New System'}>
                <form onSubmit={systemForm.handleSubmit(handleSystemSubmit)} className="space-y-4">
                    <div>
                        <label className="label">System Name *</label>
                        <input {...systemForm.register('name', { required: true })} className="input" placeholder="Main Engine System" />
                    </div>
                    <div>
                        <label className="label">Description</label>
                        <textarea {...systemForm.register('description')} className="input" rows={3} />
                    </div>
                    <div className="flex justify-end gap-3 pt-4">
                        <button type="button" onClick={() => setSystemModal({ isOpen: false })} className="btn-secondary">Cancel</button>
                        <button type="submit" className="btn-primary">{systemModal.editing ? 'Update' : 'Add'}</button>
                    </div>
                </form>
            </Modal>

            {/* Machine Modal */}
            <Modal isOpen={machineModal.isOpen} onClose={() => setMachineModal({ isOpen: false })} title={machineModal.editing ? 'Edit Machine' : 'New Machine'}>
                <form onSubmit={machineForm.handleSubmit(handleMachineSubmit)} className="space-y-4">
                    <div>
                        <label className="label">Machine Name *</label>
                        <input {...machineForm.register('name', { required: true })} className="input" placeholder="Main Engine" />
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="label">Manufacturer</label>
                            <input {...machineForm.register('manufacturer')} className="input" placeholder="MAN B&W" />
                        </div>
                        <div>
                            <label className="label">Model</label>
                            <input {...machineForm.register('model')} className="input" placeholder="6S50MC-C" />
                        </div>
                    </div>
                    <div>
                        <label className="label">Serial Number</label>
                        <input {...machineForm.register('serialNumber')} className="input" />
                    </div>
                    <div className="flex justify-end gap-3 pt-4">
                        <button type="button" onClick={() => setMachineModal({ isOpen: false })} className="btn-secondary">Cancel</button>
                        <button type="submit" className="btn-primary">{machineModal.editing ? 'Update' : 'Add'}</button>
                    </div>
                </form>
            </Modal>

            {/* Part Modal */}
            <Modal isOpen={partModal.isOpen} onClose={() => setPartModal({ isOpen: false })} title={partModal.editing ? 'Edit Part' : 'New Part'}>
                <form onSubmit={partForm.handleSubmit(handlePartSubmit)} className="space-y-4">
                    <div>
                        <label className="label">Part Name *</label>
                        <input {...partForm.register('name', { required: true })} className="input" placeholder="Cylinder Head" />
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="label">Part Number</label>
                            <input {...partForm.register('partNumber')} className="input" />
                        </div>
                        <div>
                            <label className="label">Criticality</label>
                            <select {...partForm.register('criticality')} className="input">
                                <option value="LOW">Low</option>
                                <option value="MEDIUM">Medium</option>
                                <option value="HIGH">High</option>
                            </select>
                        </div>
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="label">Maintenance Interval (days)</label>
                            <input type="number" {...partForm.register('maintenanceIntervalDays', { valueAsNumber: true })} className="input" />
                        </div>
                        <div>
                            <label className="label">Warning Days Before</label>
                            <input type="number" {...partForm.register('warningDaysBefore', { valueAsNumber: true })} className="input" />
                        </div>
                    </div>
                    <div>
                        <label className="label">Description</label>
                        <textarea {...partForm.register('description')} className="input" rows={2} />
                    </div>
                    <div className="flex justify-end gap-3 pt-4">
                        <button type="button" onClick={() => setPartModal({ isOpen: false })} className="btn-secondary">Cancel</button>
                        <button type="submit" className="btn-primary">{partModal.editing ? 'Update' : 'Add'}</button>
                    </div>
                </form>
            </Modal>

            {/* Delete Confirmation */}
            <ConfirmDialog
                isOpen={!!deleteDialog}
                onClose={() => setDeleteDialog(null)}
                onConfirm={handleDelete}
                title="Delete Item"
                message="Are you sure you want to delete this item? Sub-items will also be deleted."
                confirmText="Delete"
                isDestructive
            />
        </div>
    );
}
