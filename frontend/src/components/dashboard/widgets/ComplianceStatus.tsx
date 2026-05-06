/**
 * V7.1 — Compliance status widget (MARITIME, AVIATION, ENERGY, WATER_WASTEWATER)
 */
import { Card, CardContent, CardHeader } from '../ui';
import { ShieldCheck, Warning, CheckCircle } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';

const MOCK = [
    { id: 'ism',  name: 'ISM Code',         status: 'compliant' as const,    nextReview: '2026-08-12' },
    { id: 'isps', name: 'ISPS',             status: 'compliant' as const,    nextReview: '2026-09-04' },
    { id: 'mlc',  name: 'MLC',              status: 'review-soon' as const,  nextReview: '2026-06-01' },
    { id: 'iopp', name: 'IOPP',             status: 'compliant' as const,    nextReview: '2026-10-22' },
];

interface ComplianceItem { id: string; name: string; status: 'compliant' | 'review-soon' | 'breach'; nextReview: string; }

interface Props {
    items?: ComplianceItem[];
}

export default function ComplianceStatus({ items }: Props) {
    const { t } = useTranslation();
    const list = items ?? MOCK;
    const isPlaceholder = items == null;
    const compliant = list.filter((i) => i.status === 'compliant').length;
    const total = list.length;
    const ratio = total > 0 ? Math.round((compliant / total) * 100) : 100;

    return (
        <Card variant="elevated" className="flex flex-col">
            <CardHeader
                title="Compliance"
                icon={<ShieldCheck size={16} className="text-[rgb(var(--n-accent))]" />}
            />
            <CardContent className="flex-1 space-y-3">
                <div className="text-center py-2">
                    <div className={`text-3xl font-bold tabular-nums ${ratio === 100 ? 'text-[rgb(var(--n-ok))]' : 'text-[rgb(var(--n-warn))]'}`}>
                        {ratio}%
                    </div>
                    <div className="text-xs text-[rgb(var(--n-muted))]">{compliant} of {total} compliant</div>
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
                {isPlaceholder && (
                    <div className="text-[10px] text-[rgb(var(--n-muted))]/60 italic">Sample data</div>
                )}
            </CardContent>
        </Card>
    );
}
