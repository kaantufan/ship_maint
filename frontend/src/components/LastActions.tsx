import { useTranslation } from "react-i18next";
import { formatDistanceToNow } from 'date-fns';
import { useNavigate } from 'react-router-dom';
import {
    Wrench,
    ClipboardText as ClipboardList,
    Clock,
} from '@phosphor-icons/react';
import StatusBadge from './StatusBadge';
import { getDateLocale } from '../lib/dateLocale';

interface RecentAction {
    id: string;
    type: 'maintenance' | 'workOrder';
    title: string;
    subtitle: string;
    facilityName: string;
    performedBy: string | null;
    performedAt: string;
    status: string;
}

interface LastActionsProps {
    actions: RecentAction[];
}

const typeConfig = {
    maintenance: {
        icon: Wrench,
        color: 'text-n-accent',
        label: 'Maintenance',
    },
    workOrder: {
        icon: ClipboardList,
        color: 'text-n-warn',
        label: 'Work Order',
    },
};

// Work-order actions carry the raw type enum as subtitle.
const WORK_ORDER_TYPE_KEYS: Record<string, string> = {
    PLANNED: 'workOrders.planned',
    CORRECTIVE: 'workOrders.corrective',
    EMERGENCY: 'workOrders.emergency',
};

export default function LastActions({ actions }: LastActionsProps) {
    const { t } = useTranslation();
    const navigate = useNavigate();

    if (!actions || actions.length === 0) {
        return (
            <div className="flex flex-col items-center justify-center py-16 text-center">
                <Clock size={32} className="text-n-muted/30 mb-3" />
                <p className="text-sm text-n-muted">{t('lastActions.empty')}</p>
                <p className="text-xs text-n-muted mt-1">{t('lastActions.emptyHint')}</p>
            </div>
        );
    }

    const handleClick = (action: RecentAction) => {
        if (action.type === 'maintenance') {
            navigate(`/maintenance?view=records&record=${encodeURIComponent(action.id)}`);
        } else {
            navigate(`/work-orders/${action.id}`);
        }
    };

    return (
        <div className="relative pl-6">
            {/* Timeline line */}
            <div className="absolute left-[11px] top-2 bottom-2 w-px bg-n-border/30" />

            <div className="space-y-0.5">
                {actions.map((action) => {
                    const config = typeConfig[action.type] || typeConfig.maintenance;
                    const Icon = config.icon;

                    return (
                        <div
                            key={`${action.type}-${action.id}`}
                            onClick={() => handleClick(action)}
                            className="relative flex items-start gap-3 py-2.5 px-3 rounded-xl
                                       hover:bg-n-panel/50 transition-colors group cursor-pointer"
                        >
                            {/* Timeline dot */}
                            <div className="absolute -left-6 top-3.5 flex items-center justify-center
                                            w-5 h-5 rounded-full bg-n-bg border border-n-border/40
                                            group-hover:border-n-accent/40 transition-colors">
                                <Icon size={11} className={config.color} />
                            </div>

                            {/* Content */}
                            <div className="flex-1 min-w-0">
                                <p className="text-sm font-medium text-n-text truncate">
                                    {action.title}
                                </p>
                                <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                                    {action.performedBy && (
                                        <>
                                            <span className="text-[11px] font-medium text-n-accent">
                                                {action.performedBy}
                                            </span>
                                            <span className="text-n-muted/30">&middot;</span>
                                        </>
                                    )}
                                    <span className="text-[11px] text-n-muted">
                                        {action.type === 'workOrder' && WORK_ORDER_TYPE_KEYS[action.subtitle]
                                            ? t(WORK_ORDER_TYPE_KEYS[action.subtitle])
                                            : action.subtitle}
                                    </span>
                                    {action.facilityName && (
                                        <>
                                            <span className="text-n-muted/30">&middot;</span>
                                            <span className="text-[11px] text-n-muted">
                                                {action.facilityName}
                                            </span>
                                        </>
                                    )}
                                </div>
                                <span className="text-[10px] text-n-muted mt-0.5 block">
                                    {formatDistanceToNow(new Date(action.performedAt), {
                                        addSuffix: true,
                                        locale: getDateLocale(),
                                    })}
                                </span>
                            </div>

                            {/* Status badge */}
                            <div className="shrink-0 mt-0.5">
                                <StatusBadge status={action.status} size="sm" />
                            </div>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
