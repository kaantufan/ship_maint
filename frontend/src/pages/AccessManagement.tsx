import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Navigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import toast from 'react-hot-toast';
import {
    Check,
    CircleNotch as Loader2,
    EnvelopeSimple as Mail,
    Key as KeyRound,
    Plus,
    Shield,
    UserCircle,
} from '@phosphor-icons/react';
import {
    ranksAPI,
    tenantAccessAPI,
    type TenantAccessAction,
    type TenantAccessMutationResponse,
    type TenantAccessUser,
    type TenantAssignableRole,
    type TenantInvitationDeliveryStatus,
    type TenantInvitationReconciliationDecision,
    type TenantInvitationReconciliationReasonCode,
    type TenantInvitationSummary,
} from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { isTenantAdmin, useAuthStore } from '../store/authStore';
import { formatDateTime } from '../lib/format';
import { useCreateQueryModal } from '../hooks/useCreateQueryModal';
import Modal from '../components/Modal';
import PlanLimitLink from '../components/PlanLimitLink';

const TENANT_ASSIGNABLE_ROLES: TenantAssignableRole[] = [
    'ADMIN',
    'MANAGER',
    'TECHNICIAN',
    'VIEWER',
    'REQUESTER',
];

type AccessMutation =
    | { kind: 'role'; userId: string; expectedVersion: string; accessRole: TenantAssignableRole }
    | { kind: 'state'; userId: string; expectedVersion: string; action: 'ACTIVATE' | 'DEACTIVATE' }
    | { kind: 'reset'; userId: string; expectedVersion: string }
    | { kind: 'resend'; userId: string; expectedVersion: string }
    | { kind: 'approve'; userId: string; expectedVersion: string }
    | { kind: 'restore'; userId: string; expectedVersion: string };

interface CreateDraft {
    name: string;
    email: string;
    accessRole: TenantAssignableRole;
    operationalRankId: string;
}

// Manager and technician permissions come only from the personnel duty (rank).
const needsOperationalRank = (role: TenantAssignableRole) => role === 'MANAGER' || role === 'TECHNICIAN';

interface ErrorEnvelope {
    response?: {
        status?: number;
        data?: {
            error?: { code?: string; message?: string } | string;
            errorCode?: string;
            details?: { retryAt?: string };
        };
    };
}

type Translate = TFunction;

interface InvitationPresentation {
    labelKey: string;
    label: string;
    explanationKey: string;
    explanation: string;
}

interface MutationFeedback {
    kind: 'success' | 'error';
    message: string;
    /** The failed request, when it can carry a next step (a package limit links to the packages). */
    cause?: unknown;
}

interface InvitationReconciliationDraft {
    userId: string;
    userName: string;
    expectedVersion: string;
    outboxId: string;
    expectedOutboxVersion: string;
    decision: TenantInvitationReconciliationDecision;
    reasonCode: TenantInvitationReconciliationReasonCode | '';
}

const MAX_TIMEOUT_MS = 2_147_000_000;

const INVITATION_PRESENTATIONS: Record<TenantInvitationDeliveryStatus, InvitationPresentation> = {
    QUEUED: {
        labelKey: 'accessManagement.invitation.status.queued',
        label: 'Queued',
        explanationKey: 'accessManagement.invitation.explanation.queued',
        explanation: 'The invitation is queued for processing.',
    },
    SUBMITTING: {
        labelKey: 'accessManagement.invitation.statusSubmitting',
        label: 'Sending in progress',
        explanationKey: 'accessManagement.invitation.explanationSubmitting',
        explanation: 'SMTP submission is currently in progress. Wait for a confirmed result before taking another action.',
    },
    SUBMISSION_UNKNOWN: {
        labelKey: 'accessManagement.invitation.statusSubmissionUnknown',
        label: 'Sending result unknown',
        explanationKey: 'accessManagement.invitation.explanationSubmissionUnknown',
        explanation: 'The sending result is unknown. The recipient may already have received the invitation. Do not resend until an administrator verifies provider or mailbox evidence.',
    },
    SMTP_ACCEPTED: {
        labelKey: 'accessManagement.invitation.status.smtpAccepted',
        label: 'Accepted by sending mail server',
        explanationKey: 'accessManagement.invitation.explanation.smtpAccepted',
        explanation: 'The sending mail server accepted the message. Inbox or Spam/Junk placement is not confirmed.',
    },
    PROVIDER_DELIVERED: {
        labelKey: 'accessManagement.invitation.status.providerDelivered',
        label: 'Provider reported delivery',
        explanationKey: 'accessManagement.invitation.explanation.providerDelivered',
        explanation: 'The provider reported delivery to the recipient mail system. This does not prove inbox placement or that the message was read.',
    },
    DEFERRED: {
        labelKey: 'accessManagement.invitation.status.deferred',
        label: 'Delivery deferred',
        explanationKey: 'accessManagement.invitation.explanation.deferred',
        explanation: 'The provider temporarily deferred delivery and may retry it.',
    },
    BOUNCED: {
        labelKey: 'accessManagement.invitation.status.bounced',
        label: 'Bounced',
        explanationKey: 'accessManagement.invitation.explanation.bounced',
        explanation: 'The provider could not deliver the invitation to this address.',
    },
    DROPPED: {
        labelKey: 'accessManagement.invitation.status.dropped',
        label: 'Dropped',
        explanationKey: 'accessManagement.invitation.explanation.dropped',
        explanation: 'The provider stopped the delivery attempt before inbox delivery.',
    },
    COMPLAINED: {
        labelKey: 'accessManagement.invitation.status.complained',
        label: 'Recipient reported spam',
        explanationKey: 'accessManagement.invitation.explanation.complained',
        explanation: 'The provider reported a spam complaint. Sending again without the recipient consent can harm deliverability.',
    },
    CONFIRMED: {
        labelKey: 'accessManagement.invitation.status.confirmed',
        label: 'Confirmed',
        explanationKey: 'accessManagement.invitation.explanation.confirmed',
        explanation: 'The user confirmed their email address.',
    },
    EXPIRED: {
        labelKey: 'accessManagement.invitation.status.expired',
        label: 'Expired',
        explanationKey: 'accessManagement.invitation.explanation.expired',
        explanation: 'The confirmation link expired before it was used.',
    },
    UNAVAILABLE: {
        labelKey: 'accessManagement.invitation.status.unavailable',
        label: 'Status unavailable',
        explanationKey: 'accessManagement.invitation.explanation.unavailable',
        explanation: 'No safe invitation delivery status is available.',
    },
};

const RECOVERY_STATUSES = new Set<TenantInvitationDeliveryStatus>([
    'SUBMISSION_UNKNOWN', 'SMTP_ACCEPTED', 'DEFERRED', 'BOUNCED', 'DROPPED', 'COMPLAINED',
]);

const RECONCILIATION_REASON_CODES: Record<
    TenantInvitationReconciliationDecision,
    readonly TenantInvitationReconciliationReasonCode[]
> = {
    RETRY_APPROVED: ['PROVIDER_CONFIRMED_NOT_ACCEPTED'],
    CANCELLED: [
        'PROVIDER_CONFIRMED_NOT_ACCEPTED',
        'EVIDENCE_UNAVAILABLE',
        'SECURITY_RESPONSE',
        'RECIPIENT_REQUEST',
    ],
};

const RECONCILIATION_REASON_PRESENTATIONS: Record<
    TenantInvitationReconciliationReasonCode,
    { key: string; fallback: string }
> = {
    PROVIDER_CONFIRMED_NOT_ACCEPTED: {
        key: 'accessManagement.invitation.reconciliation.reasonCodes.providerConfirmedNotAccepted',
        fallback: 'Provider evidence confirms the message was not accepted',
    },
    EVIDENCE_UNAVAILABLE: {
        key: 'accessManagement.invitation.reconciliation.reasonCodes.evidenceUnavailable',
        fallback: 'Reliable delivery evidence is unavailable',
    },
    SECURITY_RESPONSE: {
        key: 'accessManagement.invitation.reconciliation.reasonCodes.securityResponse',
        fallback: 'Cancelled as a security response',
    },
    RECIPIENT_REQUEST: {
        key: 'accessManagement.invitation.reconciliation.reasonCodes.recipientRequest',
        fallback: 'Cancelled at the recipient request',
    },
};

const USER_LIMIT_FALLBACK = "Your package's operation-user limit has been reached. Only admins, managers and technicians count; requesters and viewers are free. Deactivate an unused account, give it a requester or viewer role, or contact Neryth support.";

export function isAccessConflict(error: unknown): boolean {
    const code = errorCode(error);
    return code === 'STALE_VERSION'
        || code === 'AUTHORIZATION_CHANGED';
}

function errorCode(error: unknown): string | undefined {
    const data = (error as ErrorEnvelope).response?.data;
    if (typeof data?.errorCode === 'string') return data.errorCode;
    return typeof data?.error === 'object' ? data.error.code : undefined;
}

function errorStatus(error: unknown): number | undefined {
    return (error as ErrorEnvelope).response?.status;
}

function isUnknownInvitationOutcome(error: unknown): boolean {
    const status = errorStatus(error);
    return status === undefined || status >= 500;
}

export function isCanonicalIsoTimestamp(value: unknown): value is string {
    if (typeof value !== 'string') return false;
    const parsed = new Date(value);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
}

function retryAt(error: unknown): string | null {
    const value = (error as ErrorEnvelope).response?.data?.details?.retryAt;
    return isCanonicalIsoTimestamp(value) ? value : null;
}

function getErrorMessage(error: unknown, fallback: string): string {
    const candidate = error as ErrorEnvelope;
    const payload = candidate.response?.data?.error;
    if (typeof payload === 'string') return payload;
    if (payload?.message) return payload.message;
    return fallback;
}

function roleLabel(role: TenantAssignableRole, translate: (key: string, fallback?: string) => string): string {
    return translate(`roles.${role}`, role);
}

function statusLabel(status: TenantAccessUser['status'], translate: (key: string, fallback?: string) => string): string {
    return translate(`accessManagement.status.${status.toLowerCase()}`, status);
}

function denialReasonLabel(code: string | undefined, t: Translate): string | undefined {
    if (!code) return undefined;
    if (code === 'LAST_ACTIVE_ADMIN_REQUIRED') {
        return t('accessManagement.denial.lastActiveAdmin', {
            defaultValue: 'Another administrator is required before this account can change role or be deactivated.',
        });
    }
    return t('accessManagement.denial.actionUnavailable', {
        defaultValue: 'This action is not available for this account.',
    });
}

function invitationPresentation(invitation: TenantInvitationSummary): InvitationPresentation {
    if (invitation.reconciliationDecision === 'CANCELLED') {
        return {
            labelKey: 'accessManagement.invitation.statusCancelled',
            label: 'Attempt cancelled by administrator',
            explanationKey: 'accessManagement.invitation.explanationCancelled',
            explanation: 'An administrator closed this ambiguous attempt without inferring whether the invitation was delivered or failed.',
        };
    }
    if (invitation.status === 'CONFIRMED' || invitation.status === 'EXPIRED') {
        return INVITATION_PRESENTATIONS[invitation.status];
    }
    if (invitation.executionStatus === 'DEAD_LETTER') {
        return {
            labelKey: 'accessManagement.invitation.status.deadLetter',
            label: 'Delivery needs attention',
            explanationKey: 'accessManagement.invitation.explanation.deadLetter',
            explanation: 'Delivery processing stopped after repeated attempts. Review the address and contact an administrator before retrying.',
        };
    }
    const presentation = INVITATION_PRESENTATIONS[invitation.status];
    return presentation ?? {
        labelKey: 'accessManagement.invitation.status.unavailable',
        label: 'Status unavailable',
        explanationKey: 'accessManagement.invitation.explanation.unavailable',
        explanation: 'No safe invitation delivery status is available.',
    };
}

function invitationTone(invitation: TenantInvitationSummary): string {
    if (invitation.status === 'UNAVAILABLE' || !INVITATION_PRESENTATIONS[invitation.status]) return 'badge-neutral';
    if (invitation.status === 'CONFIRMED') return 'badge-success';
    if (invitation.status === 'SUBMITTING') return 'badge-neutral';
    if (invitation.status === 'SUBMISSION_UNKNOWN') return 'badge-danger';
    if (invitation.status === 'DEFERRED' || invitation.status === 'EXPIRED') return 'badge-warning';
    if (invitation.executionStatus === 'DEAD_LETTER'
        || ['BOUNCED', 'DROPPED', 'COMPLAINED'].includes(invitation.status)) return 'badge-danger';
    return 'badge-info';
}

function translatedInvitationLabel(invitation: TenantInvitationSummary, t: Translate): string {
    const presentation = invitationPresentation(invitation);
    return t(presentation.labelKey, { defaultValue: presentation.label });
}

function invitationQueuedMessage(response: TenantAccessMutationResponse, t: Translate): string {
    const invitation = response?.data?.invitation;
    if (!invitation) {
        return t('accessManagement.invitation.queuedForProcessing', {
            defaultValue: 'Invitation queued for processing. Inbox placement is not confirmed.',
        });
    }
    return t('accessManagement.invitation.queuedWithStatus', {
        defaultValue: 'Invitation request queued. Current status: {{status}}. Inbox placement is not confirmed.',
        status: translatedInvitationLabel(invitation, t),
    });
}

function InvitationDetails({
    id,
    ownerLabelId,
    invitation,
    nowMs,
    t,
}: {
    id: string;
    ownerLabelId: string;
    invitation: TenantInvitationSummary;
    nowMs: number;
    t: Translate;
}) {
    const presentation = invitationPresentation(invitation);
    const isDeadLetter = invitation.executionStatus === 'DEAD_LETTER'
        && invitation.status !== 'CONFIRMED'
        && invitation.status !== 'EXPIRED';
    const shouldShowRecovery = isDeadLetter || RECOVERY_STATUSES.has(invitation.status);
    const resendAtMs = isCanonicalIsoTimestamp(invitation.resendAvailableAt)
        ? new Date(invitation.resendAvailableAt).getTime()
        : Number.NaN;
    const cooldownSeconds = Number.isFinite(resendAtMs) && resendAtMs > nowMs
        ? Math.ceil((resendAtMs - nowMs) / 1000)
        : 0;
    const renderTimestamp = (value: string | null, nullMessage?: string) => {
        if (value === null) return nullMessage ?? null;
        if (!isCanonicalIsoTimestamp(value)) {
            return t('accessManagement.invitation.timestampUnavailable', { defaultValue: 'Unavailable' });
        }
        return <time dateTime={value}>{formatDateTime(value)}</time>;
    };
    const isProviderDeferred = invitation.status === 'DEFERRED' && invitation.executionStatus === 'SENT';
    const isNerythDeferred = invitation.status === 'DEFERRED'
        && (invitation.executionStatus === 'PENDING' || invitation.executionStatus === 'PROCESSING');
    const timelineRows = [
        {
            key: 'lastAttempt',
            label: t('accessManagement.invitation.lastAttempt', { defaultValue: 'Last attempt' }),
            value: invitation.status === 'UNAVAILABLE'
                ? t('accessManagement.invitation.timestampUnavailable', { defaultValue: 'Unavailable' })
                : renderTimestamp(invitation.lastAttemptAt, t('accessManagement.invitation.noAttemptRecorded', {
                    defaultValue: 'No attempt recorded yet',
                })),
        },
        ...(invitation.submittedAt !== null ? [{
            key: 'submittedAt',
            label: t('accessManagement.invitation.submittedToMailServer', { defaultValue: 'Submitted to mail server' }),
            value: renderTimestamp(invitation.submittedAt),
        }] : []),
        ...(isNerythDeferred ? [{
            key: 'nextNerythRetry',
            label: t('accessManagement.invitation.nextNerythRetry', { defaultValue: 'Next Neryth retry' }),
            value: renderTimestamp(invitation.nextRetryAt, t('accessManagement.invitation.timestampUnavailable', {
                defaultValue: 'Unavailable',
            })),
        }] : []),
        ...(isProviderDeferred ? [{
            key: 'providerRetry',
            label: t('accessManagement.invitation.providerRetryReported', { defaultValue: 'Provider retry reported' }),
            value: renderTimestamp(invitation.nextRetryAt, t('accessManagement.invitation.providerRetryNotReported', {
                defaultValue: 'Provider did not report a retry time',
            })),
        }] : []),
        ...(invitation.resendAvailableAt !== null ? [{
            key: 'resendAvailable',
            label: t('accessManagement.invitation.resendAvailable', { defaultValue: 'Resend available' }),
            value: renderTimestamp(invitation.resendAvailableAt),
        }] : []),
        ...(invitation.quarantinedAt !== null ? [{
            key: 'quarantinedAt',
            label: t('accessManagement.invitation.quarantinedAt', { defaultValue: 'Quarantined at' }),
            value: renderTimestamp(invitation.quarantinedAt),
        }] : []),
        ...(invitation.reconciliationDecision !== null ? [{
            key: 'operatorDecision',
            label: t('accessManagement.invitation.operatorDecision', { defaultValue: 'Operator decision' }),
            value: invitation.reconciliationDecision === 'CANCELLED'
                ? t('accessManagement.invitation.decision.cancelled', { defaultValue: 'Cancelled' })
                : t('accessManagement.invitation.decision.retryApproved', { defaultValue: 'One retry approved' }),
        }] : []),
    ];
    const isAttentionState = isDeadLetter
        || invitation.status === 'BOUNCED'
        || invitation.status === 'DROPPED'
        || invitation.status === 'COMPLAINED'
        || invitation.status === 'SUBMISSION_UNKNOWN';

    return (
        <section
            id={id}
            className="mt-3 max-w-80 border-t border-n-border pt-3"
            aria-labelledby={`${id}-title ${ownerLabelId}`}
            role={invitation.status === 'SUBMISSION_UNKNOWN' ? 'alert' : undefined}
        >
            <p id={`${id}-title`} className="font-medium text-n-text">{t('accessManagement.invitation.title', { defaultValue: 'Email verification' })}</p>
            <div className="mt-1 flex items-center gap-2" role="status" aria-live="polite">
                <span className={`badge ${invitationTone(invitation)}`}>
                    {t(presentation.labelKey, { defaultValue: presentation.label })}
                </span>
            </div>
            <p className="mt-2 leading-relaxed text-n-muted">
                {invitation.status === 'DEFERRED' && invitation.executionStatus === 'PENDING'
                    ? t('accessManagement.invitation.explanation.deferredNeryth', {
                        defaultValue: 'The delivery attempt was temporarily delayed. Neryth will retry automatically.',
                    })
                    : invitation.status === 'DEFERRED' && invitation.executionStatus === 'PROCESSING'
                        ? t('accessManagement.invitation.explanation.deferredNerythProcessing', {
                            defaultValue: 'Neryth is retrying the temporarily delayed delivery.',
                        })
                        : t(presentation.explanationKey, { defaultValue: presentation.explanation })}
            </p>
            <dl className="mt-2 space-y-1">
                {timelineRows.map((row) => (
                    <div key={row.key} className="flex flex-wrap justify-between gap-x-3">
                        <dt>{row.label}</dt>
                        <dd className="text-n-text">{row.value}</dd>
                    </div>
                ))}
            </dl>
            {cooldownSeconds > 0 && (
                <p className="mt-2 text-n-muted" aria-live="polite">
                    {t('accessManagement.invitation.cooldownRemaining', {
                        defaultValue: 'Resend available in {{seconds}} seconds.',
                        seconds: cooldownSeconds,
                    })}
                </p>
            )}
            {shouldShowRecovery && (
                <div
                    className="mt-2 space-y-1 rounded-md border border-n-border bg-n-panel-alt/40 p-2 text-n-muted"
                    role={isAttentionState && invitation.status !== 'SUBMISSION_UNKNOWN' ? 'alert' : undefined}
                >
                    {invitation.status === 'SUBMISSION_UNKNOWN' ? (
                        <p>{t('accessManagement.invitation.unknownRecovery', {
                            defaultValue: 'Do not resend until an administrator verifies provider or mailbox evidence. The recipient may already have received this invitation.',
                        })}</p>
                    ) : invitation.status === 'COMPLAINED' ? (
                        <p>{t('accessManagement.invitation.complaintRecovery', {
                            defaultValue: 'Contact the recipient through another channel. If they still want the invitation, ask them to mark it as Not spam, allowlist the sender, and provide consent before another attempt.',
                        })}</p>
                    ) : invitation.status === 'BOUNCED' || invitation.status === 'DROPPED' || isDeadLetter ? (
                        <p>{t('accessManagement.invitation.addressRecovery', {
                            defaultValue: 'Check the address, then ask the recipient or their mail administrator for help if needed.',
                        })}</p>
                    ) : invitation.status === 'DEFERRED' ? (
                        <p>{t('accessManagement.invitation.deferRecovery', {
                            defaultValue: 'Wait for the next retry before asking an administrator to resend.',
                        })}</p>
                    ) : null}
                    <p>{t('accessManagement.invitation.spamGuidance', {
                        defaultValue: 'If no message arrives, ask the recipient to check Spam or Junk and allowlist the sender.',
                    })}</p>
                    <p>{t('accessManagement.invitation.noGuarantee', {
                        defaultValue: 'Resending does not guarantee inbox delivery.',
                    })}</p>
                </div>
            )}
        </section>
    );
}

function AccessManagementContent() {
    const { t } = useTranslation();
    const translate = (key: string, fallback?: string) => t(key, { defaultValue: fallback });
    const queryClient = useQueryClient();
    const [draft, setDraft] = useState<CreateDraft>({
        name: '',
        email: '',
        accessRole: 'TECHNICIAN',
        operationalRankId: '',
    });
    const resetCreateDraft = useCallback(() => {
        setDraft({ name: '', email: '', accessRole: 'TECHNICIAN', operationalRankId: '' });
    }, []);
    // A limit error (and its link) belongs to the attempt that failed, not to the next opening.
    const {
        isOpen: isCreateOpen,
        open: openCreate,
        close: closeCreate,
    } = useCreateQueryModal({ onClose: () => { resetCreateDraft(); createMutation.reset(); } });
    const [nowMs, setNowMs] = useState(() => Date.now());
    const [mutationFeedback, setMutationFeedback] = useState<MutationFeedback | null>(null);
    const [reconciliationDraft, setReconciliationDraft] = useState<InvitationReconciliationDraft | null>(null);
    const [reconciliationReasonRequired, setReconciliationReasonRequired] = useState(false);
    const [reconciliationRefreshPending, setReconciliationRefreshPending] = useState(false);
    const reconciliationSubmittingRef = useRef(false);
    const reconciliationReturnFocusIdRef = useRef<string | null>(null);

    useEffect(() => {
        if (reconciliationDraft !== null || !reconciliationReturnFocusIdRef.current) return undefined;
        const focusId = reconciliationReturnFocusIdRef.current;
        const timer = window.setTimeout(() => {
            document.getElementById(focusId)?.focus();
            reconciliationReturnFocusIdRef.current = null;
        }, 180);
        return () => window.clearTimeout(timer);
    }, [reconciliationDraft]);

    const usersQuery = useQuery({
        queryKey: queryKeys.tenantAccess.all(),
        queryFn: tenantAccessAPI.getAll,
        staleTime: 30_000,
    });

    const ranksQuery = useQuery({
        queryKey: queryKeys.ranks.all(),
        queryFn: () => ranksAPI.getAll(),
        enabled: isCreateOpen,
    });
    const ranks = useMemo(
        () => ((ranksQuery.data?.data ?? []) as { id: string; name: string; level: number }[])
            .slice()
            .sort((a, b) => a.level - b.level),
        [ranksQuery.data],
    );
    // No preselection: a rank's level says nothing about its permissions, so the admin must choose.
    const selectedRankId = draft.operationalRankId;
    const draftNeedsRank = needsOperationalRank(draft.accessRole);
    const rankMissing = draftNeedsRank && !selectedRankId;

    const refreshUsers = () => queryClient.invalidateQueries({ queryKey: queryKeys.tenantAccess.all() });
    const reportSuccess = (message: string) => {
        setMutationFeedback({ kind: 'success', message });
        toast.success(message);
    };
    const reportError = (message: string, cause?: unknown) => {
        setMutationFeedback({ kind: 'error', message, cause });
        toast.error(message);
    };
    const closeReconciliation = useCallback(() => {
        if (reconciliationSubmittingRef.current) return;
        setReconciliationDraft(null);
        setReconciliationReasonRequired(false);
    }, []);

    const rowMutation = useMutation({
        mutationFn: async (mutation: AccessMutation) => {
            switch (mutation.kind) {
                case 'role':
                    return tenantAccessAPI.changeRole(mutation.userId, {
                        accessRole: mutation.accessRole,
                        expectedVersion: mutation.expectedVersion,
                    });
                case 'state':
                    return tenantAccessAPI.changeState(mutation.userId, {
                        action: mutation.action,
                        expectedVersion: mutation.expectedVersion,
                    });
                case 'reset':
                    return tenantAccessAPI.resetPassword(mutation.userId, mutation.expectedVersion);
                case 'resend':
                    return tenantAccessAPI.resendConfirmation(mutation.userId, mutation.expectedVersion);
                case 'approve':
                    return tenantAccessAPI.changeState(mutation.userId, {
                        action: 'APPROVE',
                        expectedVersion: mutation.expectedVersion,
                    });
                case 'restore':
                    return tenantAccessAPI.changeState(mutation.userId, {
                        action: 'RESTORE',
                        expectedVersion: mutation.expectedVersion,
                    });
            }
        },
        onMutate: () => setMutationFeedback(null),
        onSuccess: (response, mutation) => {
            void refreshUsers();
            const message = mutation.kind === 'role'
                ? t('accessManagement.roleUpdated', 'Access role updated')
                : mutation.kind === 'state' || mutation.kind === 'approve' || mutation.kind === 'restore'
                    ? response?.message && response.data?.invitation
                        ? invitationQueuedMessage(response, t)
                        : t('accessManagement.stateUpdated', 'Account state updated')
                    : mutation.kind === 'reset'
                        ? t('accessManagement.passwordReset', 'Password reset email queued')
                        : invitationQueuedMessage(response, t);
            reportSuccess(message);
        },
        onError: (error: unknown, mutation) => {
            if (mutation.kind === 'resend') {
                const code = errorCode(error);
                if (code === 'INVITATION_RESEND_COOLDOWN') {
                    void refreshUsers();
                    const availableAt = retryAt(error);
                    reportError(availableAt
                        ? t('accessManagement.invitation.cooldownErrorWithDate', {
                            defaultValue: 'Invitation cannot be queued yet. Try again after {{date}}.',
                            date: formatDateTime(availableAt),
                        })
                        : t('accessManagement.invitation.cooldownError', {
                            defaultValue: 'Invitation cannot be queued yet. Refresh the status and try again later.',
                        }));
                    return;
                }
                if (code === 'INVITATION_ALREADY_QUEUED') {
                    void refreshUsers();
                    const availableAt = retryAt(error);
                    reportError(availableAt
                        ? t('accessManagement.invitation.alreadyQueuedWithDate', {
                            defaultValue: 'An invitation is already queued. The refreshed status is authoritative; check it before retrying after {{date}}.',
                            date: formatDateTime(availableAt),
                        })
                        : t('accessManagement.invitation.alreadyQueued', {
                            defaultValue: 'An invitation is already queued. Check the refreshed status before retrying.',
                        }));
                    return;
                }
                if (code === 'INVITATION_COMPLAINT_RECONSENT_REQUIRED') {
                    void refreshUsers();
                    reportError(t('accessManagement.invitation.complaintConsentRequired', {
                        defaultValue: 'Do not resend yet. Contact the recipient through another channel and obtain consent first.',
                    }));
                    return;
                }
                if (code === 'INVITATION_TARGET_INELIGIBLE' || code === 'INVALID_PERSONNEL_STATUS') {
                    void refreshUsers();
                    reportError(t('accessManagement.invitation.targetIneligible', {
                        defaultValue: 'This account is not eligible for an invitation. Check the refreshed account status.',
                    }));
                    return;
                }
            }
            // A role change to admin/manager/technician or a reactivation can hit the operation-user limit.
            if (errorCode(error) === 'USER_LIMIT_REACHED') {
                void refreshUsers();
                reportError(t('accessManagement.userLimitReached', { defaultValue: USER_LIMIT_FALLBACK }), error);
                return;
            }
            if (isAccessConflict(error)) {
                void refreshUsers();
                reportError(t('accessManagement.staleVersion', 'This account changed. The latest data has been loaded.'));
                return;
            }
            if (
                (mutation.kind === 'approve' || mutation.kind === 'restore')
                && isUnknownInvitationOutcome(error)
            ) {
                void refreshUsers();
                reportError(t('accessManagement.invitation.queueOutcomeUnknown', {
                    defaultValue: 'Neryth could not confirm whether the invitation was queued. Check the refreshed status before retrying.',
                }));
                return;
            }
            if (mutation.kind === 'resend') {
                void refreshUsers();
                reportError(isUnknownInvitationOutcome(error)
                    ? t('accessManagement.invitation.queueOutcomeUnknown', {
                        defaultValue: 'Neryth could not confirm whether the invitation was queued. Check the refreshed status before retrying.',
                    })
                    : t('accessManagement.invitation.requestRejected', {
                        defaultValue: 'The invitation request was not accepted. Check the refreshed status before trying again.',
                    }));
                return;
            }
            reportError(getErrorMessage(error, t('accessManagement.mutationFailed', 'Access update failed')));
        },
    });

    const reconciliationMutation = useMutation({
        mutationFn: (input: InvitationReconciliationDraft) => tenantAccessAPI.reconcileInvitation(
            input.userId,
            {
                outboxId: input.outboxId,
                expectedVersion: input.expectedVersion,
                expectedOutboxVersion: input.expectedOutboxVersion,
                decision: input.decision,
                reasonCode: input.reasonCode as TenantInvitationReconciliationReasonCode,
            },
        ),
        onMutate: () => setMutationFeedback(null),
        onSuccess: async (_response, input) => {
            setReconciliationRefreshPending(true);
            try {
                await refreshUsers();
            } finally {
                setReconciliationRefreshPending(false);
                reconciliationSubmittingRef.current = false;
                setReconciliationDraft(null);
                setReconciliationReasonRequired(false);
            }
            reportSuccess(input.decision === 'RETRY_APPROVED'
                ? t('accessManagement.invitation.reconciliation.retrySuccess', {
                    defaultValue: 'One invitation retry was approved. The latest delivery state has been loaded.',
                })
                : t('accessManagement.invitation.reconciliation.cancelSuccess', {
                    defaultValue: 'The ambiguous invitation attempt was cancelled. No delivery outcome was inferred.',
                }));
        },
        onError: async (error: unknown) => {
            setReconciliationRefreshPending(true);
            try {
                await refreshUsers();
            } finally {
                setReconciliationRefreshPending(false);
                reconciliationSubmittingRef.current = false;
                setReconciliationDraft(null);
                setReconciliationReasonRequired(false);
            }
            const code = errorCode(error);
            if (errorStatus(error) === 409
                || code === 'INVITATION_RECONCILIATION_STALE'
                || code === 'INVITATION_RECONCILIATION_INELIGIBLE') {
                reportError(t('accessManagement.invitation.reconciliation.stateChanged', {
                    defaultValue: 'The invitation state changed before this decision was applied. The latest state has been loaded; review it before acting again.',
                }));
                return;
            }
            if (isUnknownInvitationOutcome(error)) {
                reportError(t('accessManagement.invitation.reconciliation.outcomeUnknown', {
                    defaultValue: 'Neryth could not confirm whether the decision was applied. The latest state has been loaded; verify it before acting again.',
                }));
                return;
            }
            reportError(t('accessManagement.invitation.reconciliation.rejected', {
                defaultValue: 'The reconciliation decision was not accepted. Review the refreshed invitation state before trying again.',
            }));
        },
    });

    const createMutation = useMutation({
        mutationFn: tenantAccessAPI.create,
        onMutate: () => setMutationFeedback(null),
        onSuccess: (response) => {
            void refreshUsers();
            closeCreate();
            reportSuccess(invitationQueuedMessage(response, t));
        },
        onError: (error: unknown) => {
            if (errorCode(error) === 'OPERATIONAL_RANK_REQUIRED') {
                reportError(t('accessManagement.rankRequired', {
                    defaultValue: 'Choose a personnel duty. Managers and technicians cannot work without one.',
                }));
                return;
            }
            if (errorCode(error) === 'USER_LIMIT_REACHED') {
                void refreshUsers();
                reportError(t('accessManagement.userLimitReached', { defaultValue: USER_LIMIT_FALLBACK }), error);
                return;
            }
            // The server checks this inside the caller's own workspace only (409 EMAIL_ALREADY_IN_USE).
            if (errorCode(error) === 'EMAIL_ALREADY_IN_USE') {
                void refreshUsers();
                reportError(t('accessManagement.emailAlreadyInUse', {
                    defaultValue: 'A user with this email already exists in this workspace. Find that account in the list instead of inviting again.',
                }));
                return;
            }
            if (isAccessConflict(error)) {
                void refreshUsers();
                reportError(t('accessManagement.staleVersion', 'This account changed. The latest data has been loaded.'));
                return;
            }
            void refreshUsers();
            reportError(isUnknownInvitationOutcome(error)
                ? t('accessManagement.invitation.queueOutcomeUnknown', {
                    defaultValue: 'Neryth could not confirm whether the invitation was queued. Check the refreshed status before retrying.',
                })
                : t('accessManagement.invitation.requestRejected', {
                    defaultValue: 'The invitation request was not accepted. Check the refreshed status before trying again.',
                }));
        },
    });

    const users = useMemo(() => usersQuery.data?.data ?? [], [usersQuery.data]);
    const nearestCooldown = useMemo(() => users.reduce<number | null>((nearest, user) => {
        const value = user.invitation?.resendAvailableAt;
        if (!value || user.invitation?.resendAllowed) return nearest;
        if (!isCanonicalIsoTimestamp(value)) return nearest;
        const timestamp = new Date(value).getTime();
        return nearest === null || timestamp < nearest ? timestamp : nearest;
    }, null), [users]);

    useEffect(() => {
        setNowMs(Date.now());
        if (nearestCooldown === null || nearestCooldown <= Date.now()) return undefined;
        let cancelled = false;
        let refreshTimeoutId: number | undefined;
        const scheduleRefresh = () => {
            const remaining = nearestCooldown - Date.now();
            if (remaining <= 0) {
                setNowMs(Date.now());
                void queryClient.invalidateQueries({ queryKey: queryKeys.tenantAccess.all() });
                return;
            }
            refreshTimeoutId = window.setTimeout(scheduleRefresh, Math.min(MAX_TIMEOUT_MS, remaining + 25));
        };
        if (!cancelled) scheduleRefresh();
        let intervalId: number | undefined;
        if (nearestCooldown - Date.now() <= 86_400_000) {
            intervalId = window.setInterval(() => {
                const current = Date.now();
                setNowMs(current);
                if (current >= nearestCooldown && intervalId !== undefined) window.clearInterval(intervalId);
            }, 1_000);
        }
        return () => {
            if (intervalId !== undefined) window.clearInterval(intervalId);
            cancelled = true;
            if (refreshTimeoutId !== undefined) window.clearTimeout(refreshTimeoutId);
        };
    }, [nearestCooldown, queryClient]);
    const isRowPending = (userId: string) => (
        (rowMutation.isPending && rowMutation.variables?.userId === userId)
        || (reconciliationMutation.isPending && reconciliationMutation.variables?.userId === userId)
    );
    const allows = (user: TenantAccessUser, action: TenantAccessAction) => user.allowedActions.includes(action);

    const submitCreate = (event: React.FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (!draft.name.trim() || !draft.email.trim() || rankMissing || createMutation.isPending) return;
        createMutation.mutate({
            name: draft.name.trim(),
            email: draft.email.trim(),
            accessRole: draft.accessRole,
            ...(draftNeedsRank && { operationalRankId: selectedRankId }),
        });
    };
    const openReconciliation = (
        user: TenantAccessUser,
        decision: TenantInvitationReconciliationDecision,
    ) => {
        const invitation = user.invitation;
        if (!invitation
            || invitation.status !== 'SUBMISSION_UNKNOWN'
            || invitation.executionStatus !== 'QUARANTINED'
            || !allows(user, 'RECONCILE_INVITATION')
            || reconciliationRefreshPending) return;
        setReconciliationReasonRequired(false);
        reconciliationReturnFocusIdRef.current = `invitation-${decision === 'RETRY_APPROVED' ? 'retry' : 'cancel'}-${user.id}`;
        setReconciliationDraft({
            userId: user.id,
            userName: user.name,
            expectedVersion: user.version,
            outboxId: invitation.outboxId,
            expectedOutboxVersion: invitation.version,
            decision,
            reasonCode: '',
        });
    };
    const submitReconciliation = (event: React.FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (!reconciliationDraft || reconciliationSubmittingRef.current || reconciliationMutation.isPending) return;
        const allowedReasonCodes = RECONCILIATION_REASON_CODES[reconciliationDraft.decision];
        if (!allowedReasonCodes.includes(reconciliationDraft.reasonCode as TenantInvitationReconciliationReasonCode)) {
            setReconciliationReasonRequired(true);
            return;
        }
        reconciliationSubmittingRef.current = true;
        reconciliationMutation.mutate(reconciliationDraft);
    };

    const pageHeader = (
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div>
                <div className="flex items-center gap-2">
                    <Shield className="h-6 w-6 text-n-accent" aria-hidden="true" />
                    <h1 className="page-title">{t('accessManagement.title', 'Access Management')}</h1>
                </div>
                <p className="page-subtitle">{t('accessManagement.subtitle', 'Manage who can sign in and what they can do')}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
                <Link to="/personnel" className="btn-secondary min-h-11">
                    {t('accessManagement.operationalLink', 'Manage operational responsibilities')}
                </Link>
                <button type="button" className="btn-primary min-h-11" onClick={openCreate}>
                    <Plus className="me-2 h-4 w-4" aria-hidden="true" />
                    {t('accessManagement.create', 'Create user')}
                </button>
            </div>
        </div>
    );

    if (usersQuery.isLoading) {
        return (
            <div className="space-y-6">
                {pageHeader}
                <div className="card py-16 text-center text-n-muted" role="status">
                    {t('accessManagement.loading', 'Loading tenant access...')}
                </div>
            </div>
        );
    }

    if (usersQuery.isError) {
        return (
            <div className="space-y-6">
                {pageHeader}
                <div className="card flex flex-col items-center gap-4 py-16 text-center" role="alert">
                    <p className="text-n-crit">{t('accessManagement.loadError', 'Could not load tenant access')}</p>
                    <button type="button" className="btn-secondary min-h-11" onClick={() => void usersQuery.refetch()}>
                        {t('common.retry', 'Retry')}
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div className="space-y-6">
            {pageHeader}

            <div className="rounded-card border border-n-border bg-n-panel-alt/40 p-4 text-sm text-n-muted">
                <p>{t('accessManagement.invitation.truthGuidance', {
                    defaultValue: 'Invitation status shows what Neryth and the mail provider have confirmed. Accepted or provider-reported delivery does not prove inbox placement or that the message was read.',
                })}</p>
                <p className="mt-1">{t('accessManagement.invitation.spamGuidance', {
                    defaultValue: 'If no message arrives, ask the recipient to check Spam or Junk and allowlist the sender.',
                })} {t('accessManagement.invitation.noGuarantee', {
                    defaultValue: 'Resending does not guarantee inbox delivery.',
                })}</p>
            </div>

            {mutationFeedback?.kind === 'success' && (
                <div className="rounded-card border border-n-ok/30 bg-n-ok/10 p-3 text-sm text-n-text" aria-live="polite">
                    {mutationFeedback.message}
                </div>
            )}
            {mutationFeedback?.kind === 'error' && (
                <div className="rounded-card border border-n-crit/30 bg-n-crit/10 p-3 text-sm text-n-crit" role="alert">
                    <p>{mutationFeedback.message}</p>
                    <PlanLimitLink error={mutationFeedback.cause} />
                </div>
            )}

            {users.length === 0 ? (
                <div className="card flex flex-col items-center gap-2 py-16 text-center">
                    <UserCircle className="h-10 w-10 text-n-muted" aria-hidden="true" />
                    <p className="font-medium text-n-text">{t('accessManagement.noUsers', 'No tenant users')}</p>
                </div>
            ) : (
                <div className="card overflow-visible p-0">
                    <div className="p-3 2xl:p-0">
                        <table className="block w-full text-start 2xl:table">
                            <caption className="sr-only">{t('accessManagement.title', 'Access Management')}</caption>
                            <thead className="hidden border-b border-n-border bg-n-panel-alt text-xs uppercase tracking-wide text-n-muted 2xl:table-header-group">
                                <tr>
                                    <th scope="col" className="px-4 py-3">{t('accessManagement.user', 'User')}</th>
                                    <th scope="col" className="px-4 py-3">{t('accessManagement.accessRole', 'Account permission')}</th>
                                    <th scope="col" className="px-4 py-3">{t('accessManagement.operationalRank', 'Personnel duty')}</th>
                                    <th scope="col" className="px-4 py-3">{t('accessManagement.statusLabel', 'Status')}</th>
                                    <th scope="col" className="px-4 py-3">{t('accessManagement.security', 'Security')}</th>
                                    <th scope="col" className="px-4 py-3">{t('accessManagement.actions', 'Actions')}</th>
                                </tr>
                            </thead>
                            <tbody className="block space-y-3 2xl:table-row-group 2xl:divide-y 2xl:divide-n-border 2xl:space-y-0">
                                {users.map((user) => {
                                    const pending = isRowPending(user.id);
                                    const roleOptions = user.assignableRoles.length > 0
                                        ? user.assignableRoles
                                        : [user.accessRole];
                                    const invitationIsActive = user.invitation?.executionStatus === 'PENDING'
                                        || user.invitation?.executionStatus === 'PROCESSING'
                                        || user.invitation?.executionStatus === 'QUARANTINED';
                                    const invitationBlocksResend = user.invitation?.status === 'SUBMITTING'
                                        || user.invitation?.status === 'SUBMISSION_UNKNOWN'
                                        || user.invitation?.executionStatus === 'QUARANTINED';
                                    const canReconcileInvitation = allows(user, 'RECONCILE_INVITATION')
                                        && user.invitation?.status === 'SUBMISSION_UNKNOWN'
                                        && user.invitation.executionStatus === 'QUARANTINED';
                                    const resendAvailableAtMs = isCanonicalIsoTimestamp(user.invitation?.resendAvailableAt)
                                        ? new Date(user.invitation.resendAvailableAt).getTime()
                                        : Number.NaN;
                                    const hasFutureCooldown = Boolean(user.invitation)
                                        && !user.invitation?.resendAllowed
                                        && Number.isFinite(resendAvailableAtMs)
                                        && resendAvailableAtMs > nowMs;
                                    return (
                                        <tr key={user.id} className="block rounded-card border border-n-border p-4 2xl:table-row 2xl:rounded-none 2xl:border-0 2xl:p-0" aria-busy={pending}>
                                            <td className="block py-2 align-top 2xl:table-cell 2xl:px-4 2xl:py-4">
                                                <p id={`access-user-${user.id}`} className="font-medium text-n-text">{user.name}</p>
                                                <p className="mt-1 text-xs text-n-muted">{user.email}</p>
                                            </td>
                                            <td className="block py-2 align-top 2xl:table-cell 2xl:px-4 2xl:py-4">
                                                <p className="mb-1 text-xs font-medium uppercase tracking-wide text-n-muted 2xl:hidden">{t('accessManagement.accessRole', 'Account permission')}</p>
                                                <label className="sr-only" htmlFor={`access-role-${user.id}`}>
                                                    {t('accessManagement.accessRole', 'Account permission')} {user.name}
                                                </label>
                                                {allows(user, 'CHANGE_ROLE') ? (
                                                    <select
                                                        id={`access-role-${user.id}`}
                                                        className="input min-w-40 py-2 text-sm"
                                                        value={user.accessRole}
                                                        disabled={pending}
                                                        onChange={(event) => rowMutation.mutate({
                                                            kind: 'role',
                                                            userId: user.id,
                                                            expectedVersion: user.version,
                                                            accessRole: event.target.value as TenantAssignableRole,
                                                        })}
                                                    >
                                                        {roleOptions.map((role) => (
                                                            <option key={role} value={role}>{roleLabel(role, translate)}</option>
                                                        ))}
                                                    </select>
                                                ) : (
                                                    <span>{roleLabel(user.accessRole, translate)}</span>
                                                )}
                                                {denialReasonLabel(user.denialReasons.CHANGE_ROLE, t) && (
                                                    <p className="mt-1 max-w-64 text-xs leading-relaxed text-n-muted">
                                                        {denialReasonLabel(user.denialReasons.CHANGE_ROLE, t)}
                                                    </p>
                                                )}
                                            </td>
                                            <td className={user.operationalRank || needsOperationalRank(user.accessRole)
                                                ? 'block py-2 align-top 2xl:table-cell 2xl:px-4 2xl:py-4'
                                                : 'hidden align-top 2xl:table-cell 2xl:px-4 2xl:py-4'}>
                                                <p className="mb-1 text-xs font-medium uppercase tracking-wide text-n-muted 2xl:hidden">{t('accessManagement.operationalRank', 'Personnel duty')}</p>
                                                {user.operationalRank ? (
                                                    <span>{user.operationalRank.name}</span>
                                                ) : needsOperationalRank(user.accessRole) ? (
                                                    <p className="max-w-64 text-xs leading-relaxed text-n-warn">
                                                        {t('accessManagement.noRankWarning', 'No personnel duty: this person cannot create work orders or use rank permissions yet.')}{' '}
                                                        <Link to="/personnel" className="font-medium text-n-accent hover:underline">
                                                            {t('accessManagement.assignRank', 'Assign a duty')}
                                                        </Link>
                                                    </p>
                                                ) : (
                                                    <span className="text-n-muted" aria-label={t('accessManagement.noRank', 'No personnel duty assigned')}>—</span>
                                                )}
                                            </td>
                                            <td className="block py-2 align-top 2xl:table-cell 2xl:px-4 2xl:py-4">
                                                <p className="mb-1 text-xs font-medium uppercase tracking-wide text-n-muted 2xl:hidden">{t('accessManagement.statusLabel', 'Status')}</p>
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <span className={`badge ${user.isActive ? 'badge-success' : 'badge-neutral'}`}>
                                                        {user.isActive
                                                            ? t('accessManagement.active', 'Active')
                                                            : t('accessManagement.inactive', 'Inactive')}
                                                    </span>
                                                    <span className="badge badge-info">{statusLabel(user.status, translate)}</span>
                                                </div>
                                            </td>
                                            <td className="block py-2 align-top text-xs text-n-muted 2xl:table-cell 2xl:px-4 2xl:py-4">
                                                <p className="mb-1 font-medium uppercase tracking-wide text-n-muted 2xl:hidden">{t('accessManagement.security', 'Security')}</p>
                                                <p>{user.emailVerified
                                                    ? t('accessManagement.emailVerified', 'Email verified')
                                                    : t('accessManagement.emailUnverified', 'Email not verified')}</p>
                                                <p className="mt-1">{user.twoFactorEnabled
                                                    ? t('accessManagement.twoFactorOn', '2FA enabled')
                                                    : t('accessManagement.twoFactorOff', '2FA not enabled')}</p>
                                                <p className="mt-1">{user.lastActiveAt
                                                    ? formatDateTime(user.lastActiveAt)
                                                    : t('accessManagement.neverActive', 'No recorded activity')}</p>
                                                {user.invitation && (
                                                    <InvitationDetails
                                                        id={`invitation-${user.id}`}
                                                        ownerLabelId={`access-user-${user.id}`}
                                                        invitation={user.invitation}
                                                        nowMs={nowMs}
                                                        t={t}
                                                    />
                                                )}
                                                {!user.emailVerified && !user.invitation && (
                                                    <section
                                                        id={`invitation-${user.id}`}
                                                        className="mt-3 max-w-80 border-t border-n-border pt-3"
                                                        aria-labelledby={`invitation-${user.id}-title access-user-${user.id}`}
                                                    >
                                                        <p id={`invitation-${user.id}-title`} className="font-medium text-n-text">{t('accessManagement.invitation.title', { defaultValue: 'Email verification' })}</p>
                                                        <p className="mt-1 text-n-muted">{t('accessManagement.invitation.noStatus', {
                                                            defaultValue: 'No invitation delivery status is available. This may be a legacy account; no delivery outcome is inferred.',
                                                        })}</p>
                                                    </section>
                                                )}
                                            </td>
                                            <td className="block py-2 align-top 2xl:table-cell 2xl:px-4 2xl:py-4">
                                                <p className="mb-1 text-xs font-medium uppercase tracking-wide text-n-muted 2xl:hidden">{t('accessManagement.actions', 'Actions')}</p>
                                                <div className="flex flex-wrap gap-2">
                                                    {allows(user, 'ACTIVATE') || allows(user, 'DEACTIVATE') ? (
                                                        <button
                                                            type="button"
                                                            className="btn-secondary min-h-11 text-xs"
                                                            disabled={pending}
                                                            title={denialReasonLabel(user.denialReasons[user.isActive ? 'DEACTIVATE' : 'ACTIVATE'], t)}
                                                            onClick={() => rowMutation.mutate({
                                                                kind: 'state',
                                                                userId: user.id,
                                                                expectedVersion: user.version,
                                                                action: user.isActive ? 'DEACTIVATE' : 'ACTIVATE',
                                                            })}
                                                        >
                                                            {user.isActive
                                                                ? t('accessManagement.deactivate', 'Deactivate')
                                                                : t('accessManagement.activate', 'Activate')}
                                                        </button>
                                                    ) : null}
                                                    {allows(user, 'APPROVE') && (
                                                        <button
                                                            type="button"
                                                            className="btn-secondary min-h-11 text-xs"
                                                            disabled={pending}
                                                            title={denialReasonLabel(user.denialReasons.APPROVE, t)}
                                                            aria-label={`${t('accessManagement.approve', 'Approve')} ${user.name}`}
                                                            onClick={() => rowMutation.mutate({ kind: 'approve', userId: user.id, expectedVersion: user.version })}
                                                        >
                                                            <Check className="me-1 h-3.5 w-3.5" aria-hidden="true" />
                                                            {t('accessManagement.approve', 'Approve')}
                                                        </button>
                                                    )}
                                                    {allows(user, 'RESTORE') && (
                                                        <button
                                                            type="button"
                                                            className="btn-secondary min-h-11 text-xs"
                                                            disabled={pending}
                                                            title={denialReasonLabel(user.denialReasons.RESTORE, t)}
                                                            onClick={() => rowMutation.mutate({ kind: 'restore', userId: user.id, expectedVersion: user.version })}
                                                        >
                                                            {t('accessManagement.restore', 'Restore')}
                                                        </button>
                                                    )}
                                                    {allows(user, 'RESET_PASSWORD') && (
                                                        <button
                                                            type="button"
                                                            className="btn-secondary min-h-11 text-xs"
                                                            disabled={pending}
                                                            title={denialReasonLabel(user.denialReasons.RESET_PASSWORD, t)}
                                                            aria-label={`${t('accessManagement.resetPassword', 'Reset password')} ${user.name}`}
                                                            onClick={() => rowMutation.mutate({ kind: 'reset', userId: user.id, expectedVersion: user.version })}
                                                        >
                                                            <KeyRound className="me-1 h-3.5 w-3.5" aria-hidden="true" />
                                                            {t('accessManagement.resetPassword', 'Reset password')}
                                                        </button>
                                                    )}
                                                    {allows(user, 'RESEND_CONFIRMATION')
                                                        && user.invitation?.status !== 'COMPLAINED'
                                                        && !invitationBlocksResend
                                                        && !invitationIsActive
                                                        && (user.invitation?.resendAllowed || (!user.invitation && !user.emailVerified)) && (
                                                        <button
                                                            type="button"
                                                            className="btn-secondary min-h-11 text-xs"
                                                            disabled={pending}
                                                            title={denialReasonLabel(user.denialReasons.RESEND_CONFIRMATION, t)}
                                                            aria-label={`${t('accessManagement.resendConfirmation', 'Resend confirmation')} ${user.name}`}
                                                            aria-describedby={`invitation-${user.id}`}
                                                            onClick={() => rowMutation.mutate({ kind: 'resend', userId: user.id, expectedVersion: user.version })}
                                                        >
                                                            <Mail className="me-1 h-3.5 w-3.5" aria-hidden="true" />
                                                            {user.invitation
                                                                ? t('accessManagement.resendConfirmation', 'Resend confirmation')
                                                                : t('accessManagement.invitation.queueInvitation', { defaultValue: 'Queue invitation' })}
                                                        </button>
                                                    )}
                                                    {allows(user, 'RESEND_CONFIRMATION')
                                                        && user.invitation
                                                        && user.invitation.status !== 'COMPLAINED'
                                                        && !invitationBlocksResend
                                                        && !invitationIsActive
                                                        && hasFutureCooldown && (
                                                        <button
                                                            type="button"
                                                            className="btn-secondary min-h-11 text-xs"
                                                            disabled
                                                            aria-label={`${t('accessManagement.resendConfirmation', 'Resend confirmation')} ${user.name}`}
                                                            aria-describedby={`invitation-${user.id}`}
                                                        >
                                                            <Mail className="me-1 h-3.5 w-3.5" aria-hidden="true" />
                                                            {t('accessManagement.resendConfirmation', 'Resend confirmation')}
                                                        </button>
                                                    )}
                                                    {canReconcileInvitation && (
                                                        <>
                                                            <button
                                                                id={`invitation-retry-${user.id}`}
                                                                type="button"
                                                                className="btn-secondary min-h-11 text-xs"
                                                                disabled={pending || reconciliationRefreshPending}
                                                                aria-label={`${t('accessManagement.invitation.reconciliation.retryAction', { defaultValue: 'Approve one retry' })} ${user.name}`}
                                                                aria-describedby={`invitation-${user.id}`}
                                                                onClick={() => openReconciliation(user, 'RETRY_APPROVED')}
                                                            >
                                                                {t('accessManagement.invitation.reconciliation.retryAction', { defaultValue: 'Approve one retry' })}
                                                            </button>
                                                            <button
                                                                id={`invitation-cancel-${user.id}`}
                                                                type="button"
                                                                className="btn-danger min-h-11 text-xs"
                                                                disabled={pending || reconciliationRefreshPending}
                                                                aria-label={`${t('accessManagement.invitation.reconciliation.cancelAction', { defaultValue: 'Cancel this attempt' })} ${user.name}`}
                                                                aria-describedby={`invitation-${user.id}`}
                                                                onClick={() => openReconciliation(user, 'CANCELLED')}
                                                            >
                                                                {t('accessManagement.invitation.reconciliation.cancelAction', { defaultValue: 'Cancel this attempt' })}
                                                            </button>
                                                        </>
                                                    )}
                                                    {pending && (
                                                        <>
                                                            <Loader2 className="h-4 w-4 animate-spin text-n-muted" aria-hidden="true" />
                                                            <span className="sr-only">{t('accessManagement.updatingUser', {
                                                                defaultValue: 'Updating {{name}}',
                                                                name: user.name,
                                                            })}</span>
                                                        </>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            <Modal
                isOpen={isCreateOpen}
                onClose={closeCreate}
                title={t('accessManagement.createTitle', 'Create tenant user')}
                size="lg"
            >
                <form className="space-y-4" onSubmit={submitCreate}>
                    <div>
                        <label className="label" htmlFor="access-name">{t('accessManagement.name', 'Name')}</label>
                        <input id="access-name" className="input" required value={draft.name} onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} />
                    </div>
                    <div>
                        <label className="label" htmlFor="access-email">{t('accessManagement.email', 'Email')}</label>
                        <input id="access-email" type="email" className="input" required value={draft.email} onChange={(event) => setDraft((current) => ({ ...current, email: event.target.value }))} />
                    </div>
                    <div>
                        <label className="label" htmlFor="access-role">{t('accessManagement.accessRole', 'Access role')}</label>
                        <select id="access-role" className="input" value={draft.accessRole} onChange={(event) => setDraft((current) => ({ ...current, accessRole: event.target.value as TenantAssignableRole }))}>
                            {TENANT_ASSIGNABLE_ROLES.map((role) => <option key={role} value={role}>{roleLabel(role, translate)}</option>)}
                        </select>
                    </div>
                    {draftNeedsRank && (
                        <div>
                            <label className="label" htmlFor="access-rank">{t('accessManagement.operationalRank', 'Personnel duty')}</label>
                            {ranks.length > 0 ? (
                                <select id="access-rank" className="input" required value={selectedRankId} onChange={(event) => setDraft((current) => ({ ...current, operationalRankId: event.target.value }))}>
                                    <option value="">{t('accessManagement.chooseRank', 'Choose a duty')}</option>
                                    {ranks.map((rank) => <option key={rank.id} value={rank.id}>{rank.name}</option>)}
                                </select>
                            ) : ranksQuery.isLoading ? (
                                <p role="status" className="text-sm text-n-muted">{t('common.loading', 'Loading...')}</p>
                            ) : ranksQuery.isError ? (
                                <p role="alert" className="text-sm text-n-crit">
                                    {t('accessManagement.ranksLoadError', 'Personnel duties could not be loaded.')}{' '}
                                    <button type="button" className="font-medium text-n-accent hover:underline" onClick={() => void ranksQuery.refetch()}>
                                        {t('common.retry', 'Retry')}
                                    </button>
                                </p>
                            ) : (
                                <p role="alert" className="text-sm text-n-crit">
                                    {t('accessManagement.noRanksDefined', 'No personnel duties exist yet. Managers and technicians need one.')}{' '}
                                    <Link to="/settings?tab=ranks" className="font-medium text-n-accent hover:underline">
                                        {t('accessManagement.createRank', 'Create a duty')}
                                    </Link>{' '}
                                    <Link to="/facilities?create=true" className="font-medium text-n-accent hover:underline">
                                        {t('accessManagement.addFacility', 'Add a facility')}
                                    </Link>
                                    <span className="mt-1 block text-n-muted">
                                        {t('accessManagement.noRanksHint', 'Adding a facility creates the default duties. A duty you create starts with nothing ticked: tick what the person needs, or they still cannot create work orders.')}
                                    </span>
                                </p>
                            )}
                        </div>
                    )}
                    <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
                        <PlanLimitLink error={createMutation.error} />
                        <button type="button" className="btn-secondary min-h-11" onClick={closeCreate}>{t('common.cancel', 'Cancel')}</button>
                        <button type="submit" className="btn-primary min-h-11" disabled={createMutation.isPending || rankMissing}>
                            {createMutation.isPending && <Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                            {t('accessManagement.create', 'Create user')}
                        </button>
                    </div>
                </form>
            </Modal>

            <Modal
                isOpen={reconciliationDraft !== null}
                onClose={closeReconciliation}
                title={reconciliationDraft?.decision === 'CANCELLED'
                    ? t('accessManagement.invitation.reconciliation.cancelTitle', {
                        defaultValue: 'Cancel ambiguous invitation attempt',
                    })
                    : t('accessManagement.invitation.reconciliation.retryTitle', {
                        defaultValue: 'Approve one invitation retry',
                    })}
                descriptionId="invitation-reconciliation-risk"
                size="lg"
            >
                {reconciliationDraft && (
                    <form className="space-y-4" onSubmit={submitReconciliation}>
                        <p id="invitation-reconciliation-risk" className="rounded-md border border-n-warn/40 bg-n-warn/10 p-3 text-sm text-n-text">
                            {reconciliationDraft.decision === 'CANCELLED'
                                ? t('accessManagement.invitation.reconciliation.cancelRisk', {
                                    defaultValue: 'Cancel only when you intend to close this ambiguous attempt without claiming it failed or was delivered.',
                                })
                                : t('accessManagement.invitation.reconciliation.retryRisk', {
                                    defaultValue: 'The recipient may already have received the invitation. Approving a retry can send a duplicate; verify provider or mailbox evidence first.',
                                })}
                        </p>
                        <div>
                            <label className="label" htmlFor="invitation-reconciliation-reason-code">
                                {t('accessManagement.invitation.reconciliation.reasonLabel', {
                                    defaultValue: 'Evidence basis',
                                })}
                            </label>
                            <select
                                id="invitation-reconciliation-reason-code"
                                className="input"
                                value={reconciliationDraft.reasonCode}
                                aria-describedby="invitation-reconciliation-reason-error"
                                aria-invalid={reconciliationReasonRequired}
                                disabled={reconciliationMutation.isPending}
                                onChange={(event) => {
                                    const reasonCode = event.currentTarget.value as TenantInvitationReconciliationReasonCode | '';
                                    setReconciliationReasonRequired(false);
                                    setReconciliationDraft((current) => current
                                        ? {
                                            ...current,
                                            reasonCode,
                                        }
                                        : current);
                                }}
                            >
                                <option value="">
                                    {t('accessManagement.invitation.reconciliation.reasonPlaceholder', {
                                        defaultValue: 'Select an evidence basis',
                                    })}
                                </option>
                                {RECONCILIATION_REASON_CODES[reconciliationDraft.decision].map((reasonCode) => {
                                    const presentation = RECONCILIATION_REASON_PRESENTATIONS[reasonCode];
                                    return (
                                        <option key={reasonCode} value={reasonCode}>
                                            {t(presentation.key, { defaultValue: presentation.fallback })}
                                        </option>
                                    );
                                })}
                            </select>
                            {reconciliationReasonRequired && (
                                <p id="invitation-reconciliation-reason-error" className="mt-1 text-xs text-n-crit" role="alert">
                                    {t('accessManagement.invitation.reconciliation.reasonRequired', {
                                        defaultValue: 'Select an evidence basis before continuing.',
                                    })}
                                </p>
                            )}
                        </div>
                        <div className="flex flex-wrap justify-end gap-3 pt-2">
                            <button
                                type="button"
                                className="btn-secondary min-h-11"
                                disabled={reconciliationMutation.isPending}
                                onClick={closeReconciliation}
                            >
                                {t('accessManagement.invitation.reconciliation.keepCurrent', {
                                    defaultValue: 'Keep current state',
                                })}
                            </button>
                            <button
                                type="submit"
                                className={reconciliationDraft.decision === 'CANCELLED' ? 'btn-danger min-h-11' : 'btn-primary min-h-11'}
                                disabled={reconciliationMutation.isPending}
                            >
                                {reconciliationMutation.isPending && (
                                    <Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden="true" />
                                )}
                                {reconciliationDraft.decision === 'CANCELLED'
                                    ? t('accessManagement.invitation.reconciliation.cancelAction', {
                                        defaultValue: 'Cancel this attempt',
                                    })
                                    : t('accessManagement.invitation.reconciliation.retryAction', {
                                        defaultValue: 'Approve one retry',
                                    })}
                            </button>
                        </div>
                    </form>
                )}
            </Modal>
        </div>
    );
}

export default function AccessManagement() {
    const user = useAuthStore((state) => state.user);
    if (!isTenantAdmin(user)) return <Navigate to="/" replace />;
    return <AccessManagementContent />;
}
