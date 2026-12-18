import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ChatCircleText, PaperPlaneTilt } from '@phosphor-icons/react';
import { supportAPI } from '../services/api';
import { Button } from '../components/ui/button';
import { apiErrorCode, apiErrorMessage, localizeApiErrorMessage } from '../lib/apiError';

// Translated errors.<CODE> (e.g. SUPPORT_THREAD_RATE_LIMITED) when the locale has one, else the page's own fallback.
function failureText(error: unknown, fallback: string): string {
    const message = apiErrorMessage(error, fallback);
    // No server message (offline, timeout): keep the already translated fallback that names the action.
    return message === fallback ? fallback : localizeApiErrorMessage(apiErrorCode(error), message);
}

export default function Support() {
    const { t } = useTranslation();
    const client = useQueryClient();
    const [selectedId, setSelectedId] = useState('');
    const [newThread, setNewThread] = useState({ subject: '', body: '' });
    const [reply, setReply] = useState('');
    const threads = useQuery({ queryKey: ['support', 'threads'], queryFn: supportAPI.list });
    const selected = useQuery({ queryKey: ['support', 'thread', selectedId], queryFn: () => supportAPI.get(selectedId), enabled: Boolean(selectedId) });
    const create = useMutation({ mutationFn: () => supportAPI.create(newThread), onSuccess: (thread) => { setNewThread({ subject: '', body: '' }); setSelectedId(thread.id); void client.invalidateQueries({ queryKey: ['support', 'threads'] }); } });
    const send = useMutation({ mutationFn: () => supportAPI.reply(selectedId, reply), onSuccess: () => { setReply(''); void client.invalidateQueries({ queryKey: ['support', 'thread', selectedId] }); void client.invalidateQueries({ queryKey: ['support', 'threads'] }); } });
    return <div className="space-y-6"><header><p className="nav-section mb-2">{t('nav.operations')}</p><h1 className="page-title">{t('feedback.support.title')}</h1><p className="mt-1 text-sm text-n-muted">{t('feedback.support.intro')}</p></header><div className="grid gap-6 lg:grid-cols-[280px_1fr]"><section className="card p-4"><h2 className="text-sm font-semibold text-n-text">{t('feedback.support.newThread')}</h2><div className="mt-4 space-y-3"><input className="input w-full" value={newThread.subject} onChange={(event) => setNewThread({ ...newThread, subject: event.target.value })} placeholder={t('feedback.support.subjectPlaceholder')} aria-label={t('feedback.support.subject')} /><textarea className="textarea min-h-28 w-full" value={newThread.body} onChange={(event) => setNewThread({ ...newThread, body: event.target.value })} placeholder={t('feedback.support.messagePlaceholder')} aria-label={t('feedback.support.message')} /><Button className="w-full" disabled={!newThread.subject || !newThread.body || create.isPending} loading={create.isPending} onClick={() => create.mutate()} leftIcon={<PaperPlaneTilt size={15} aria-hidden="true" />}>{t('feedback.support.send')}</Button>{create.error && <p className="text-xs text-n-crit" role="alert">{failureText(create.error, t('feedback.support.sendFailed'))}</p>}</div><div className="mt-6 divide-y divide-n-border border-t border-n-border">{(threads.data ?? []).map((thread) => <button type="button" key={thread.id} onClick={() => setSelectedId(thread.id)} className={`block w-full px-2 py-3 text-left ${selectedId === thread.id ? 'bg-n-accent/10' : ''}`}><p className="truncate text-sm font-medium text-n-text">{thread.subject}</p><p className="mt-1 text-xs text-n-muted">{t(`feedback.support.status.${thread.status}`)}</p></button>)}{!threads.data?.length && <p className="py-4 text-xs text-n-muted">{t('feedback.support.empty')}</p>}</div></section><section className="card min-h-[420px] overflow-hidden">{selected.data ? <><div className="border-b border-n-border px-5 py-4"><h2 className="text-sm font-semibold text-n-text">{selected.data.subject}</h2><p className="mt-1 text-xs text-n-muted">{t(`feedback.support.status.${selected.data.status}`)}</p></div><div className="space-y-4 p-5">{selected.data.messages.map((message) => <div key={message.id} className={`max-w-[85%] rounded-card border p-3 text-sm ${message.senderAdminId ? 'border-n-accent/25 bg-n-accent/10' : 'border-n-border bg-n-surface'}`}><p className="text-n-text-sub">{message.body}</p><time className="mt-2 block text-[11px] text-n-muted">{new Date(message.createdAt).toLocaleString()}</time></div>)}<div className="flex gap-2"><textarea className="textarea min-h-20 flex-1" value={reply} onChange={(event) => setReply(event.target.value)} placeholder={t('feedback.support.replyPlaceholder')} aria-label={t('feedback.support.reply')} /><Button disabled={!reply || send.isPending} loading={send.isPending} onClick={() => send.mutate()}>{t('feedback.support.reply')}</Button></div>{send.error && <p className="text-xs text-n-crit" role="alert">{failureText(send.error, t('feedback.support.sendFailed'))}</p>}</div></> : <div className="flex min-h-[420px] flex-col items-center justify-center p-6 text-center text-sm text-n-muted"><ChatCircleText size={32} className="mb-3 text-n-accent" aria-hidden="true" />{t('feedback.support.selectThread')}</div>}</section></div></div>;
}
