import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ArrowClockwise } from '@phosphor-icons/react';
import { adminActivityAPI } from '../../services/adminApi';
import AdminActivityFilters from '../../components/admin/AdminActivityFilters';
import AdminActivityTimeline from '../../components/admin/AdminActivityTimeline';
import { Button } from '../../components/ui/button';

export default function AdminActivity() {
    const { t } = useTranslation();
    const [params, setParams] = useSearchParams();
    const filters = useMemo(() => ({ companyId: params.get('companyId') || '', eventCode: params.get('eventCode') || '', userId: params.get('userId') || '' }), [params]);
    const query = useQuery({ queryKey: ['admin', 'activity', Object.fromEntries(params)], queryFn: () => adminActivityAPI.list({ companyId: filters.companyId || undefined, eventCode: filters.eventCode || undefined, userId: filters.userId || undefined, cursor: params.get('cursor') || undefined, pageSize: 50 }) });
    const updateFilter = (key: string, value: string) => {
        const next = new URLSearchParams(params);
        if (value) next.set(key, value);
        else next.delete(key);
        if (key !== 'cursor') next.delete('cursor');
        setParams(next);
    };
    const items = query.data?.items ?? [];
    return (
        <div className="space-y-6">
            <header><p className="nav-section mb-2">{t('nav.operations')}</p><h1 className="text-2xl font-semibold tracking-tight text-n-text sm:text-3xl">{t('admin.activity.title')}</h1><p className="mt-1 text-sm text-n-muted">{t('admin.activity.subtitle')}</p></header>
            <section className="card overflow-hidden">
                <AdminActivityFilters companyId={filters.companyId} eventCode={filters.eventCode} userId={filters.userId} onChange={updateFilter} />
                {query.isLoading && <div className="p-6 text-sm text-n-muted">{t('common.loading')}</div>}
                {query.isError && <div className="flex items-center justify-between gap-4 p-6 text-sm text-n-crit"><span>{t('admin.activity.loadFailed')}</span><Button variant="outline" leftIcon={<ArrowClockwise size={15} aria-hidden="true" />} onClick={() => void query.refetch()}>{t('common.retry')}</Button></div>}
                {!query.isLoading && !query.isError && !items.length && <div className="p-8 text-center text-sm text-n-muted">{filters.companyId || filters.eventCode || filters.userId ? t('admin.activity.filteredEmpty') : t('admin.activity.empty')}</div>}
                {items.length > 0 && <AdminActivityTimeline items={items} />}
                {query.data?.nextCursor && <div className="flex justify-center border-t border-n-border p-4"><Button variant="outline" onClick={() => updateFilter('cursor', query.data!.nextCursor!)}>{t('admin.activity.loadMore')}</Button></div>}
            </section>
        </div>
    );
}
