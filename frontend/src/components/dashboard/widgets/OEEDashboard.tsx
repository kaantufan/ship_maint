/**
 * V7.1 — OEE Dashboard widget (MANUFACTURING)
 * Mock data: V7.2'de gerçek backend bağlantısı
 */
import { Card, CardContent, CardHeader } from '../../ui';
import { Pulse as Activity, TrendUp, TrendDown } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';

interface Props {
    oee?: number | null;
    availability?: number | null;
    performance?: number | null;
    quality?: number | null;
}

export default function OEEDashboard({ oee, availability, performance, quality }: Props) {
    const { t } = useTranslation();
    // V7.2 hesabı eklenene kadar mock değerler (UI iskelet için)
    const oeeValue = oee ?? 78;
    const availValue = availability ?? 86;
    const perfValue = performance ?? 92;
    const qualValue = quality ?? 98;

    const isPlaceholder = oee == null;

    return (
        <Card variant="elevated" className="flex flex-col">
            <CardHeader
                title={t('dashboard.oeeScore')}
                icon={<Activity size={16} className="text-[rgb(var(--n-accent))]" />}
            />
            <CardContent className="flex-1 space-y-4">
                <div className="text-center py-2">
                    <div className="text-5xl font-bold tabular-nums text-[rgb(var(--n-accent))]">
                        {oeeValue}%
                    </div>
                    <div className="text-xs text-[rgb(var(--n-muted))] mt-1">
                        {oeeValue >= 85 ? <TrendUp size={12} className="inline" /> : <TrendDown size={12} className="inline" />}
                        {' '}{oeeValue >= 85 ? 'World-class' : oeeValue >= 60 ? 'Acceptable' : 'Below target'}
                    </div>
                </div>
                <div className="grid grid-cols-3 gap-3">
                    {[
                        { label: 'Availability', value: availValue },
                        { label: 'Performance', value: perfValue },
                        { label: 'Quality', value: qualValue },
                    ].map((m) => (
                        <div key={m.label} className="text-center p-2 rounded-[var(--n-radius-card)] bg-[rgb(var(--n-panel-alt))]/50">
                            <div className="text-lg font-semibold tabular-nums">{m.value}%</div>
                            <div className="text-[10px] text-[rgb(var(--n-muted))] uppercase tracking-wide">{m.label}</div>
                        </div>
                    ))}
                </div>
                {isPlaceholder && (
                    <div className="text-[10px] text-center text-[rgb(var(--n-muted))]/60 italic">
                        {/* V7.2: Backend OEE hesabı eklendikçe bu uyarı kalkacak */}
                        Sample data — V7.2 backend integration pending
                    </div>
                )}
            </CardContent>
        </Card>
    );
}
