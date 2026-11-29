import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ArrowClockwise, ChatCircleText, CheckCircle, PaperPlaneTilt } from '@phosphor-icons/react';
import { ADMIN_FEEDBACK_STATUSES, adminErrorMessage, adminSupportAPI, analyticsAPI, type AdminFeedbackStatus } from '../../services/adminApi';
import { useAdminCan, useAdminStore } from '../../store/adminStore';
import AdminScopeSelector from '../../components/admin/AdminScopeSelector';
import { Button } from '../../components/ui/button';

const THREAD_STATUSES = ['OPEN', 'WAITING_FOR_USER', 'CLOSED'] as const;
const FEEDBACK_PAGE_SIZE = 25;
const DESCRIPTION_PREVIEW = 600;

// Tenant-written text is rendered only as React text nodes (never HTML), and long values are cut.
function preview(value: string, max: number): string {
    return value.length > max ? `${value.slice(0, max)}…` : value;
}

function LoadFailed({ message, onRetry, retryLabel }: { message: string; onRetry: () => void; retryLabel: string }) {
    return <div className="flex items-center justify-between gap-4 p-5 text-sm text-n-crit" role="alert"><span>{message}</span><Button variant="outline" size="sm" leftIcon={<ArrowClockwise size={15} aria-hidden="true" />} onClick={onRetry}>{retryLabel}</Button></div>;
}

function Threads({ companyId }: { companyId: string }) {
    const { t } = useTranslation();
    const client = useQueryClient();
    const canReply = useAdminCan('support.reply');
    const [params, setParams] = useSearchParams();
    // A feedback state in the URL (e.g. from a landing tile) is not a thread state; ignore it.
    const status = (THREAD_STATUSES as readonly string[]).includes(params.get('status') ?? '') ? params.get('status')! : '';
    const [selectedId, setSelectedId] = useState('');
    const [reply, setReply] = useState('');
    const [page, setPage] = useState(1);
    const threads = useQuery({ queryKey: ['admin', 'support', companyId, status, page], queryFn: () => adminSupportAPI.list({ ...(companyId ? { companyId } : {}), ...(status ? { status } : {}), ...(page > 1 ? { page } : {}) }) });
    const selected = useQuery({ queryKey: ['admin', 'support', 'thread', selectedId], queryFn: () => adminSupportAPI.get(selectedId), enabled: Boolean(selectedId) });
    const refresh = () => { void client.invalidateQueries({ queryKey: ['admin', 'support'] }); void client.invalidateQueries({ queryKey: ['admin', 'support-summary'] }); };
    // Opening a thread marks its tenant messages read on the server; refresh the unread badges.
    useEffect(() => {
        if (!selected.data) return;
        void client.invalidateQueries({ queryKey: ['admin', 'support', companyId, status, page] });
        void client.invalidateQueries({ queryKey: ['admin', 'support-summary'] });
    }, [client, companyId, page, selected.data, status]);
    const send = useMutation({ mutationFn: () => adminSupportAPI.reply(selectedId, reply), onSuccess: () => { setReply(''); refresh(); } });
    const setThreadStatus = useMutation({ mutationFn: (next: string) => adminSupportAPI.updateStatus(selectedId, next), onSuccess: refresh });
    const changeStatusFilter = (value: string) => { const next = new URLSearchParams(params); if (value) next.set('status', value); else next.delete('status'); setParams(next); setSelectedId(''); setPage(1); };
    const mutationError = send.error || setThreadStatus.error;
    const thread = selected.data;
    const items = threads.data?.threads ?? [];

    return (
        <div className="grid gap-6 lg:grid-cols-[340px_1fr]">
            <section className="card overflow-hidden">
                <div className="border-b border-n-border p-4">
                    <label className="label" htmlFor="support-status-filter">{t('common.status')}</label>
                    <select id="support-status-filter" className="select mt-2 w-full" value={status} onChange={(event) => changeStatusFilter(event.target.value)}>
                        <option value="">{t('common.all')}</option>
                        {THREAD_STATUSES.map((value) => <option key={value} value={value}>{t(`admin.inbox.threadStatus.${value}`)}</option>)}
                    </select>
                </div>
                {threads.isLoading && <p className="p-5 text-sm text-n-muted">{t('common.loading')}</p>}
                {threads.isError && <LoadFailed message={t('admin.inbox.loadFailed')} onRetry={() => void threads.refetch()} retryLabel={t('common.retry')} />}
                {!threads.isLoading && !threads.isError && !items.length && <p className="p-5 text-sm text-n-muted">{t('feedback.support.noInbox')}</p>}
                <div className="divide-y divide-n-border">
                    {items.map((item) => {
                        const unread = item._count?.messages ?? 0;
                        return (
                            <button type="button" key={item.id} onClick={() => setSelectedId(item.id)} className={`block w-full px-5 py-4 text-left ${selectedId === item.id ? 'bg-n-accent/10' : ''}`}>
                                <div className="flex items-start justify-between gap-3">
                                    <p className={`truncate text-sm text-n-text ${unread ? 'font-semibold' : 'font-medium'}`}>{item.subject}</p>
                                    <span className="badge border border-n-border text-[10px]">{t(`admin.inbox.threadStatus.${item.status}`)}</span>
                                </div>
                                <p className="mt-1 truncate text-xs text-n-muted">{item.company.name} · {item.createdByUser.name}</p>
                                <div className="mt-1 flex items-center justify-between gap-3 text-[11px] text-n-muted">
                                    <time dateTime={item.lastMessageAt}>{new Date(item.lastMessageAt).toLocaleString()}</time>
                                    {unread > 0 && <span className="badge badge-warning">{t('admin.inbox.unread', { count: unread })}</span>}
                                </div>
                            </button>
                        );
                    })}
                </div>
                {(page > 1 || threads.data?.hasMore) && (
                    <div className="flex items-center justify-between gap-3 border-t border-n-border p-4 text-xs text-n-muted">
                        <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t('common.previous')}</Button>
                        <span>{page}</span>
                        <Button variant="outline" size="sm" disabled={!threads.data?.hasMore} onClick={() => setPage(page + 1)}>{t('common.next')}</Button>
                    </div>
                )}
            </section>
            <section className="card min-h-[480px] overflow-hidden">
                {selected.isError && <LoadFailed message={t('admin.inbox.loadFailed')} onRetry={() => void selected.refetch()} retryLabel={t('common.retry')} />}
                {thread ? (
                    <>
                        <div className="flex flex-col gap-3 border-b border-n-border px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
                            <div className="min-w-0">
                                <h2 className="break-words text-sm font-semibold text-n-text">{thread.subject}</h2>
                                <p className="mt-1 break-words text-xs text-n-muted">{thread.company.name} · {thread.createdByUser.name} · {thread.createdByUser.email}</p>
                            </div>
                            {canReply && (thread.status === 'CLOSED'
                                ? <Button variant="outline" size="sm" loading={setThreadStatus.isPending} onClick={() => setThreadStatus.mutate('OPEN')}>{t('admin.inbox.reopen')}</Button>
                                : <Button variant="outline" size="sm" loading={setThreadStatus.isPending} leftIcon={<CheckCircle size={15} aria-hidden="true" />} onClick={() => setThreadStatus.mutate('CLOSED')}>{t('admin.inbox.markHandled')}</Button>)}
                        </div>
                        <div className="space-y-4 p-5">
                            {thread.messages.map((message: { id: string; body: string; createdAt: string; senderAdminId: string | null }) => (
                                <div key={message.id} className={`max-w-[85%] rounded-card border p-3 text-sm ${message.senderAdminId ? 'ml-auto border-n-accent/25 bg-n-accent/10' : 'border-n-border bg-n-surface'}`}>
                                    <p className="whitespace-pre-wrap break-words text-n-text-sub">{message.body}</p>
                                    <time className="mt-2 block text-[11px] text-n-muted">{new Date(message.createdAt).toLocaleString()}</time>
                                </div>
                            ))}
                            {mutationError && <p className="text-sm text-n-crit" role="alert">{adminErrorMessage(mutationError, t, t('common.operationFailed'))}</p>}
                            {canReply && thread.status !== 'CLOSED' && (
                                <div className="flex gap-2">
                                    <textarea className="textarea min-h-20 flex-1" value={reply} onChange={(event) => setReply(event.target.value)} placeholder={t('feedback.support.replyPlaceholder')} aria-label={t('feedback.support.reply')} />
                                    <Button disabled={!reply.trim() || send.isPending} loading={send.isPending} onClick={() => send.mutate()} leftIcon={<PaperPlaneTilt size={15} aria-hidden="true" />}>{t('feedback.support.reply')}</Button>
                                </div>
                            )}
                        </div>
                    </>
                ) : !selected.isError && (
                    <div className="flex min-h-[480px] flex-col items-center justify-center p-6 text-center text-sm text-n-muted"><ChatCircleText size={32} className="mb-3 text-n-accent" aria-hidden="true" />{t('feedback.support.selectThread')}</div>
                )}
            </section>
        </div>
    );
}

function Feedback({ companyId }: { companyId: string }) {
    const { t } = useTranslation();
    const client = useQueryClient();
    const canChange = useAdminCan('support.reply');
    const [params, setParams] = useSearchParams();
    const status = (ADMIN_FEEDBACK_STATUSES as readonly string[]).includes(params.get('status') ?? '') ? params.get('status') as AdminFeedbackStatus : '';
    const [page, setPage] = useState(1);
    const feedback = useQuery({ queryKey: ['admin', 'feedback', companyId, status, page], queryFn: () => analyticsAPI.getFeedback(page, FEEDBACK_PAGE_SIZE, { ...(companyId ? { companyId } : {}), ...(status ? { status } : {}) }) });
    const change = useMutation({ mutationFn: ({ id, next }: { id: string; next: AdminFeedbackStatus }) => adminSupportAPI.updateFeedbackStatus(id, next), onSuccess: () => { void client.invalidateQueries({ queryKey: ['admin', 'feedback'] }); void client.invalidateQueries({ queryKey: ['admin', 'support-summary'] }); } });
    const changeStatusFilter = (value: string) => { const next = new URLSearchParams(params); if (value) next.set('status', value); else next.delete('status'); setParams(next); setPage(1); };
    const items = feedback.data?.feedbacks ?? [];
    const totalPages = feedback.data?.totalPages ?? 1;

    return (
        <section className="card overflow-hidden">
            <div className="border-b border-n-border p-4 sm:max-w-xs">
                <label className="label" htmlFor="feedback-status-filter">{t('common.status')}</label>
                <select id="feedback-status-filter" className="select mt-2 w-full" value={status} onChange={(event) => changeStatusFilter(event.target.value)}>
                    <option value="">{t('common.all')}</option>
                    {ADMIN_FEEDBACK_STATUSES.map((value) => <option key={value} value={value}>{t(`admin.inbox.feedbackStatus.${value}`)}</option>)}
                </select>
            </div>
            {feedback.isLoading && <p className="p-5 text-sm text-n-muted">{t('common.loading')}</p>}
            {feedback.isError && <LoadFailed message={t('admin.inbox.loadFailed')} onRetry={() => void feedback.refetch()} retryLabel={t('common.retry')} />}
            {change.error && <p className="px-5 pt-4 text-sm text-n-crit" role="alert">{adminErrorMessage(change.error, t, t('common.operationFailed'))}</p>}
            {!feedback.isLoading && !feedback.isError && !items.length && <p className="p-5 text-sm text-n-muted">{t('admin.inbox.noFeedback')}</p>}
            <ul className="divide-y divide-n-border">
                {items.map((item) => (
                    <li key={item.id} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                                <span className="badge border border-n-border text-[10px]">{t(`feedback.type.${item.type}`)}</span>
                                <p className={`break-words text-sm text-n-text ${item.status === 'NEW' ? 'font-semibold' : 'font-medium'}`}>{item.title}</p>
                            </div>
                            <p className="mt-2 whitespace-pre-wrap break-words text-sm text-n-text-sub">{preview(item.description, DESCRIPTION_PREVIEW)}</p>
                            <p className="mt-2 text-xs text-n-muted">{item.company?.name ?? '—'} · {item.user?.name ?? '—'} · <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time></p>
                        </div>
                        {canChange ? (
                            <select className="select w-full shrink-0 sm:w-44" aria-label={t('common.status')} value={item.status} disabled={change.isPending} onChange={(event) => change.mutate({ id: item.id, next: event.target.value as AdminFeedbackStatus })}>
                                {ADMIN_FEEDBACK_STATUSES.map((value) => <option key={value} value={value}>{t(`admin.inbox.feedbackStatus.${value}`)}</option>)}
                            </select>
                        ) : <span className="badge border border-n-border text-[10px]">{t(`admin.inbox.feedbackStatus.${item.status}`)}</span>}
                    </li>
                ))}
            </ul>
            {totalPages > 1 && (
                <div className="flex items-center justify-between gap-3 border-t border-n-border p-4 text-xs text-n-muted">
                    <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t('common.previous')}</Button>
                    <span>{page} / {totalPages}</span>
                    <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>{t('common.next')}</Button>
                </div>
            )}
        </section>
    );
}

export default function AdminSupport() {
    const { t } = useTranslation();
    const [params, setParams] = useSearchParams();
    const [companyId, setCompanyId] = useState('');
    // Feedback has no assignment, so the assignment-scoped support role sees threads only (the API agrees).
    const canSeeFeedback = useAdminStore((state) => state.adminUser?.role !== 'PLATFORM_SUPPORT');
    const tab = canSeeFeedback && params.get('tab') === 'feedback' ? 'feedback' : 'threads';
    const selectTab = (next: 'threads' | 'feedback') => { const updated = new URLSearchParams(); if (next === 'feedback') updated.set('tab', 'feedback'); setParams(updated); };

    return (
        <div className="space-y-6">
            <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
                <div><p className="nav-section mb-2">{t('nav.operations')}</p><h1 className="text-2xl font-semibold text-n-text">{t('feedback.support.inbox')}</h1></div>
                <div className="w-full md:w-72"><AdminScopeSelector companyId={companyId} onCompanyChange={setCompanyId} /></div>
            </header>
            {canSeeFeedback && (
                <div className="flex rounded-btn border border-n-border bg-n-panel p-1 sm:w-fit" role="group" aria-label={t('feedback.support.inbox')}>
                    <Button type="button" size="sm" variant={tab === 'threads' ? 'default' : 'ghost'} aria-pressed={tab === 'threads'} onClick={() => selectTab('threads')}>{t('admin.inbox.threadsTab')}</Button>
                    <Button type="button" size="sm" variant={tab === 'feedback' ? 'default' : 'ghost'} aria-pressed={tab === 'feedback'} onClick={() => selectTab('feedback')}>{t('admin.inbox.feedbackTab')}</Button>
                </div>
            )}
            {/* Keyed by tenant so paging and the open thread reset when the tenant filter changes. */}
            {tab === 'feedback' ? <Feedback key={companyId} companyId={companyId} /> : <Threads key={companyId} companyId={companyId} />}
        </div>
    );
}
