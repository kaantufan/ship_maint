/**
 * V7.1 — Compliance status widget (MARITIME, AVIATION, ENERGY, WATER_WASTEWATER)
 */
import { Card, CardContent, CardHeader } from '../../ui';
import { ShieldCheck, Warning, CheckCircle } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';

interface ComplianceItem { id: string; name: string; status: 'compliant' | 'review-soon' | 'breach'; nextReview: string; }

interface Props {
    items?: ComplianceItem[];
}

export default function ComplianceStatus({ items }: Props) {
    const { t } = useTranslation();

    if (items == null) {
        return (
            <Card variant="elevated" className="flex flex-col">
                <CardHeader
                    title={t('nav.compliance')}
                    icon={<ShieldCheck size={16} className="text-[rgb(var(--n-accent))]" />}
                />
                <CardContent className="flex-1 flex items-center justify-center py-8">
                    <p className="text-xs text-[rgb(var(--n-muted))]">{t('dashboard.widgetEmptyState')}</p>
                </CardContent>
            </Card>
        );
    }

    const list = items;
    const compliant = list.filter((i) => i.status === 'compliant').length;
    const total = list.length;
    const ratio = total > 0 ? Math.round((compliant / total) * 100) : 100;

    return (
        <Card variant="elevated" className="flex flex-col">
            <CardHeader
                title={t('nav.compliance')}
                icon={<ShieldCheck size={16} className="text-[rgb(var(--n-accent))]" />}
            />
            <CardContent className="flex-1 space-y-3">
                <div className="text-center py-2">
                    <div className={`text-3xl font-bold tabular-nums ${ratio === 100 ? 'text-[rgb(var(--n-ok))]' : 'text-[rgb(var(--n-warn))]'}`}>
                        {ratio}%
                    </div>
                    <div className="text-xs text-[rgb(var(--n-muted))]">{t('dashboard.complianceRatio', { compliant, total })}</div>
                </div>
                <ul className="space-y-1.5">
                    {list.slice(0, 4).map((c) => (
                        <li key={c.id} className="flex items-center justify-between text-xs px-2 py-1.5 rounded bg-[rgb(var(--n-panel-alt))]/40">
                            <span className="truncate flex items-center gap-1.5">
                                {c.status === 'compliant' && <CheckCircle size={11} weight="fill" className="text-[rgb(var(--n-ok))]" />}
                                {c.status === 'review-soon' && <Warning size={11} className="text-[rgb(var(--n-warn))]" />}
                                {c.status === 'breach' && <Warning size={11} weight="fill" className="text-[rgb(var(--n-crit))]" />}
                                {c.name}
                            </span>
                            <span className="tabular-nums text-[10px] text-[rgb(var(--n-muted))]">{c.nextReview}</span>
                        </li>
                    ))}
                </ul>
            </CardContent>
        </Card>
    );
}
