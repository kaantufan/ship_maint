import { useState, useCallback, useEffect, useId, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import {
    ArrowLeft, Calendar, Clock, User, Buildings as Building2, Wrench, GearSix as Settings2,
    CheckCircle as CheckCircle2, Circle, Plus, Trash as Trash2, Play, XCircle,
    FileText, PauseCircle, ChatText as MessageSquare, DownloadSimple as Download,
    Paperclip, PencilSimple
} from '@phosphor-icons/react';
import { workOrdersAPI, documentsAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { apiErrorCode, apiErrorMessage } from '../lib/apiError';
import { formatDate, formatDateTime, formatNumber, lowerCase } from '../lib/format';
import { useAuthStore, isAdmin, hasPermission, isRoleAtLeast } from '../store/authStore';
import { useTerminology } from '../hooks/useTerminology';
import { useSocket } from '../hooks/useSocket';
import ConfirmDialog from '../components/ConfirmDialog';
import Modal from '../components/Modal';
import HintButton from '../components/HintButton';
import StatusBadge from '../components/StatusBadge';
import { CommentPanel } from '../components/workorders/CommentPanel';
import { CommentInput } from '../components/workorders/CommentInput';
import WorkOrderMaterials from '../components/workorders/WorkOrderMaterials';
import WorkOrderCopilot from '../components/workorders/WorkOrderCopilot';
import WorkOrderEditModal from '../components/workorders/WorkOrderEditModal';
import toast from 'react-hot-toast';
import { useUndoToast } from '../hooks/useUndoToast';

interface Comment {
    id: string;
    content: string;
    createdAt: string;
    updatedAt: string;
    userId: string;
    user: {
        id: string;
        name: string;
        avatar?: string;
    };
    attachments: Array<{ documentId?: string; url?: string; type?: string; name?: string; fileName?: string }>;
}

export default function WorkOrderDetail() {
    const { t: i18t } = useTranslation();
    const { id } = useParams<{ id: string }>();
    const navigate = useNavigate();

    const TYPE_CONFIG = useMemo(() => ({
        PLANNED: { label: i18t('workOrders.types.planned', 'Planned Maintenance'), color: 'text-n-accent' },
        CORRECTIVE: { label: i18t('workOrders.types.corrective', 'Corrective Maintenance'), color: 'text-n-warn' },
        EMERGENCY: { label: i18t('workOrders.types.emergency', 'Emergency Response'), color: 'text-n-crit' }
    }), [i18t]);
    const queryClient = useQueryClient();
    const { user } = useAuthStore();
    const t = useTerminology();
    const [newChecklistItem, setNewChecklistItem] = useState('');
    const [pendingChecklistDeletes, setPendingChecklistDeletes] = useState<Set<string>>(new Set());
    const { showUndo } = useUndoToast();
    const [showCompleteModal, setShowCompleteModal] = useState(false);
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
    const [showCancelConfirm, setShowCancelConfirm] = useState(false);
    const [showEditModal, setShowEditModal] = useState(false);
    const [assigneeDraft, setAssigneeDraft] = useState<string | null>(null);
    const [assignSaving, setAssignSaving] = useState(false);
    const completeFieldId = useId();
    const [completionForm, setCompletionForm] = useState({ workDescription: '', actualHours: '', notes: '', runningHoursReading: '' });
    const [completionCounterError, setCompletionCounterError] = useState('');
    const [counterPrefill, setCounterPrefill] = useState('');
    const [submitting, setSubmitting] = useState(false);

    // Waiting reason state
    const [editingWaitReason, setEditingWaitReason] = useState(false);
    const [waitReasonCode, setWaitReasonCode] = useState('');
    const [waitReasonNote, setWaitReasonNote] = useState('');
    const [waitReasonSaving, setWaitReasonSaving] = useState(false);

    // Comments state
    const [comments, setComments] = useState<Comment[]>([]);
    const [editingComment, setEditingComment] = useState<Comment | null>(null);
    const { socket, isConnected } = useSocket();

    // Fetch initial comments
    useEffect(() => {
        if (!id) return;
        workOrdersAPI.getComments(id).then(res => {
            if (res.data?.comments) {
                setComments(res.data.comments);
            }
        }).catch(() => {
            // Silently fail - comments aren't critical
        });
    }, [id]);

    const handleCommentsChange = useCallback((newComments: Comment[]) => {
        setComments(newComments);
    }, []);

    const handleCommentSubmit = async (content: string, attachments: Array<{ documentId: string }>) => {
        if (!id) return;
        try {
            const res = await workOrdersAPI.addComment(id, content, attachments);
            if (res.data) {
                // Add to local state immediately for optimistic UI. The socket 'comment:new' event can
                // arrive before this response, so skip a comment that is already listed.
                const newComment = res.data;
                setComments(prev => (prev.some(c => c.id === newComment.id) ? prev : [...prev, newComment]));
            }
            // The photos were uploaded as work-order documents; refresh that list too.
            if (attachments.length > 0) await invalidate();
        } catch (error: any) {
            toast.error(apiErrorMessage(error, i18t('workOrders.comment.sendFailed')));
            throw error;
        }
    };

    const handleCommentEdit = useCallback(async (comment: Comment) => {
        if (!id || !comment.content.trim()) return;
        try {
            // Editing changes the text only; the stored attachments are kept server-side.
            const res = await workOrdersAPI.updateComment(id, comment.id, comment.content);
            if (res.data) {
                setComments(prev => prev.map(c => c.id === comment.id ? { ...c, ...res.data } : c));
                setEditingComment(null);
            }
        } catch (error: any) {
            toast.error(apiErrorMessage(error, i18t('workOrders.comment.updateFailed')));
        }
    }, [id, i18t]);

    const handleCommentDelete = async (commentId: string) => {
        if (!id) return;
        try {
            await workOrdersAPI.deleteComment(id, commentId);
            setComments(prev => prev.filter(c => c.id !== commentId));
        } catch (error: any) {
            toast.error(apiErrorMessage(error, i18t('workOrders.comment.deleteFailed')));
        }
    };

    // Handle edit from CommentPanel
    useEffect(() => {
        if (editingComment) {
            handleCommentEdit(editingComment);
        }
    }, [editingComment, handleCommentEdit]);

    const { data: workOrder, isLoading: loading } = useQuery({
        queryKey: queryKeys.workOrders.detail(id!),
        queryFn: async () => {
            const res = await workOrdersAPI.getById(id!);
            return res.data;
        },
        enabled: !!id,
    });

    const invalidate = () => queryClient.invalidateQueries({ queryKey: queryKeys.workOrders.all() });

    const documentInputRef = useRef<HTMLInputElement>(null);
    const uploadDocumentMutation = useMutation({
        mutationFn: (file: File) => documentsAPI.uploadForWorkOrder(id!, file),
        onSuccess: async () => {
            toast.success(i18t('workOrders.documents.uploadSuccess', 'Document uploaded'));
            await invalidate();
        },
        onError: (error: any) => {
            toast.error(apiErrorMessage(error, i18t('workOrders.documents.uploadError', 'Failed to upload document')));
        },
    });

    const handleDocumentFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (file) uploadDocumentMutation.mutate(file);
        e.target.value = '';
    };

    const canManage = hasPermission(user, 'WORK_ORDER_MANAGE') || isAdmin(user);
    const isAssignee = workOrder?.assignedToId === user?.id;
    // Same rule as the API: start, pause, complete and the checklist are the assignee's or a manager's; cancel is a manager's.
    const canEdit = isRoleAtLeast(user, 'TECHNICIAN') && (canManage || isAssignee);
    const isFinished = workOrder?.status === 'COMPLETED' || workOrder?.status === 'CANCELLED';
    // Same gates as PUT /work-orders/:id and PATCH /work-orders/:id/assign: managers edit any order
    // in scope, WORK_ORDER_CREATE alone only orders the user created or is assigned to.
    const canEditDetails = isRoleAtLeast(user, 'TECHNICIAN') && (canManage
        || (hasPermission(user, 'WORK_ORDER_CREATE') && (isAssignee || workOrder?.createdById === user?.id)));
    const canAssign = isRoleAtLeast(user, 'TECHNICIAN') && canManage && Boolean(workOrder?.facilityId);
    // "Take this job": a technician whose rank may create work orders may take an unassigned open one (PATCH /assign self-claim).
    const canTakeJob = !canAssign && user?.role === 'TECHNICIAN' && hasPermission(user, 'WORK_ORDER_CREATE')
        && workOrder?.status === 'OPEN' && !workOrder?.assignedToId;

    const { data: personnelData, isLoading: personnelLoading } = useQuery({
        queryKey: queryKeys.workOrders.assignablePersonnel(workOrder?.facilityId ?? undefined),
        queryFn: () => workOrdersAPI.getAssignablePersonnel(workOrder.facilityId),
        enabled: assigneeDraft !== null && canAssign,
    });
    const personnel: Array<{ id: string; name: string; rank?: { name: string } | null }> = personnelData?.data || [];

    // Read each time the complete dialog opens: the server refuses completion while any timer on the order runs.
    const { data: timeEntriesData } = useQuery({
        queryKey: queryKeys.timeEntries.byWorkOrder(id!),
        queryFn: () => workOrdersAPI.getTimeEntries(id!),
        enabled: showCompleteModal && !!id,
        staleTime: 0,
    });
    const timerRunning = ((timeEntriesData?.data?.timeEntries ?? []) as Array<{ endTime?: string | null }>)
        .some((entry) => !entry.endTime);

    const handleAssign = async () => {
        if (!assigneeDraft) return;
        try {
            setAssignSaving(true);
            await workOrdersAPI.assign(id!, assigneeDraft, workOrder?.version);
            toast.success(i18t('workOrders.assign.saved'));
            setAssigneeDraft(null);
            await invalidate();
        } catch (error) {
            if ((error as { response?: { status?: number } }).response?.status === 409) {
                toast.error(i18t('workOrders.recordModifiedRefresh'));
                setAssigneeDraft(null);
                await invalidate();
                return;
            }
            toast.error(apiErrorMessage(error, i18t('workOrders.assign.failed')));
        } finally {
            setAssignSaving(false);
        }
    };

    const handleTakeJob = async () => {
        try {
            setAssignSaving(true);
            await workOrdersAPI.assign(id!, user!.id, workOrder?.version);
            toast.success(i18t('workOrders.takeJobDone'));
        } catch (error) {
            // WORK_ORDER_ALREADY_TAKEN arrives translated; the refresh then shows who took it.
            toast.error(apiErrorMessage(error, i18t('workOrders.assign.failed')));
        } finally {
            setAssignSaving(false);
            await invalidate();
        }
    };

    const handleStatusChange = async (newStatus: string) => {
        try {
            await workOrdersAPI.changeStatus(id!, newStatus, workOrder?.version);
            toast.success(i18t('workOrders.statusUpdated'));
            await invalidate();
        } catch (error: any) {
            if (error.response?.status === 409) {
                toast.error(i18t('workOrders.recordModifiedRefresh'));
                await invalidate();
                return;
            }
            toast.error(apiErrorMessage(error, i18t('workOrders.statusChangeFailed')));
        }
    };

    const meteredPart = workOrder?.part?.runningHoursEnabled ? workOrder.part : null;
    const openCompleteModal = () => {
        const prefill = meteredPart ? String(meteredPart.currentRunningHours ?? 0) : '';
        setCounterPrefill(prefill);
        setCompletionForm((form) => ({ ...form, runningHoursReading: prefill }));
        setCompletionCounterError('');
        setShowCompleteModal(true);
    };

    const handleComplete = async () => {
        let runningHoursReading: number | undefined;
        const typedCounter = completionForm.runningHoursReading.trim();
        // Sent only when the technician changed it: left as shown, the server takes the counter it
        // holds now, which may have moved since this page loaded.
        if (meteredPart && typedCounter !== '' && typedCounter !== counterPrefill) {
            const current = meteredPart.currentRunningHours ?? 0;
            const entered = Number(typedCounter);
            if (!Number.isFinite(entered) || entered < 0) {
                setCompletionCounterError(i18t('runningHours.invalidValue'));
                return;
            }
            if (entered < current) {
                setCompletionCounterError(i18t('runningHours.valueTooLow', { current }));
                return;
            }
            runningHoursReading = entered;
        }
        setCompletionCounterError('');
        try {
            setSubmitting(true);
            await workOrdersAPI.complete(id!, {
                workDescription: completionForm.workDescription || workOrder.title,
                actualHours: completionForm.actualHours ? Number(completionForm.actualHours) : undefined,
                notes: completionForm.notes || undefined,
                runningHoursReading,
                version: workOrder?.version
            });
            setShowCompleteModal(false);
            toast.success(i18t('workOrders.completedToast'));
            await invalidate();
        } catch (error: any) {
            if (error.response?.status === 409) {
                toast.error(i18t('workOrders.woModifiedRefresh'));
                await invalidate();
                setShowCompleteModal(false);
                return;
            }
            if (runningHoursReading !== undefined && error.response?.status === 400) {
                // A reading recorded meanwhile may have moved the counter past the typed value.
                const detailKey = queryKeys.workOrders.detail(id!);
                await queryClient.refetchQueries({ queryKey: detailKey, exact: true });
                const fresh = queryClient.getQueryData<{ part?: { currentRunningHours?: number } }>(detailKey)?.part?.currentRunningHours;
                if (fresh !== undefined && fresh > runningHoursReading) {
                    setCounterPrefill(String(fresh));
                    setCompletionForm((form) => ({ ...form, runningHoursReading: String(fresh) }));
                    setCompletionCounterError(i18t('runningHours.valueTooLow', { current: fresh }));
                    return;
                }
            }
            toast.error(apiErrorMessage(error, i18t('workOrders.completeFailed')));
            if (apiErrorCode(error) === 'WORK_ORDER_COMPLETION_REQUIRED') {
                // Someone ticked off a step or started a timer meanwhile: reload both in the background so
                // the open dialog's blocker box names the real reason. The reason above shows at once.
                void invalidate();
                void queryClient.invalidateQueries({ queryKey: queryKeys.timeEntries.byWorkOrder(id!) });
            }
        } finally {
            setSubmitting(false);
        }
    };

    const handleAddChecklistItem = async () => {
        if (!newChecklistItem.trim()) return;
        try {
            await workOrdersAPI.addChecklistItem(id!, newChecklistItem.trim());
            setNewChecklistItem('');
            await invalidate();
        } catch (error) {
            console.error('Failed to add checklist item:', error);
            toast.error(apiErrorMessage(error, i18t('workOrders.checklistAddFailed')));
        }
    };

    const handleToggleChecklist = async (checklistId: string) => {
        try {
            await workOrdersAPI.toggleChecklistItem(id!, checklistId);
            await invalidate();
        } catch (error) {
            console.error('Failed to toggle checklist item:', error);
            toast.error(apiErrorMessage(error, i18t('common.couldNotUpdate')));
        }
    };

    // Deleting a step hides it right away and only calls the API after the undo window closes.
    const handleDeleteChecklist = (checklistId: string) => {
        setPendingChecklistDeletes((prev) => new Set(prev).add(checklistId));
        const release = () => setPendingChecklistDeletes((prev) => {
            const next = new Set(prev);
            next.delete(checklistId);
            return next;
        });
        showUndo({
            message: i18t('workOrders.checklistStepRemoved'),
            onUndo: release,
            onConfirm: async () => {
                try {
                    await workOrdersAPI.deleteChecklistItem(id!, checklistId);
                    await invalidate();
                } catch (error) {
                    console.error('Failed to delete checklist item:', error);
                    toast.error(apiErrorMessage(error, i18t('common.couldNotDelete')));
                } finally {
                    release();
                }
            },
        });
    };

    const handleSaveWaitReason = async () => {
        try {
            setWaitReasonSaving(true);
            await workOrdersAPI.setWaitingReason(id!, {
                waitReasonCode: waitReasonCode || null,
                waitReasonNote: waitReasonNote || null
            });
            toast.success(waitReasonCode ? i18t('workOrders.waitReasonSet') : i18t('workOrders.waitReasonCleared'));
            setEditingWaitReason(false);
            await invalidate();
        } catch (error: any) {
            toast.error(apiErrorMessage(error, i18t('workOrders.waitReasonFailed')));
        } finally {
            setWaitReasonSaving(false);
        }
    };

    const openWaitReasonEdit = () => {
        setWaitReasonCode(workOrder?.waitReasonCode || '');
        setWaitReasonNote(workOrder?.waitReasonNote || '');
        setEditingWaitReason(true);
    };

    const handleDelete = async () => {
        try {
            await workOrdersAPI.delete(id!);
            toast.success(i18t('workOrders.deletedToast'));
            navigate('/work-orders');
        } catch (error: any) {
            toast.error(apiErrorMessage(error, i18t('workOrders.deleteFailedToast')));
        }
    };

    const formatFileSize = (bytes?: number) => {
        if (!bytes) return '-';
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    };

    // Drafts and paused (ON_HOLD) orders are not overdue, matching the list and stats.
    const isOverdue = workOrder?.dueDate && ['OPEN', 'IN_PROGRESS'].includes(workOrder.status) && new Date(workOrder.dueDate) < new Date();

    if (loading) {
        return (
            <div className="flex justify-center py-16">
                <div className="w-8 h-8 border-2 border-n-accent border-t-transparent rounded-full animate-spin" />
            </div>
        );
    }

    if (!workOrder) {
        return (
            <div className="text-center py-16">
                <p className="text-n-muted">{i18t('workOrders.notFound')}</p>
                <button onClick={() => navigate('/work-orders')} className="btn-primary mt-4">{i18t('common.goBack')}</button>
            </div>
        );
    }

    const visibleChecklist = (workOrder.checklist ?? []).filter((c: any) => !pendingChecklistDeletes.has(c.id));
    const checklistTotal = visibleChecklist.length;
    const checklistCompleted = visibleChecklist.filter((c: any) => c.isCompleted).length;
    const checklistPercent = checklistTotal > 0 ? Math.round((checklistCompleted / checklistTotal) * 100) : 0;
    // What the server's completion check (completeWorkOrder) would refuse, said before the technician tries.
    const openChecklistItems = (visibleChecklist as Array<{ id: string; description: string; isCompleted?: boolean }>).filter((c) => !c.isCompleted);
    const hasCompletionBlockers = openChecklistItems.length > 0 || timerRunning;

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="flex min-w-0 items-start gap-3">
                    <button
                        onClick={() => navigate('/work-orders')}
                        aria-label={i18t('common.goBack')}
                        className="p-2 min-h-11 min-w-11 inline-flex items-center justify-center rounded-lg hover:bg-n-panel-alt text-n-muted mt-0.5 transition-colors duration-200 ease-maritime"
                    >
                        <ArrowLeft size={20} />
                    </button>
                    <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-mono text-n-muted">{workOrder.workOrderNumber}</span>
                            <StatusBadge status={workOrder.status} size="md" />
                            {workOrder.status !== 'COMPLETED' && workOrder.status !== 'CANCELLED' && <StatusBadge status={workOrder.priority} size="md" />}
                            {isOverdue && <StatusBadge status="OVERDUE" size="md" />}
                        </div>
                        <h1 className="text-xl font-bold text-n-text mt-1 break-words">{workOrder.title}</h1>
                        <p className={`text-sm mt-0.5 ${TYPE_CONFIG[workOrder.type as keyof typeof TYPE_CONFIG]?.color}`}>
                            {TYPE_CONFIG[workOrder.type as keyof typeof TYPE_CONFIG]?.label}
                        </p>
                    </div>
                </div>

                {/* Action buttons */}
                {(canEdit || canEditDetails) && !isFinished && (
                    <div className="flex flex-wrap items-center gap-2 sm:flex-shrink-0 sm:justify-end">
                        {canEditDetails && (
                            <button onClick={() => setShowEditModal(true)} className="btn-secondary flex items-center gap-1.5 text-sm">
                                <PencilSimple size={14} /> {i18t('common.edit')}
                            </button>
                        )}
                        {/* Opening a draft also follows the edit rule (PATCH /status allows the creator with WORK_ORDER_CREATE). */}
                        {(canEdit || canEditDetails) && workOrder.status === 'DRAFT' && (
                            <button onClick={() => handleStatusChange('OPEN')} className="btn-primary flex items-center gap-1.5 text-sm">
                                <Play size={14} /> {i18t('workOrders.start')}
                            </button>
                        )}
                        {canEdit && workOrder.status === 'OPEN' && (
                            <button onClick={() => handleStatusChange('IN_PROGRESS')} className="btn-primary flex items-center gap-1.5 text-sm">
                                <Play size={14} /> {i18t('workOrders.continue')}
                            </button>
                        )}
                        {canEdit && workOrder.status === 'IN_PROGRESS' && (
                            <button onClick={openCompleteModal} className="btn-success flex items-center gap-1.5 text-sm">
                                <CheckCircle2 size={14} /> {i18t('workOrders.complete')}
                            </button>
                        )}
                        {(canManage || (workOrder.status === 'DRAFT' && workOrder.createdById === user?.id && canEditDetails)) && (
                            <button onClick={() => setShowCancelConfirm(true)} className="btn-secondary text-n-crit flex items-center gap-1.5 text-sm">
                                <XCircle size={14} /> {i18t('workOrders.cancelAction')}
                            </button>
                        )}
                        {canEdit && canManage && (
                            <button onClick={() => setShowDeleteConfirm(true)} aria-label={i18t('workOrders.deleteTitle')} className="p-2 min-h-11 min-w-11 inline-flex items-center justify-center rounded-lg text-n-crit/60 hover:bg-n-crit/10 hover:text-n-crit transition-colors duration-200 ease-maritime">
                                <Trash2 size={16} />
                            </button>
                        )}
                    </div>
                )}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {/* Main content */}
                <div className="lg:col-span-2 space-y-6">
                    {/* Description */}
                    {workOrder.description && (
                        <div className="bg-n-panel rounded-lg border border-n-border p-5 shadow-panel">
                            <h3 className="text-sm font-semibold text-n-text mb-2">{i18t('common.description', 'Description')}</h3>
                            <p className="text-sm text-n-text-sub whitespace-pre-line leading-relaxed">{workOrder.description}</p>
                        </div>
                    )}

                    {isRoleAtLeast(user, 'VIEWER') && (
                        <WorkOrderCopilot workOrderId={workOrder.id} />
                    )}

                    {/* Checklist */}
                    <div className="bg-n-panel rounded-lg border border-n-border p-5 shadow-panel">
                        <div className="flex items-center justify-between mb-4">
                            <h3 className="text-sm font-semibold text-n-text flex items-center gap-1.5">
                                {i18t('workOrders.checklist', 'Checklist')}
                                <HintButton hint={i18t('workOrders.checklistHint', 'This is the step-by-step checklist for the work order. Mark each step as you complete it. The progress percentage helps you track how much of the work order is done.')} />
                                {checklistTotal > 0 && (
                                    <span className="ms-2 text-xs font-normal text-n-muted">
                                        {checklistCompleted}/{checklistTotal} ({checklistPercent}%)
                                    </span>
                                )}
                            </h3>
                        </div>

                        {/* Progress bar */}
                        {checklistTotal > 0 && (
                            <div className="w-full h-2 bg-n-border/40 rounded-full mb-4 overflow-hidden">
                                <motion.div
                                    className="h-full bg-n-accent rounded-full"
                                    initial={{ width: 0 }}
                                    animate={{ width: `${checklistPercent}%` }}
                                    transition={{ duration: 0.5 }}
                                />
                            </div>
                        )}

                        {/* Items */}
                        <div className="space-y-2">
                            {visibleChecklist.map((item: any) => (
                                <div key={item.id} className="flex items-center gap-3 group">
                                    {canEdit && !isFinished ? (
                                        <button
                                            type="button"
                                            role="checkbox"
                                            aria-checked={!!item.isCompleted}
                                            aria-label={item.description}
                                            onClick={() => handleToggleChecklist(item.id)}
                                            className="flex-shrink-0 cursor-pointer p-3 -m-3"
                                        >
                                            {item.isCompleted ? (
                                                <CheckCircle2 size={20} className="text-n-ok" />
                                            ) : (
                                                <Circle size={20} className="text-n-border group-hover:text-n-muted transition-colors duration-200 ease-maritime" />
                                            )}
                                        </button>
                                    ) : (
                                        <span className="flex-shrink-0" aria-hidden="true">
                                            {item.isCompleted ? (
                                                <CheckCircle2 size={20} className="text-n-ok" />
                                            ) : (
                                                <Circle size={20} className="text-n-border" />
                                            )}
                                        </span>
                                    )}
                                    <span className={`text-sm flex-1 ${item.isCompleted ? 'line-through text-n-muted' : 'text-n-text-sub'}`}>
                                        {item.description}
                                    </span>
                                    {item.isCompleted && item.completedBy && (
                                        <span className="text-[10px] text-n-muted">{item.completedBy.name}</span>
                                    )}
                                    {!isFinished && canEdit && (
                                        <button
                                            type="button"
                                            onClick={() => handleDeleteChecklist(item.id)}
                                            aria-label={i18t('workOrders.deleteChecklistStep', { step: item.description })}
                                            className="p-3 -m-3 text-n-crit/60 hover:text-n-crit transition-all duration-200 ease-maritime opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                                        >
                                            <Trash2 size={14} />
                                        </button>
                                    )}
                                </div>
                            ))}
                        </div>

                        {/* Add new item */}
                        {!isFinished && canEdit && (
                            <div className="flex gap-2 mt-3 pt-3 border-t border-n-border">
                                <input
                                    type="text"
                                    value={newChecklistItem}
                                    onChange={(e) => setNewChecklistItem(e.target.value)}
                                    onKeyDown={(e) => e.key === 'Enter' && handleAddChecklistItem()}
                                    className="input flex-1"
                                    aria-label={i18t('workOrders.addNewStep', 'Add new step...')}
                                    placeholder={i18t('workOrders.addNewStep', 'Add new step...')}
                                />
                                <button type="button" onClick={handleAddChecklistItem} aria-label={i18t('workOrders.addChecklistStep')} className="btn-secondary px-3">
                                    <Plus size={16} />
                                </button>
                            </div>
                        )}

                        {checklistTotal === 0 && (
                            <p className="text-sm text-n-muted text-center py-4">
                                {i18t('workOrders.checklistEmpty', 'Checklist is empty')}
                            </p>
                        )}
                    </div>

                    <WorkOrderMaterials
                        workOrderId={workOrder.id}
                        facilityId={workOrder.facilityId}
                        partId={workOrder.partId}
                        canEdit={canEdit}
                        isFinished={isFinished}
                        canReturn={!isFinished || workOrder.status === 'CANCELLED'}
                    />

                    {/* Documents */}
                    <div className="bg-n-panel rounded-lg border border-n-border p-5 shadow-panel">
                        <div className="flex items-center justify-between mb-3">
                            <h3 className="text-sm font-semibold text-n-text flex items-center gap-2">
                                <Paperclip size={16} />
                                {i18t('workOrders.documents.title', 'Documents')}
                                {workOrder.documents?.length > 0 && (
                                    <span className="text-xs font-normal text-n-muted">({workOrder.documents.length})</span>
                                )}
                            </h3>
                            {canManage && (
                                <>
                                    <input
                                        ref={documentInputRef}
                                        type="file"
                                        accept="application/pdf,image/jpeg,image/png,image/gif,image/webp,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                                        className="hidden"
                                        onChange={handleDocumentFileChange}
                                    />
                                    <button
                                        onClick={() => documentInputRef.current?.click()}
                                        disabled={uploadDocumentMutation.isPending}
                                        className="btn-secondary btn-sm flex items-center gap-1.5"
                                    >
                                        <Plus size={14} />
                                        {uploadDocumentMutation.isPending
                                            ? i18t('workOrders.documents.uploading', 'Uploading...')
                                            : i18t('workOrders.documents.add', 'Add Document')}
                                    </button>
                                </>
                            )}
                        </div>

                        {workOrder.documents?.length > 0 ? (
                            <div className="space-y-2">
                                {workOrder.documents.map((doc: any) => (
                                    <div key={doc.id} className="flex items-center justify-between gap-3 text-sm p-2.5 rounded-lg bg-n-panel-alt">
                                        <div className="flex items-center gap-2 min-w-0">
                                            <FileText size={16} className="text-n-accent flex-shrink-0" />
                                            <div className="min-w-0">
                                                <p className="text-n-text-sub truncate">{doc.fileName}</p>
                                                <p className="text-xs text-n-muted">
                                                    {formatFileSize(doc.fileSize)} · {formatDate(doc.createdAt)}
                                                </p>
                                            </div>
                                        </div>
                                        <button
                                            type="button"
                                            aria-label={i18t('manuals.download')}
                                            onClick={() => {
                                                void documentsAPI.openDownload(doc.id)
                                                    .catch(() => toast.error(i18t('common.downloadFailed')));
                                            }}
                                            className="btn-secondary btn-sm flex-shrink-0"
                                        >
                                            <Download size={14} />
                                        </button>
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <p className="text-sm text-n-muted text-center py-4">
                                {i18t('workOrders.documents.empty', 'No documents attached')}
                            </p>
                        )}
                    </div>

                    {/* Notes */}
                    {workOrder.notes && (
                        <div className="bg-n-panel rounded-lg border border-n-border p-5 shadow-panel">
                            <h3 className="text-sm font-semibold text-n-text mb-2">{i18t('common.notes', 'Notes')}</h3>
                            <p className="text-sm text-n-muted whitespace-pre-line">{workOrder.notes}</p>
                        </div>
                    )}

                    {/* Comments */}
                    <div className="bg-n-panel rounded-lg border border-n-border shadow-panel overflow-hidden">
                        <div className="p-5 border-b border-n-border">
                            <h3 className="text-sm font-semibold text-n-text flex items-center gap-2">
                                <MessageSquare size={16} />
                                {i18t('workOrders.comments', 'Comments')}
                                <span className="text-xs font-normal text-n-muted">
                                    ({comments.length})
                                </span>
                                {isConnected && (
                                    <span className="ms-auto flex items-center gap-1 text-xs text-n-ok">
                                        <span className="w-2 h-2 rounded-full bg-n-ok animate-pulse" />
                                        {i18t('common.live', 'Live')}
                                    </span>
                                )}
                            </h3>
                        </div>
                        <CommentPanel
                            workOrderId={id!}
                            socket={socket}
                            isConnected={isConnected}
                            comments={comments}
                            onCommentsChange={handleCommentsChange}
                            currentUserId={user?.id || ''}
                            onEdit={setEditingComment}
                            onDelete={handleCommentDelete}
                        />
                        {user && user.role !== 'VIEWER' && user.role !== 'REQUESTER' && (
                            <CommentInput
                                workOrderId={id!}
                                socket={socket}
                                isConnected={isConnected}
                                onSubmit={handleCommentSubmit}
                                disabled={isFinished}
                                canAttach={canManage || isAssignee}
                            />
                        )}
                    </div>
                </div>

                {/* Sidebar */}
                <div className="space-y-4">
                    {/* Details card */}
                    <div className="bg-n-panel rounded-lg border border-n-border p-5 space-y-4 shadow-panel">
                        <h3 className="text-sm font-semibold text-n-text flex items-center gap-1.5">{i18t('workOrders.details', 'Details')} <HintButton hint={i18t('workOrders.detailsHint', { facility: lowerCase(t.facility), system: lowerCase(t.system), part: lowerCase(t.part) })} /></h3>

                        <div className="space-y-3">
                            {workOrder.facility && (
                                <DetailRow icon={<Building2 size={14} />} label={t.facility} value={workOrder.facility.name} />
                            )}
                            {workOrder.system && (
                                <DetailRow icon={<Settings2 size={14} />} label={t.system} value={workOrder.system.name} />
                            )}
                            {workOrder.part && (
                                <DetailRow icon={<Wrench size={14} />} label={t.part} value={`${workOrder.part.name}${workOrder.part.partNumber ? ` (${workOrder.part.partNumber})` : ''}`} />
                            )}
                            <DetailRow icon={<User size={14} />} label={i18t('workOrders.createdBy', 'Created By')} value={workOrder.createdBy?.name ?? workOrder.createdByNameSnapshot ?? '—'} />
                            {(workOrder.assignedTo || workOrder.assignedToNameSnapshot || canAssign || canTakeJob) && (
                                <DetailRow icon={<User size={14} />} label={i18t('workOrders.assignedTo', 'Assigned To')} value={workOrder.assignedTo ? `${workOrder.assignedTo.name}${workOrder.assignedTo.rank ? ` · ${workOrder.assignedTo.rank.name}` : ''}` : (workOrder.assignedToNameSnapshot ?? i18t('common.unassigned'))} />
                            )}
                            {canAssign && !isFinished && (assigneeDraft === null ? (
                                <button
                                    type="button"
                                    onClick={() => setAssigneeDraft(workOrder.assignedToId ?? '')}
                                    className="btn-secondary btn-sm w-full"
                                >
                                    {workOrder.assignedToId ? i18t('workOrders.assign.reassign') : i18t('workOrders.assign.assign')}
                                </button>
                            ) : (
                                <div className="space-y-2">
                                    <label htmlFor={`${completeFieldId}-assignee`} className="label text-xs">{i18t('workOrders.assignedPerson')}</label>
                                    <select
                                        id={`${completeFieldId}-assignee`}
                                        value={assigneeDraft}
                                        onChange={(e) => setAssigneeDraft(e.target.value)}
                                        className="input"
                                        disabled={personnelLoading}
                                    >
                                        <option value="">
                                            {personnelLoading
                                                ? i18t('common.loading')
                                                : personnel.length === 0 ? i18t('workOrders.noAssignablePersonnel') : i18t('common.select')}
                                        </option>
                                        {personnel.map((p) => (
                                            <option key={p.id} value={p.id}>{p.name}{p.rank ? ` (${p.rank.name})` : ''}</option>
                                        ))}
                                    </select>
                                    <div className="flex gap-2">
                                        <button
                                            type="button"
                                            onClick={handleAssign}
                                            disabled={assignSaving || !assigneeDraft || assigneeDraft === workOrder.assignedToId}
                                            className="btn-primary btn-sm flex-1"
                                        >
                                            {assignSaving ? i18t('common.saving') : i18t('common.save')}
                                        </button>
                                        <button type="button" onClick={() => setAssigneeDraft(null)} disabled={assignSaving} className="btn-secondary btn-sm">{i18t('common.cancel')}</button>
                                    </div>
                                </div>
                            ))}
                            {canTakeJob && (
                                <button type="button" onClick={handleTakeJob} disabled={assignSaving} className="btn-primary btn-sm w-full">
                                    {i18t('workOrders.takeJob')}
                                </button>
                            )}
                            {(workOrder.completedBy || workOrder.completedByNameSnapshot) && (
                                <DetailRow icon={<CheckCircle2 size={14} />} label={i18t('workOrders.completedBy', 'Completed By')} value={workOrder.completedBy?.name ?? workOrder.completedByNameSnapshot ?? '—'} />
                            )}
                        </div>

                        <div className="border-t border-n-border pt-3 space-y-3">
                            <DetailRow icon={<Calendar size={14} />} label={i18t('workOrders.scheduled', 'Scheduled')} value={formatDate(workOrder.scheduledDate)} />
                            <DetailRow
                                icon={<Calendar size={14} />}
                                label={i18t('workOrders.dueDate', 'Due Date')}
                                value={formatDate(workOrder.dueDate)}
                                valueClass={isOverdue ? 'text-n-crit font-medium' : undefined}
                            />
                            {workOrder.completedDate && (
                                <DetailRow icon={<Calendar size={14} />} label={i18t('workOrders.completion', 'Completion')} value={formatDate(workOrder.completedDate)} />
                            )}
                            {workOrder.estimatedHours && (
                                <DetailRow icon={<Clock size={14} />} label={i18t('workOrders.estimated', 'Estimated')} value={`${workOrder.estimatedHours} ${i18t('common.hours', 'hours')}`} />
                            )}
                            {workOrder.actualHours && (
                                <DetailRow icon={<Clock size={14} />} label={i18t('workOrders.actual', 'Actual')} value={`${formatNumber(workOrder.actualHours, { maximumFractionDigits: 2 })} ${i18t('common.hours', 'hours')}`} />
                            )}
                        </div>

                        <div className="border-t border-n-border pt-3">
                            <DetailRow icon={<FileText size={14} />} label={i18t('workOrders.createdAt', 'Created At')} value={formatDateTime(workOrder.createdAt)} />
                        </div>
                    </div>

                    {/* Waiting Reason card */}
                    {(!isFinished || workOrder.waitReasonCode) && (
                        <div className="bg-n-panel rounded-lg border border-n-border p-5 shadow-panel">
                            <h3 className="text-sm font-semibold text-n-text mb-3 flex items-center gap-1.5">
                                <PauseCircle size={16} /> {i18t('workOrders.waitingReason', 'Waiting Reason')}
                            </h3>

                            {editingWaitReason ? (
                                <div className="space-y-3">
                                    <div>
                                        <label htmlFor={`${completeFieldId}-wait-reason`} className="label text-xs">{i18t('workOrders.reason', 'Reason')}</label>
                                        <select
                                            id={`${completeFieldId}-wait-reason`}
                                            value={waitReasonCode}
                                            onChange={(e) => setWaitReasonCode(e.target.value)}
                                            className="input"
                                        >
                                            <option value="">{i18t('workOrders.noWaitingReason', 'No waiting reason')}</option>
                                            <option value="WAITING_PART">{i18t('workOrders.waitReasons.part', 'Waiting for Part')}</option>
                                            <option value="WAITING_CUSTOMER_APPROVAL">{i18t('workOrders.waitReasons.approval', 'Waiting for Customer Approval')}</option>
                                            <option value="WAITING_EXTERNAL_SERVICE">{i18t('workOrders.waitReasons.external', 'Waiting for External Service')}</option>
                                            <option value="WAITING_CAPACITY">{i18t('workOrders.waitReasons.capacity', 'Waiting for Capacity')}</option>
                                            <option value="WAITING_OTHER">{i18t('common.other', 'Other')}</option>
                                        </select>
                                    </div>
                                    {waitReasonCode && (
                                        <div>
                                            <label htmlFor={`${completeFieldId}-wait-note`} className="label text-xs">{i18t('common.note', 'Note')}</label>
                                            <textarea
                                                id={`${completeFieldId}-wait-note`}
                                                value={waitReasonNote}
                                                onChange={(e) => setWaitReasonNote(e.target.value)}
                                                className="input"
                                                rows={2}
                                                placeholder={i18t('workOrders.additionalDetails', 'Additional details...')}
                                            />
                                        </div>
                                    )}
                                    <div className="flex gap-2">
                                        <button onClick={handleSaveWaitReason} disabled={waitReasonSaving} className="btn-primary btn-sm flex-1">
                                            {waitReasonSaving ? i18t('common.saving', 'Saving...') : i18t('common.save', 'Save')}
                                        </button>
                                        <button onClick={() => setEditingWaitReason(false)} className="btn-secondary btn-sm">{i18t('common.cancel', 'Cancel')}</button>
                                    </div>
                                </div>
                            ) : workOrder.waitReasonCode ? (
                                <div className="space-y-2">
                                    <StatusBadge status={workOrder.waitReasonCode} size="md" />
                                    {workOrder.waitReasonNote && (
                                        <p className="text-xs text-n-muted">{workOrder.waitReasonNote}</p>
                                    )}
                                    {workOrder.waitingSince && (
                                        <p className="text-xs text-n-muted">
                                            {i18t('workOrders.waitingSince', 'Waiting since')} {Math.max(0, Math.ceil((Date.now() - new Date(workOrder.waitingSince).getTime()) / (1000 * 60 * 60 * 24)))} {i18t('common.days', 'days')}
                                        </p>
                                    )}
                                    {canEdit && !isFinished && (
                                        <div className="flex gap-2 pt-1">
                                            <button onClick={openWaitReasonEdit} className="text-xs text-n-accent hover:text-n-accent-light underline transition-colors duration-200 ease-maritime">{i18t('common.edit')}</button>
                                            <button
                                                onClick={() => { setWaitReasonCode(''); setWaitReasonNote(''); handleSaveWaitReason(); }}
                                                className="text-xs text-n-crit hover:text-n-crit/80 underline transition-colors duration-200 ease-maritime"
                                            >{i18t('common.clear')}</button>
                                        </div>
                                    )}
                                </div>
                            ) : (
                                <div>
                                    {canEdit && (
                                        <button onClick={openWaitReasonEdit} className="btn-secondary btn-sm w-full">
                                            {i18t('workOrders.setWaitingReason', 'Set Waiting Reason')}
                                        </button>
                                    )}
                                    {!canEdit && (
                                        <p className="text-xs text-n-muted text-center">{i18t('workOrders.noWaitingReasonSet')}</p>
                                    )}
                                </div>
                            )}
                        </div>
                    )}

                    {/* Linked maintenance record */}
                    {workOrder.maintenanceRecord && (
                        <div className="bg-n-panel rounded-lg border border-n-border p-5 shadow-panel">
                            <h3 className="text-sm font-semibold text-n-text mb-2">{i18t('workOrders.maintenanceRecord')}</h3>
                            <p className="text-sm text-n-muted">
                                {i18t('common.date')}: {formatDate(workOrder.maintenanceRecord.performedDate)}
                            </p>
                            <p className="text-sm">
                                <StatusBadge status={workOrder.maintenanceRecord.status} size="sm" className="mt-1" />
                            </p>
                        </div>
                    )}
                </div>
            </div>

            {/* Complete Modal — shared Modal: role=dialog, focus trap, Escape, focus return */}
            <Modal
                isOpen={showCompleteModal}
                onClose={() => { if (!submitting) setShowCompleteModal(false); }}
                title={i18t('workOrders.completeModalTitle')}
                size="lg"
                descriptionId={hasCompletionBlockers ? `${completeFieldId}-blockers` : undefined}
            >
                {/* Always mounted so a timer found after the dialog opened is still announced. */}
                <div id={`${completeFieldId}-blockers`} aria-live="polite">
                    {hasCompletionBlockers && (
                        <div className="mb-4 rounded-lg border border-n-warn/40 bg-n-warn/10 p-3 text-sm text-n-text">
                            <p className="font-medium">{i18t('workOrders.completeBlockers')}</p>
                            {openChecklistItems.length > 0 && (
                                <>
                                    <p className="mt-2">{i18t('workOrders.completeBlockerChecklist')}</p>
                                    <ul className="mt-1 list-disc space-y-0.5 ps-5">
                                        {openChecklistItems.map((item) => <li key={item.id}>{item.description}</li>)}
                                    </ul>
                                </>
                            )}
                            {timerRunning && <p className="mt-2">{i18t('workOrders.completeBlockerTimer')}</p>}
                        </div>
                    )}
                </div>
                <div className="space-y-4">
                    <div>
                        <label htmlFor={`${completeFieldId}-desc`} className="label">{i18t('workOrders.workDescription')}</label>
                        <textarea
                            id={`${completeFieldId}-desc`}
                            value={completionForm.workDescription}
                            onChange={(e) => setCompletionForm({ ...completionForm, workDescription: e.target.value })}
                            className="input w-full"
                            rows={3}
                            placeholder={workOrder.title}
                        />
                    </div>
                    <div>
                        <label htmlFor={`${completeFieldId}-hours`} className="label">{i18t('workOrders.actualDuration')}</label>
                        <input
                            id={`${completeFieldId}-hours`}
                            type="number"
                            inputMode="decimal"
                            step="0.5"
                            min="0"
                            value={completionForm.actualHours}
                            onChange={(e) => setCompletionForm({ ...completionForm, actualHours: e.target.value })}
                            className="input w-full"
                        />
                    </div>
                    {meteredPart && (
                        <div>
                            <label htmlFor={`${completeFieldId}-counter`} className="label">{i18t('workOrders.completionCounter')}</label>
                            <input
                                id={`${completeFieldId}-counter`}
                                type="number"
                                inputMode="decimal"
                                step="0.1"
                                min={meteredPart.currentRunningHours ?? 0}
                                value={completionForm.runningHoursReading}
                                onChange={(e) => { setCompletionForm({ ...completionForm, runningHoursReading: e.target.value }); setCompletionCounterError(''); }}
                                className="input w-full"
                                aria-invalid={completionCounterError ? true : undefined}
                                aria-describedby={`${completeFieldId}-counter-hint`}
                            />
                            <p id={`${completeFieldId}-counter-hint`} className={`text-xs mt-1 ${completionCounterError ? 'text-n-crit' : 'text-n-muted'}`} role={completionCounterError ? 'alert' : undefined}>
                                {completionCounterError || i18t('workOrders.completionCounterHint', { hours: meteredPart.currentRunningHours ?? 0 })}
                            </p>
                        </div>
                    )}
                    <div>
                        <label htmlFor={`${completeFieldId}-notes`} className="label">{i18t('common.notes')}</label>
                        <textarea
                            id={`${completeFieldId}-notes`}
                            value={completionForm.notes}
                            onChange={(e) => setCompletionForm({ ...completionForm, notes: e.target.value })}
                            className="input w-full"
                            rows={2}
                        />
                    </div>
                </div>
                <div className="flex justify-end gap-3 mt-6 pt-4 border-t border-n-border">
                    <button type="button" onClick={() => setShowCompleteModal(false)} disabled={submitting} className="btn-secondary">{i18t('common.cancel')}</button>
                    <button type="button" onClick={handleComplete} disabled={submitting} className="btn-success">
                        {submitting ? i18t('workOrders.completing') : i18t('workOrders.complete')}
                    </button>
                </div>
            </Modal>

            {canEditDetails && !isFinished && (
                <WorkOrderEditModal
                    isOpen={showEditModal}
                    onClose={() => setShowEditModal(false)}
                    workOrder={workOrder}
                    onSaved={invalidate}
                />
            )}

            {/* Cancel Confirm — cancelling is terminal (UX-04) */}
            <ConfirmDialog
                isOpen={showCancelConfirm}
                onClose={() => setShowCancelConfirm(false)}
                onConfirm={async () => {
                    setShowCancelConfirm(false);
                    await handleStatusChange('CANCELLED');
                }}
                title={i18t('workOrders.cancelConfirmTitle')}
                message={workOrder.stockMovements?.length
                    ? `${i18t('workOrders.cancelConfirmMessage')} ${i18t('workOrders.cancelMaterialsNote')}`
                    : i18t('workOrders.cancelConfirmMessage')}
                confirmText={i18t('workOrders.cancelConfirmAction')}
                cancelText={i18t('workOrders.cancelKeep')}
                isDestructive
            />

            {/* Delete Confirm */}
            <ConfirmDialog
                isOpen={showDeleteConfirm}
                onClose={() => setShowDeleteConfirm(false)}
                onConfirm={handleDelete}
                title={i18t('workOrders.deleteTitle')}
                message={i18t('workOrders.deleteConfirm')}
                confirmText={i18t('common.delete')}
                isDestructive
            />
        </div>
    );
}

function DetailRow({ icon, label, value, valueClass }: {
    icon: React.ReactNode;
    label: string;
    value: string;
    valueClass?: string;
}) {
    return (
        <div className="flex items-center gap-2">
            <span className="text-n-muted flex-shrink-0">{icon}</span>
            <span className="text-xs text-n-muted min-w-[70px]">{label}</span>
            <span className={`text-sm text-n-text-sub ${valueClass || ''}`}>{value}</span>
        </div>
    );
}
