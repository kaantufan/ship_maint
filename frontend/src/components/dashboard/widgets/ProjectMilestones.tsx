/**
 * V7.1 — Proje dönüm noktaları (CONSTRUCTION)
 */
import { Card, CardContent, CardHeader } from '../../ui';
import { ChartLine, CheckCircle, Clock } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';

interface Milestone { id: string; name: string; progress: number; status: 'done' | 'progress' | 'pending'; }

interface Props {
    milestones?: Milestone[];
}

export default function ProjectMilestones({ milestones }: Props) {
    const { t } = useTranslation();

    if (milestones == null) {
        return (
            <Card variant="elevated" className="flex flex-col">
                <CardHeader
                    title={t('dashboard.projectMilestones')}
                    icon={<ChartLine size={16} className="text-[rgb(var(--n-accent))]" />}
                />
                <CardContent className="flex-1 flex items-center justify-center py-8">
                    <p className="text-xs text-[rgb(var(--n-muted))]">{t('dashboard.widgetEmptyState')}</p>
                </CardContent>
            </Card>
        );
    }

    const list = milestones;

    return (
        <Card variant="elevated" className="flex flex-col">
            <CardHeader
                title={t('dashboard.projectMilestones')}
                icon={<ChartLine size={16} className="text-[rgb(var(--n-accent))]" />}
            />
            <CardContent className="flex-1 space-y-3">
                {list.map((m) => (
                    <div key={m.id}>
                        <div className="flex items-center justify-between text-xs mb-1">
                            <span className="flex items-center gap-1.5">
                                {m.status === 'done' ? <CheckCircle size={12} weight="fill" className="text-[rgb(var(--n-ok))]" />
                                    : m.status === 'progress' ? <Clock size={12} className="text-[rgb(var(--n-warn))]" />
                                    : <Clock size={12} className="text-[rgb(var(--n-muted))]" />}
                                {m.name}
                            </span>
                            <span className="tabular-nums text-[rgb(var(--n-muted))]">{m.progress}%</span>
                        </div>
                        <div className="h-1.5 rounded-full bg-[rgb(var(--n-panel-alt))] overflow-hidden">
                            <div
                                className="h-full rounded-full transition-all"
                                style={{
                                    width: `${m.progress}%`,
                                    background: m.status === 'done' ? 'rgb(var(--n-ok))' : 'rgb(var(--n-accent))',
                                }}
                            />
                        </div>
                    </div>
                ))}
            </CardContent>
        </Card>
    );
}
