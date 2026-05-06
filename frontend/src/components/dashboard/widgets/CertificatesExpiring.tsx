/**
 * V7.1 — Yaklaşan sertifika expiry'leri (MARITIME, AVIATION, ENERGY, WATER_WASTEWATER)
 */
import { Card, CardContent, CardHeader } from '../../ui';
import { ShieldCheck, Warning } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';

interface CertItem { id: string; name: string; expiresIn: number; facility: string; }

interface Props {
    items?: CertItem[];
    count?: number;
}

const MOCK: CertItem[] = [
    { id: '1', name: 'ISM Certificate', expiresIn: 12, facility: '—' },
    { id: '2', name: 'Class Certificate', expiresIn: 28, facility: '—' },
];

export default function CertificatesExpiring({ items, count }: Props) {
    const { t } = useTranslation();
    const list = items ?? (count != null ? [] : MOCK);
    const totalCount = count ?? list.length;
    const isPlaceholder = items == null && count == null;

    return (
        <Card variant="elevated" className="flex flex-col">
            <CardHeader
                title={t('dashboard.expiringCerts')}
                icon={<ShieldCheck size={16} className="text-[rgb(var(--n-accent))]" />}
            />
            <CardContent className="flex-1">
                <div className="space-y-2">
                    <div className="text-3xl font-bold tabular-nums">{totalCount}</div>
                    {list.length === 0 && totalCount === 0 ? (
                        <p className="text-xs text-[rgb(var(--n-muted))]">No upcoming expirations</p>
                    ) : list.length > 0 && (
                        <ul className="space-y-1.5">
                            {list.slice(0, 4).map((c) => (
                                <li key={c.id} className="flex items-center justify-between text-xs p-2 rounded-md bg-[rgb(var(--n-panel-alt))]/40">
                                    <span className="truncate">{c.name}</span>
                                    <span className={`tabular-nums font-medium ${c.expiresIn < 14 ? 'text-[rgb(var(--n-crit))]' : 'text-[rgb(var(--n-warn))]'}`}>
                                        {c.expiresIn}d
                                        {c.expiresIn < 14 && <Warning size={11} className="inline ml-1" />}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    )}
                    {isPlaceholder && (
                        <div className="text-[10px] text-[rgb(var(--n-muted))]/60 italic">Sample data</div>
                    )}
                </div>
            </CardContent>
        </Card>
    );
}
