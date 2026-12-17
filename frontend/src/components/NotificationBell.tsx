import { useState, useRef, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useNavigate } from 'react-router-dom';
import { notificationsAPI, procurementInboxAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useCapabilities } from '../hooks/useCapabilities';
import { useAuthStore } from '../store/authStore';
import { Bell, Check, Checks as CheckCheck, Trash, Warning as AlertTriangle, Clock, CheckCircle, XCircle, Info } from '@phosphor-icons/react';
import { formatDistanceToNow } from 'date-fns';
import { getDateLocale } from '../lib/dateLocale';
import { safeNavigationPath } from '../lib/safeNavigation';
import { formatDate, formatNumber } from '../lib/format';
import { resolveSurveyTypeLabel } from '../lib/surveyLabels';

export { safeNavigationPath as safeNotificationPath } from '../lib/safeNavigation';

type NotificationFilter = 'ALL' | 'UNREAD' | 'CRITICAL';

/**
 * The bell is also rendered by a small pre-router mobile shell test. Keep the
 * notification surface usable there while still using router navigation in
 * the real application shell.
 */
function useSafeNavigate(): (path: string) => void {
    try {
        return useNavigate();
    } catch {
        return (path: string) => {
            window.history.pushState({}, '', path);
            window.dispatchEvent(new PopStateEvent('popstate'));
        };
    }
}

const CRITICAL_TYPES = new Set([
    'MAINTENANCE_OVERDUE',
    'RUNNING_HOURS_OVERDUE',
    'WORK_ORDER_OVERDUE',
    'CERTIFICATE_EXPIRED',
    'SURVEY_OVERDUE'
]);

const NOTIFICATION_ICONS: Record<string, typeof Bell> = {
    MAINTENANCE_DUE: Clock,
    MAINTENANCE_OVERDUE: AlertTriangle,
    CERTIFICATE_EXPIRING: Clock,
    CERTIFICATE_EXPIRED: AlertTriangle,
    SURVEY_DUE: Clock,
    SURVEY_OVERDUE: AlertTriangle,
    MAINTENANCE_APPROVED: CheckCircle,
    MAINTENANCE_REJECTED: XCircle,
    RUNNING_HOURS_DUE: Clock,
    RUNNING_HOURS_OVERDUE: AlertTriangle,
    WORK_ORDER_ASSIGNED: Clock,
    WORK_ORDER_COMPLETED: CheckCircle,
    WORK_ORDER_OVERDUE: AlertTriangle,
    MATERIAL_REQUEST_SUBMITTED: Clock,
    MATERIAL_REQUEST_APPROVED: CheckCircle,
    MATERIAL_REQUEST_REJECTED: XCircle,
    PURCHASE_ORDER_APPROVAL_REQUIRED: Clock,
    PURCHASE_ORDER_APPROVED: CheckCircle,
    PURCHASE_ORDER_REJECTED: XCircle,
    PURCHASE_ORDER_PARTIALLY_RECEIVED: Clock,
    PURCHASE_ORDER_RECEIVED: CheckCircle,
    SYSTEM_ALERT: Info
};

/* Severity: icon color + left-bar color */
const SEVERITY: Record<string, { icon: string; bar: string; dot: string }> = {
    MAINTENANCE_DUE:        { icon: 'text-n-warn',  bar: 'bg-n-warn',  dot: 'bg-n-warn' },
    MAINTENANCE_OVERDUE:    { icon: 'text-n-crit',  bar: 'bg-n-crit',  dot: 'bg-n-crit' },
    CERTIFICATE_EXPIRING:   { icon: 'text-n-warn',  bar: 'bg-n-warn',  dot: 'bg-n-warn' },
    CERTIFICATE_EXPIRED:    { icon: 'text-n-crit',  bar: 'bg-n-crit',  dot: 'bg-n-crit' },
    SURVEY_DUE:             { icon: 'text-n-warn',  bar: 'bg-n-warn',  dot: 'bg-n-warn' },
    SURVEY_OVERDUE:         { icon: 'text-n-crit',  bar: 'bg-n-crit',  dot: 'bg-n-crit' },
    MAINTENANCE_APPROVED:   { icon: 'text-n-ok',    bar: 'bg-n-ok',    dot: 'bg-n-ok' },
    MAINTENANCE_REJECTED:   { icon: 'text-n-crit',  bar: 'bg-n-crit',  dot: 'bg-n-crit' },
    RUNNING_HOURS_DUE:      { icon: 'text-n-warn',  bar: 'bg-n-warn',  dot: 'bg-n-warn' },
    RUNNING_HOURS_OVERDUE:  { icon: 'text-n-crit',  bar: 'bg-n-crit',  dot: 'bg-n-crit' },
    WORK_ORDER_ASSIGNED:    { icon: 'text-n-accent', bar: 'bg-n-accent', dot: 'bg-n-accent' },
    WORK_ORDER_COMPLETED:   { icon: 'text-n-ok',    bar: 'bg-n-ok',    dot: 'bg-n-ok' },
    WORK_ORDER_OVERDUE:     { icon: 'text-n-crit',  bar: 'bg-n-crit',  dot: 'bg-n-crit' },
    MATERIAL_REQUEST_SUBMITTED: { icon: 'text-n-warn', bar: 'bg-n-warn', dot: 'bg-n-warn' },
    MATERIAL_REQUEST_APPROVED: { icon: 'text-n-ok', bar: 'bg-n-ok', dot: 'bg-n-ok' },
    MATERIAL_REQUEST_REJECTED: { icon: 'text-n-crit', bar: 'bg-n-crit', dot: 'bg-n-crit' },
    PURCHASE_ORDER_APPROVAL_REQUIRED: { icon: 'text-n-warn', bar: 'bg-n-warn', dot: 'bg-n-warn' },
    PURCHASE_ORDER_APPROVED: { icon: 'text-n-ok', bar: 'bg-n-ok', dot: 'bg-n-ok' },
    PURCHASE_ORDER_REJECTED: { icon: 'text-n-crit', bar: 'bg-n-crit', dot: 'bg-n-crit' },
    PURCHASE_ORDER_PARTIALLY_RECEIVED: { icon: 'text-n-warn', bar: 'bg-n-warn', dot: 'bg-n-warn' },
    PURCHASE_ORDER_RECEIVED: { icon: 'text-n-ok', bar: 'bg-n-ok', dot: 'bg-n-ok' },
    SYSTEM_ALERT:           { icon: 'text-n-accent', bar: 'bg-n-accent', dot: 'bg-n-accent' },
};
const DEFAULT_SEVERITY = { icon: 'text-n-muted', bar: 'bg-n-muted', dot: 'bg-n-muted' };

/** Only these translation subtrees may be named by a stored notification. */
const NOTIFICATION_KEY_PREFIXES = ['notifications.reminders.', 'notifications.events.'];

/**
 * The server stores English text. Reminders and the common events also carry a translation
 * key and its values, so they are shown in the reader's language; anything else keeps the
 * stored text. A key without a `.message` keeps the stored message (it holds only names).
 */
function notificationText(
    notification: { title: string; message: string; metadata?: unknown },
    t: TFunction,
    exists: (key: string) => boolean,
): { title: string; message: string } {
    const metadata = notification.metadata && typeof notification.metadata === 'object'
        ? notification.metadata as { i18nKey?: unknown; i18nParams?: unknown }
        : {};
    const key = metadata.i18nKey;
    if (
        typeof key !== 'string'
        || !NOTIFICATION_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))
        || !exists(`${key}.title`)
    ) {
        return { title: notification.title, message: notification.message };
    }
    const params = (metadata.i18nParams && typeof metadata.i18nParams === 'object' ? metadata.i18nParams : {}) as Record<string, unknown>;
    // Names stay text, numbers use the reader's number format; anything else is dropped.
    const textParams = Object.fromEntries(Object.entries(params).flatMap(([name, value]) => (
        typeof value === 'string' ? [[name, value]]
            : typeof value === 'number' && Number.isFinite(value) ? [[name, formatNumber(value)]]
                : []
    )));
    const values = {
        ...textParams,
        date: formatDate(typeof params.date === 'string' ? params.date : null),
        // A survey without its own description is named by its type, in the reader's language.
        ...(params.surveyType && params.name === params.surveyType ? { name: resolveSurveyTypeLabel(params.surveyType, t) } : {}),
    };
    const title = t(`${key}.title`, values);
    const message = exists(`${key}.message`) ? t(`${key}.message`, values) : notification.message;
    // A value the row did not store (or a dropped non-text one) would leave "{{name}}" on screen.
    if (/\{\{\s*[\w.]+\s*\}\}/.test(`${title}\n${message}`)) {
        return { title: notification.title, message: notification.message };
    }
    return { title, message };
}

export default function NotificationBell() {
    const { t, i18n } = useTranslation();
    const [isOpen, setIsOpen] = useState(false);
    const [filter, setFilter] = useState<NotificationFilter>('ALL');
    const dropdownRef = useRef<HTMLDivElement>(null);
    const buttonRef = useRef<HTMLButtonElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    // A3 (v7.4): panel is portaled to <body> with fixed positioning so it can
    // never be clipped by header overflow / stacking contexts.
    const [panelPos, setPanelPos] = useState<{ top: number; right: number }>({ top: 64, right: 16 });
    const queryClient = useQueryClient();
    const navigate = useSafeNavigate();
    const { can, authzEpoch } = useCapabilities(null);
    const actorId = useAuthStore((state) => state.user?.id ?? null);

    const updatePanelPos = useCallback(() => {
        const rect = buttonRef.current?.getBoundingClientRect();
        if (!rect) return;
        setPanelPos({
            top: rect.bottom + 8,
            right: Math.max(8, window.innerWidth - rect.right),
        });
    }, []);

    const togglePanel = useCallback(() => {
        setIsOpen(prev => {
            if (!prev) updatePanelPos();
            return !prev;
        });
    }, [updatePanelPos]);

    const { data: unreadData } = useQuery({
        queryKey: queryKeys.notifications.unreadCount(),
        queryFn: () => notificationsAPI.getUnreadCount(),
        refetchInterval: 30000
    });

    const { data: approvalData } = useQuery({
        // Keep the count cache principal/authorization scoped. The endpoint
        // itself is safe for every role, so fetching it as soon as an
        // authenticated actor exists avoids a capability-hydration race where
        // opening the bell could permanently render an empty panel.
        queryKey: queryKeys.procurementInbox.count(undefined, actorId, authzEpoch),
        queryFn: () => procurementInboxAPI.count(),
        enabled: Boolean(actorId),
        refetchInterval: 30000,
    });

    const { data: notificationsData, isLoading } = useQuery({
        queryKey: queryKeys.notifications.all(filter),
        queryFn: () => notificationsAPI.getAll({
            limit: filter === 'CRITICAL' ? 50 : 15,
            unreadOnly: filter === 'UNREAD' ? 'true' : undefined
        }),
        enabled: isOpen,
        refetchInterval: isOpen ? 15000 : false
    });

    const markReadMutation = useMutation({
        mutationFn: (id: string) => notificationsAPI.markAsRead(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all() });
            queryClient.invalidateQueries({ queryKey: queryKeys.notifications.unreadCount() });
        }
    });

    const markAllReadMutation = useMutation({
        mutationFn: () => notificationsAPI.markAllRead(),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all() });
            queryClient.invalidateQueries({ queryKey: queryKeys.notifications.unreadCount() });
        }
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => notificationsAPI.delete(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all() });
            queryClient.invalidateQueries({ queryKey: queryKeys.notifications.unreadCount() });
        }
    });

    useEffect(() => {
        if (!isOpen) return;
        const handleClickOutside = (e: MouseEvent) => {
            const target = e.target as Node;
            if (panelRef.current?.contains(target)) return;
            if (buttonRef.current?.contains(target)) return;
            setIsOpen(false);
        };
        const handleKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setIsOpen(false);
        };
        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('keydown', handleKey);
        window.addEventListener('resize', updatePanelPos);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleKey);
            window.removeEventListener('resize', updatePanelPos);
        };
    }, [isOpen, updatePanelPos]);

    const unreadCount = unreadData?.data?.count || 0;
    const rawNotifications = notificationsData?.data || [];
    const notifications = filter === 'CRITICAL'
        ? rawNotifications.filter((item: any) => CRITICAL_TYPES.has(item.type))
        : rawNotifications;
    const pendingApprovalCount = can('procurement.approve')
        ? approvalData?.data?.count || 0
        : 0;

    const openNotification = (notification: any) => {
        const metadataActionUrl = notification?.metadata && typeof notification.metadata === 'object'
            ? notification.metadata.actionUrl
            : undefined;
        const path = safeNavigationPath(notification?.actionUrl ?? metadataActionUrl);
        const finish = (authorizedPath: string | null) => {
            setIsOpen(false);
            if (authorizedPath) navigate(authorizedPath);
        };

        void (async () => {
            let authorizedPath: string | null = null;
            if (path) {
                try {
                    const authorization = await notificationsAPI.authorizeAction(notification.id);
                    authorizedPath = safeNavigationPath(authorization?.data?.actionUrl);
                } catch {
                    // A stale notification remains readable, but revoked role,
                    // facility, or target access must fail closed for navigation.
                }
            }

            if (!notification.isRead) {
                markReadMutation.mutate(notification.id, { onSettled: () => finish(authorizedPath) });
            } else {
                finish(authorizedPath);
            }
        })();
    };

    return (
        <div className="relative" ref={dropdownRef}>
            {/* Bell button */}
            <button
                ref={buttonRef}
                onClick={togglePanel}
                // Keep the landmark name stable while the unread-count query
                // resolves. A count-only label (for example, "3 Unread")
                // makes the control disappear from semantic queries and loses
                // the focus target after Escape closes the portaled dialog.
                aria-label={unreadCount > 0
                    ? `${t('notifications.title')} — ${unreadCount} ${t('notifications.unread')}`
                    : t('notifications.title')}
                aria-expanded={isOpen}
                aria-haspopup="dialog"
                className="relative min-h-11 min-w-11 rounded-lg p-2 text-n-muted transition-colors duration-200 hover:bg-n-panel-alt hover:text-n-text-sub"
            >
                <Bell className="w-5 h-5" />
                {unreadCount > 0 && (
                    <span className="absolute -top-0.5 -right-0.5 w-4.5 h-4.5 min-w-[18px] min-h-[18px] bg-n-crit text-[rgb(var(--n-on-crit))] text-[9px] font-bold rounded-full flex items-center justify-center shadow-sm">
                        {unreadCount > 9 ? '\u0039\u002b' : unreadCount}
                    </span>
                )}
                {pendingApprovalCount > 0 && (
                    <span
                        className="absolute -bottom-1 -right-1 min-w-[16px] min-h-[16px] rounded-full bg-n-warn px-1 text-[9px] font-bold text-[rgb(var(--n-on-warn))]"
                        title={`${pendingApprovalCount} ${t('notifications.title')}`}
                    >
                        {pendingApprovalCount > 9 ? '\u0039\u002b' : pendingApprovalCount}
                    </span>
                )}
            </button>

            {isOpen && createPortal(
                <div
                    ref={panelRef}
                    role="dialog"
                    aria-label={t('notifications.title')}
                    className="fixed w-[400px] max-w-[calc(100vw-16px)] max-h-[500px] rounded-xl overflow-hidden z-[120] animate-slide-up flex flex-col"
                    style={{
                        top: panelPos.top,
                        right: panelPos.right,
                        background: 'rgb(var(--n-panel))',
                        boxShadow: 'var(--n-shadow-dropdown)',
                        border: '1px solid rgba(230,238,245,0.08)',
                    }}
                >
                    {/* ── Panel Header ── */}
                    <div className="flex items-center justify-between px-4 py-3.5 flex-shrink-0"
                         style={{ borderBottom: '1px solid rgba(230,238,245,0.06)' }}>
                        <div className="flex items-center gap-2.5">
                            <h3 className="font-semibold text-n-text text-sm tracking-tight">{t('notifications.title')}</h3>
                            {unreadCount > 0 && (
                                <span className="text-[11px] bg-n-crit/15 text-n-crit px-2 py-0.5 rounded-full font-semibold leading-none">
                                    {unreadCount}
                                </span>
                            )}
                        </div>
                        {unreadCount > 0 && (
                            <button
                                onClick={() => markAllReadMutation.mutate()}
                                className="flex items-center gap-1.5 text-xs text-n-muted hover:text-n-text-sub font-medium transition-colors duration-200 px-2 py-1 rounded-lg hover:bg-n-panel-alt"
                            >
                                <CheckCheck className="w-3.5 h-3.5" />
                                {t('notifications.markAllRead')}
                            </button>
                        )}
                    </div>

                    {pendingApprovalCount > 0 && can('procurement.approve') && (
                        <button
                            type="button"
                            className="flex min-h-11 w-full items-center justify-between border-b border-n-border/20 bg-n-warn/10 px-4 py-3 text-left text-sm"
                            onClick={() => { setIsOpen(false); navigate('/material-requests?view=pending-approvals'); }}
                        >
                            <span className="font-medium text-n-text">{t('procurement.pendingApprovals', 'Pending approvals')}</span>
                            <span className="rounded-full bg-n-warn/20 px-2 py-1 text-xs font-semibold text-n-warn">{pendingApprovalCount}</span>
                        </button>
                    )}

                    {/* ── Pill Tabs ── */}
                    <div className="flex items-center gap-1.5 px-4 py-2.5 flex-shrink-0"
                         style={{ borderBottom: '1px solid rgba(230,238,245,0.05)' }}>
                        <PillTab active={filter === 'ALL'} label={t('notifications.all')} onClick={() => setFilter('ALL')} />
                        <PillTab active={filter === 'UNREAD'} label={t('notifications.unread')} badge={unreadCount > 0 ? unreadCount : undefined} onClick={() => setFilter('UNREAD')} />
                        <PillTab active={filter === 'CRITICAL'} label={t('notifications.critical')} onClick={() => setFilter('CRITICAL')} />
                    </div>

                    {/* ── Notification List ── */}
                    <div className="overflow-y-auto flex-1" aria-live="polite" role="list">
                        {isLoading ? (
                            <div className="p-8 text-center text-sm text-n-muted">{t('common.loading')}</div>
                        ) : notifications.length === 0 ? (
                            <div className="p-10 text-center">
                                <div className="w-10 h-10 mx-auto rounded-full flex items-center justify-center mb-3"
                                     style={{ background: 'rgba(127,147,166,0.08)' }}>
                                    <Bell className="w-5 h-5 text-n-muted opacity-40" />
                                </div>
                                <p className="text-sm text-n-muted">{t('notifications.noNotifications')}</p>
                            </div>
                        ) : (
                            notifications.map((notif: any, idx: number) => {
                                const IconComponent = NOTIFICATION_ICONS[notif.type] || Bell;
                                const sev = SEVERITY[notif.type] || DEFAULT_SEVERITY;
                                const isLast = idx === notifications.length - 1;
                                const text = notificationText(notif, t, (key) => i18n.exists(key));

                                return (
                                    <div
                                        key={notif.id}
                                        role="listitem"
                                        data-notification-id={notif.id}
                                        className={`group relative flex gap-0 transition-colors duration-180 ${!notif.isRead ? '' : ''}`}
                                        style={{
                                            background: !notif.isRead ? 'rgb(var(--n-accent) / 0.05)' : 'transparent',
                                            borderBottom: isLast ? 'none' : '1px solid rgba(230,238,245,0.05)',
                                        }}
                                        onMouseEnter={e => (e.currentTarget.style.background = 'rgb(var(--n-panel-alt))')}
                                        onMouseLeave={e => (e.currentTarget.style.background = !notif.isRead ? 'rgb(var(--n-accent) / 0.05)' : 'transparent')}
                                    >
                                        {/* Severity left bar */}
                                        <div className={`w-[3px] flex-shrink-0 rounded-r-full my-2.5 ml-1 ${sev.bar} opacity-70`} />

                                        {/* Icon */}
                                        <div className="flex-shrink-0 pt-3 pl-3">
                                            <div className={`w-7 h-7 rounded-lg flex items-center justify-center ${sev.icon}`}
                                                 style={{ background: 'rgba(127,147,166,0.08)' }}>
                                                <IconComponent className="w-3.5 h-3.5" />
                                            </div>
                                        </div>

                                        {/* Content */}
                                        <button type="button" className="min-w-0 flex-1 px-3 py-3 text-left" onClick={() => openNotification(notif)}>
                                            <p className={`text-sm leading-snug ${!notif.isRead ? 'font-semibold text-n-text' : 'font-medium text-n-text-sub'}`}>
                                                {text.title}
                                            </p>
                                            <p className="text-xs text-n-muted mt-0.5 line-clamp-2 leading-relaxed">
                                                {text.message}
                                            </p>
                                            <p className="text-[11px] mt-1.5 text-n-muted">
                                                {formatDistanceToNow(new Date(notif.createdAt), { addSuffix: true, locale: getDateLocale() })}
                                            </p>
                                        </button>

                                        {/* Actions — appear on hover */}
                                        <div className="flex flex-shrink-0 items-center gap-0.5 pr-2 opacity-0 transition-opacity duration-180 group-hover:opacity-100 focus-within:opacity-100">
                                            {!notif.isRead && (
                                                <button
                                                    onClick={(e) => { e.stopPropagation(); markReadMutation.mutate(notif.id); }}
                                                    className="min-h-11 min-w-11 rounded-lg p-2 text-n-muted transition-colors duration-180 hover:bg-n-panel hover:text-n-ok"
                                                    aria-label={t('notifications.markAsRead')}
                                                >
                                                    <Check className="w-3.5 h-3.5" />
                                                </button>
                                            )}
                                            <button
                                                onClick={(e) => { e.stopPropagation(); deleteMutation.mutate(notif.id); }}
                                                className="min-h-11 min-w-11 rounded-lg p-2 text-n-muted transition-colors duration-180 hover:bg-n-panel hover:text-n-crit"
                                                aria-label={t('notifications.deleteNotification')}
                                            >
                                                <Trash className="w-3.5 h-3.5" />
                                            </button>
                                        </div>

                                        {/* Unread dot */}
                                        {!notif.isRead && (
                                            <div className="absolute top-3.5 right-2">
                                                <span className={`w-1.5 h-1.5 rounded-full block ${sev.dot}`} style={{ opacity: 0.7 }} />
                                            </div>
                                        )}
                                    </div>
                                );
                            })
                        )}
                    </div>
                </div>,
                document.body
            )}
        </div>
    );
}

function PillTab({
    active,
    label,
    badge,
    onClick,
}: {
    active: boolean;
    label: string;
    badge?: number;
    onClick: () => void;
}) {
    return (
        <button
            onClick={onClick}
            className="flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium transition-all duration-180"
            style={active ? {
                background: 'rgb(var(--n-accent) / 0.18)',
                color: 'rgb(var(--n-accent))',
            } : {
                background: 'rgba(127,147,166,0.08)',
                color: 'rgb(var(--n-muted))',
            }}
        >
            {label}
            {badge !== undefined && badge > 0 && (
                <span className="text-[9px] font-bold bg-n-crit text-[rgb(var(--n-on-crit))] px-1 py-0.5 rounded-full leading-none">
                    {badge > 9 ? '\u0039\u002b' : badge}
                </span>
            )}
        </button>
    );
}
