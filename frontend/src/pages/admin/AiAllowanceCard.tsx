import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Users } from '@phosphor-icons/react';
import { adminAiUsageAPI, type AdminAiAllowanceSettings } from '../../services/adminApi';
import { Button } from '../../components/ui/button';

const MAX_SETTING = 1_000_000;

/** '' means "not set" (null); anything else must be an integer in [0, MAX_SETTING]. `undefined` = invalid. */
function parseSetting(raw: string): number | null | undefined {
    if (raw.trim() === '') return null;
    const value = Number(raw);
    return Number.isInteger(value) && value >= 0 && value <= MAX_SETTING ? value : undefined;
}

export default function AiAllowanceCard({ companyId, canManage }: { companyId: string; canManage: boolean }) {
    const { t } = useTranslation();
    const queryClient = useQueryClient();
    const queryKey = ['admin', 'ai-usage', 'allowance', companyId];
    const allowance = useQuery({ queryKey, queryFn: () => adminAiUsageAPI.allowance(companyId), enabled: Boolean(companyId) });
    const [pool, setPool] = useState('');
    const [cap, setCap] = useState('');
    const data = allowance.data;
    useEffect(() => {
        setPool(data?.poolOverride == null ? '' : String(data.poolOverride));
        setCap(data?.companyCap == null ? '' : String(data.companyCap));
    }, [data?.poolOverride, data?.companyCap, companyId]);
    const save = useMutation({
        mutationFn: (values: AdminAiAllowanceSettings) => adminAiUsageAPI.saveAllowance({ companyId, ...values }),
        onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
    });
    const parsed = { aiAssistsMonthlyPool: parseSetting(pool), aiAssistsCompanyCap: parseSetting(cap) };
    const valid = parsed.aiAssistsMonthlyPool !== undefined && parsed.aiAssistsCompanyCap !== undefined;
    const percent = data && data.allowance > 0 ? Math.min(100, Math.round((data.usedThisMonth / data.allowance) * 100)) : 0;
    const hasOverrides = data?.poolOverride != null || data?.companyCap != null;

    return (
        <section className="card p-5 sm:p-6" aria-labelledby="ai-allowance-title">
            <div className="flex items-center gap-3">
                <Users size={19} className="text-n-accent" aria-hidden="true" />
                <h2 id="ai-allowance-title" className="text-sm font-semibold text-n-text">{t('admin.aiAllowance.title')}</h2>
            </div>
            {!companyId && <p className="mt-4 text-sm text-n-muted">{t('admin.aiAllowance.selectCompany')}</p>}
            {companyId && allowance.isError && <p className="mt-4 text-sm text-n-crit" role="alert">{t('admin.aiAllowance.loadFailed')}</p>}
            {companyId && data && (
                <div className="mt-4 space-y-4">
                    <p className="text-sm text-n-text-sub">{t('admin.aiAllowance.plan')}: <span className="font-medium text-n-text">{data.plan}</span> · {t('admin.aiAllowance.planPool')}: <span className="font-medium text-n-text">{data.planPool}</span> · {t('admin.aiAllowance.effective')}: <span className="font-medium text-n-text">{data.allowance}</span></p>
                    <div>
                        <p className="text-sm text-n-text">{t('admin.aiAllowance.used', { used: data.usedThisMonth, allowance: data.allowance })}</p>
                        <div className="mt-2 h-2 overflow-hidden rounded-full bg-n-panel-alt" role="progressbar" aria-label={t('admin.aiAllowance.used', { used: data.usedThisMonth, allowance: data.allowance })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
                            <div className="h-full bg-n-accent" style={{ width: `${percent}%` }} />
                        </div>
                    </div>
                    <div className="grid gap-3 md:grid-cols-2">
                        <label><span className="label">{t('admin.aiAllowance.monthlyPool')}</span><input className="input mt-2 w-full" type="number" min="0" max={MAX_SETTING} step="1" inputMode="numeric" disabled={!canManage} value={pool} placeholder={t('admin.aiAllowance.planDefault', { value: data.planPool })} onChange={(event) => setPool(event.target.value)} /></label>
                        <label><span className="label">{t('admin.aiAllowance.cap')}</span><input className="input mt-2 w-full" type="number" min="0" max={MAX_SETTING} step="1" inputMode="numeric" disabled={!canManage} value={cap} placeholder={t('admin.aiAllowance.noCap')} onChange={(event) => setCap(event.target.value)} /></label>
                    </div>
                    <p className="text-xs text-n-muted">{t('admin.aiAllowance.ceilingsNote')}</p>
                    {canManage && (
                        <div className="flex flex-wrap items-center justify-end gap-3">
                            {save.isSuccess && <span className="mr-auto text-xs text-n-muted" role="status">{t('admin.aiAllowance.saved')}</span>}
                            {save.isError && <span className="mr-auto text-xs text-n-crit" role="alert">{t('admin.aiAllowance.saveFailed')}</span>}
                            <Button variant="secondary" disabled={!hasOverrides || save.isPending} onClick={() => save.mutate({ aiAssistsMonthlyPool: null, aiAssistsCompanyCap: null })}>{t('admin.aiAllowance.reset')}</Button>
                            <Button disabled={!valid || save.isPending} loading={save.isPending} onClick={() => valid && save.mutate({ aiAssistsMonthlyPool: parsed.aiAssistsMonthlyPool!, aiAssistsCompanyCap: parsed.aiAssistsCompanyCap! })}>{t('admin.aiAllowance.save')}</Button>
                        </div>
                    )}
                </div>
            )}
        </section>
    );
}
