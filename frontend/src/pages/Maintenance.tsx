import { useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { maintenanceAPI, partsAPI, vesselsAPI } from '../services/api';
import { useAuthStore, canApprove as userCanApprove } from '../store/authStore';
import {
    Wrench,
    Plus,
    Check,
    X,
    Eye,
    Loader2,
    Calendar
} from 'lucide-react';
import toast from 'react-hot-toast';
import Modal from '../components/Modal';
import { useForm } from 'react-hook-form';
import { format } from 'date-fns';

interface MaintenanceForm {
    partId: string;
    performedDate: string;
    performedTime?: string;
    workDescription: string;
    notes?: string;
}

export default function Maintenance() {
    const user = useAuthStore((state) => state.user);
    const queryClient = useQueryClient();
    const canApproveRecords = userCanApprove(user);

    const [searchParams, setSearchParams] = useSearchParams();
    const [selectedVessel, setSelectedVessel] = useState<string>('');
    const [selectedStatus, setSelectedStatus] = useState<string>(searchParams.get('status') || '');

    useEffect(() => {
        const status = searchParams.get('status');
        if (status) {
            setSelectedStatus(status);
            // Clear the search params after applying
            setSearchParams({}, { replace: true });
        }
    }, [searchParams, setSearchParams]);
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [viewRecord, setViewRecord] = useState<any>(null);
    const [rejectingId, setRejectingId] = useState<string | null>(null);
    const [rejectComment, setRejectComment] = useState('');

    const { register, handleSubmit, reset, formState: { errors } } = useForm<MaintenanceForm>();

    // Queries
    const { data: vessels } = useQuery({
        queryKey: ['vessels'],
        queryFn: () => vesselsAPI.getAll()
    });

    const { data: parts } = useQuery({
        queryKey: ['parts', selectedVessel],
        queryFn: () => partsAPI.getAll({ vesselId: selectedVessel || undefined })
    });

    const { data: records, isLoading } = useQuery({
        queryKey: ['maintenance', selectedVessel, selectedStatus],
        queryFn: () => maintenanceAPI.getAll({
            vesselId: selectedVessel || undefined,
            status: selectedStatus || undefined
        })
    });

    // Mutations
    const createMutation = useMutation({
        mutationFn: (data: MaintenanceForm) => maintenanceAPI.create(data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['maintenance'] });
            queryClient.invalidateQueries({ queryKey: ['dashboard'] });
            toast.success('Maintenance record created');
            closeModal();
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error || 'Failed to create record');
        }
    });

    const reviewMutation = useMutation({
        mutationFn: ({ id, status, comment }: { id: string; status: 'APPROVED' | 'REJECTED'; comment?: string }) =>
            maintenanceAPI.review(id, status, comment),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['maintenance'] });
            queryClient.invalidateQueries({ queryKey: ['dashboard'] });
            toast.success('Record reviewed');
        },
        onError: () => {
            toast.error('Review failed');
        }
    });

    const closeModal = () => {
        setIsModalOpen(false);
        reset();
    };

    const onSubmit = (data: MaintenanceForm) => {
        createMutation.mutate(data);
    };

    const handleApprove = (id: string) => {
        reviewMutation.mutate({ id, status: 'APPROVED' });
    };

    const handleReject = (id: string) => {
        setRejectingId(id);
        setRejectComment('');
    };

    const confirmReject = () => {
        if (rejectingId && rejectComment.trim()) {
            reviewMutation.mutate({ id: rejectingId, status: 'REJECTED', comment: rejectComment.trim() });
            setRejectingId(null);
            setRejectComment('');
        }
    };

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Maintenance Records</h1>
                    <p className="text-gray-500 mt-1">View and manage all maintenance operations</p>
                </div>
                <button className="btn-primary" onClick={() => setIsModalOpen(true)}>
                    <Plus className="w-5 h-5 mr-2" />
                    New Maintenance Record
                </button>
            </div>

            {/* Filters */}
            <div className="card p-4">
                <div className="flex flex-wrap gap-4">
                    <div className="flex-1 min-w-[200px]">
                        <label className="label">Vessel</label>
                        <select
                            value={selectedVessel}
                            onChange={(e) => setSelectedVessel(e.target.value)}
                            className="input"
                        >
                            <option value="">All Vessels</option>
                            {vessels?.data?.map((v: any) => (
                                <option key={v.id} value={v.id}>{v.name}</option>
                            ))}
                        </select>
                    </div>
                    <div className="flex-1 min-w-[200px]">
                        <label className="label">Status</label>
                        <select
                            value={selectedStatus}
                            onChange={(e) => setSelectedStatus(e.target.value)}
                            className="input"
                        >
                            <option value="">All Statuses</option>
                            <option value="PENDING">Pending</option>
                            <option value="APPROVED">Approved</option>
                            <option value="REJECTED">Rejected</option>
                            <option value="OVERDUE">Overdue</option>
                        </select>
                    </div>
                </div>
            </div>

            {/* Records List */}
            <div className="card">
                {isLoading ? (
                    <div className="p-8 text-center">
                        <Loader2 className="w-8 h-8 animate-spin mx-auto text-maritime-600" />
                    </div>
                ) : (!records?.data || records.data.length === 0) ? (
                    <div className="p-12 text-center">
                        <Wrench className="w-12 h-12 mx-auto text-gray-300 mb-4" />
                        <p className="text-gray-500">No maintenance records found</p>
                    </div>
                ) : (
                    <div className="divide-y divide-gray-200 dark:divide-gray-700">
                        {records.data.map((record: any) => (
                            <div key={record.id} className="p-4 hover:bg-gray-50 dark:hover:bg-gray-700/50">
                                <div className="flex items-start justify-between">
                                    <div className="flex-1">
                                        <div className="flex items-center gap-2">
                                            <h3 className="font-medium text-gray-900 dark:text-white">
                                                {record.part?.name}
                                            </h3>
                                            <span className={`badge ${record.status === 'APPROVED' ? 'badge-success' :
                                                record.status === 'REJECTED' ? 'badge-danger' :
                                                    'badge-warning'
                                                }`}>
                                                {record.status === 'APPROVED' ? 'Approved' :
                                                    record.status === 'REJECTED' ? 'Rejected' :
                                                        'Pending'}
                                            </span>
                                        </div>
                                        <p className="text-sm text-gray-500 mt-1">
                                            {record.part?.machine?.system?.vessel?.name} → {record.part?.machine?.name}
                                        </p>
                                        <p className="text-sm text-gray-600 dark:text-gray-400 mt-2">
                                            {record.workDescription?.substring(0, 100)}
                                            {record.workDescription?.length > 100 && '...'}
                                        </p>
                                        <div className="flex items-center gap-4 mt-2 text-xs text-gray-500">
                                            <span className="flex items-center gap-1">
                                                <Calendar className="w-3 h-3" />
                                                {record.performedDate && format(new Date(record.performedDate), 'd MMM yyyy')}
                                            </span>
                                            <span>
                                                {record.performedBy?.name}
                                            </span>
                                        </div>
                                    </div>

                                    <div className="flex items-center gap-2">
                                        <button
                                            onClick={() => setViewRecord(record)}
                                            className="p-2 text-gray-400 hover:text-gray-600"
                                        >
                                            <Eye className="w-4 h-4" />
                                        </button>
                                        {canApproveRecords && record.status === 'PENDING' && (
                                            <>
                                                <button
                                                    onClick={() => handleApprove(record.id)}
                                                    className="p-2 text-green-500 hover:text-green-600 hover:bg-green-50 rounded"
                                                >
                                                    <Check className="w-4 h-4" />
                                                </button>
                                                <button
                                                    onClick={() => handleReject(record.id)}
                                                    className="p-2 text-red-500 hover:text-red-600 hover:bg-red-50 rounded"
                                                >
                                                    <X className="w-4 h-4" />
                                                </button>
                                            </>
                                        )}
                                    </div>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>

            {/* Create Modal */}
            <Modal isOpen={isModalOpen} onClose={closeModal} title="New Maintenance Record">
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                    <div>
                        <label className="label">Part *</label>
                        <select {...register('partId', { required: 'Select a part' })} className="input">
                            <option value="">Select a part...</option>
                            {parts?.data?.map((p: any) => (
                                <option key={p.id} value={p.id}>
                                    {p.machine?.system?.vessel?.name} → {p.machine?.name} → {p.name}
                                </option>
                            ))}
                        </select>
                        {errors.partId && (
                            <p className="text-sm text-red-500 mt-1">{errors.partId.message}</p>
                        )}
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <label className="label">Date *</label>
                            <input
                                type="date"
                                {...register('performedDate', { required: 'Date is required' })}
                                className="input"
                            />
                            {errors.performedDate && (
                                <p className="text-sm text-red-500 mt-1">{errors.performedDate.message}</p>
                            )}
                        </div>
                        <div>
                            <label className="label">Time</label>
                            <input type="time" {...register('performedTime')} className="input" />
                        </div>
                    </div>

                    <div>
                        <label className="label">Work Description *</label>
                        <textarea
                            {...register('workDescription', { required: 'Work description is required' })}
                            className="input"
                            rows={4}
                            placeholder="Describe the maintenance work performed in detail..."
                        />
                        {errors.workDescription && (
                            <p className="text-sm text-red-500 mt-1">{errors.workDescription.message}</p>
                        )}
                    </div>

                    <div>
                        <label className="label">Notes</label>
                        <textarea
                            {...register('notes')}
                            className="input"
                            rows={2}
                            placeholder="Additional notes..."
                        />
                    </div>

                    <div className="flex justify-end gap-3 pt-4">
                        <button type="button" onClick={closeModal} className="btn-secondary">
                            Cancel
                        </button>
                        <button type="submit" className="btn-primary" disabled={createMutation.isPending}>
                            {createMutation.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                            Save
                        </button>
                    </div>
                </form>
            </Modal>

            {/* View Modal */}
            <Modal isOpen={!!viewRecord} onClose={() => setViewRecord(null)} title="Maintenance Record Details">
                {viewRecord && (
                    <div className="space-y-4">
                        <div>
                            <label className="text-sm text-gray-500">Part</label>
                            <p className="font-medium">{viewRecord.part?.name}</p>
                            <p className="text-sm text-gray-500">
                                {viewRecord.part?.machine?.system?.vessel?.name} → {viewRecord.part?.machine?.name}
                            </p>
                        </div>
                        <div className="grid grid-cols-2 gap-4">
                            <div>
                                <label className="text-sm text-gray-500">Date</label>
                                <p>{viewRecord.performedDate && format(new Date(viewRecord.performedDate), 'd MMMM yyyy')}</p>
                            </div>
                            <div>
                                <label className="text-sm text-gray-500">Time</label>
                                <p>{viewRecord.performedTime || '-'}</p>
                            </div>
                        </div>
                        <div>
                            <label className="text-sm text-gray-500">Performed By</label>
                            <p>{viewRecord.performedBy?.name}</p>
                        </div>
                        <div>
                            <label className="text-sm text-gray-500">Work Description</label>
                            <p className="whitespace-pre-wrap">{viewRecord.workDescription}</p>
                        </div>
                        {viewRecord.notes && (
                            <div>
                                <label className="text-sm text-gray-500">Notes</label>
                                <p className="whitespace-pre-wrap">{viewRecord.notes}</p>
                            </div>
                        )}
                        <div className="pt-4 border-t">
                            <div className="flex items-center justify-between">
                                <span className={`badge ${viewRecord.status === 'APPROVED' ? 'badge-success' :
                                    viewRecord.status === 'REJECTED' ? 'badge-danger' :
                                        'badge-warning'
                                    }`}>
                                    {viewRecord.status === 'APPROVED' ? 'Approved' :
                                        viewRecord.status === 'REJECTED' ? 'Rejected' :
                                            'Pending'}
                                </span>
                                {viewRecord.approvedBy && (
                                    <span className="text-sm text-gray-500">
                                        by {viewRecord.approvedBy.name}
                                    </span>
                                )}
                            </div>
                            {viewRecord.reviewComment && (
                                <p className="mt-2 text-sm text-gray-600 italic">"{viewRecord.reviewComment}"</p>
                            )}
                        </div>
                        <div className="flex justify-end">
                            <button onClick={() => setViewRecord(null)} className="btn-secondary">Close</button>
                        </div>
                    </div>
                )}
            </Modal>

            {/* Rejection Reason Modal */}
            <Modal
                isOpen={!!rejectingId}
                onClose={() => { setRejectingId(null); setRejectComment(''); }}
                title="Reject Maintenance Record"
                size="sm"
            >
                <div className="space-y-4">
                    <p className="text-sm text-gray-600 dark:text-gray-400">
                        Please provide a reason for rejecting this maintenance record.
                    </p>
                    <div>
                        <label className="label">Rejection Reason *</label>
                        <textarea
                            value={rejectComment}
                            onChange={(e) => setRejectComment(e.target.value)}
                            className="input min-h-[100px]"
                            placeholder="Enter reason for rejection..."
                            autoFocus
                        />
                    </div>
                    <div className="flex justify-end gap-3">
                        <button
                            onClick={() => { setRejectingId(null); setRejectComment(''); }}
                            className="btn-secondary"
                        >
                            Cancel
                        </button>
                        <button
                            onClick={confirmReject}
                            disabled={!rejectComment.trim() || reviewMutation.isPending}
                            className="btn-primary bg-red-600 hover:bg-red-700"
                        >
                            {reviewMutation.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                            Reject
                        </button>
                    </div>
                </div>
            </Modal>
        </div>
    );
}
