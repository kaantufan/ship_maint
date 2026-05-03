import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { format } from 'date-fns';
import { tr, enUS } from 'date-fns/locale';
import { Plus } from '@phosphor-icons/react';
import { useFacilityStore } from '../store/facilityStore';
import { useAuthStore } from '../store/authStore';
import { useQuery } from '@tanstack/react-query';
import { dashboardAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';

import { mockKPIs } from './dashboard/mocks';
import { KPICard, MonthCalendar, TodayPanel } from './dashboard/widgets';
import {
    AssetHealthWidget, StockLowWidget, ComplianceDonutWidget,
    BacklogChart, TechUtilizationWidget, ActivityTimeline,
} from './dashboard/panels';

/* ============================================
   NERYTH PANO S11 — Hibrit Dashboard
   MaintainX layout + Glass cards + Linear command bar + Stripe data-rich
   ============================================ */

export default function Dashboard() {
    const navigate = useNavigate();
    const { i18n } = useTranslation();
    const currentFacility = useFacilityStore((s) => s.currentFacility);
    const user = useAuthStore((s) => s.user);
    const facilityId = currentFacility?.id;

    const dateLocale = i18n.language?.startsWith('tr') ? tr : enUS;
    const userName = user?.name?.split(' ')[0] || 'Mehmet';
    const today = useMemo(() => format(new Date(), 'EEEE, dd MMMM yyyy', { locale: dateLocale }), [dateLocale]);

    // Real API hook (gerçek WO sayısı için)
    const { data: statsData } = useQuery({
        queryKey: queryKeys.dashboard.stats(facilityId),
        queryFn: () => dashboardAPI.getStats(facilityId),
    });
    const activeWO = statsData?.data?.activeWorkOrders ?? 12;

    return (
        <div className="space-y-5 animate-fade-in pb-20">
            {/* AI prompt pills (üst stripe overflow) */}
            <div className="flex flex-wrap items-center justify-end gap-2">
                {['Bugün riskim ne?', 'Bu hafta neyi unutuyorum?', 'Hangi tesis dikkat ister?'].map(p => (
                    <button key={p} className="text-xs px-3 py-1.5 rounded-full bg-n-accent/10 text-n-accent border border-n-accent/20 hover:bg-n-accent/15 transition-colors flex items-center gap-1.5">
                        <Plus size={11} weight="bold" /> {p}
                    </button>
                ))}
            </div>

            {/* Greeting + CTA */}
            <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-bold text-n-text">Merhaba {userName}</h1>
                    <p className="text-sm text-n-muted mt-1">
                        <span className="font-semibold text-n-text">{activeWO}</span> aktif görevin var; bugün <span className="font-semibold text-n-accent">2'si seni bekliyor</span>.
                        <span className="hidden md:inline"> · {today}</span>
                    </p>
                </div>
                <button
                    onClick={() => navigate('/work-orders')}
                    className="self-start lg:self-auto px-4 py-2.5 rounded-xl bg-n-accent hover:bg-n-accent-light text-white text-sm font-semibold flex items-center gap-2 shadow-[0_0_18px_rgb(var(--n-accent)/0.3)] transition-all"
                >
                    <Plus size={16} weight="bold" /> Yeni İş Emri
                </button>
            </div>

            {/* 4 KPI cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {mockKPIs.map(kpi => <KPICard key={kpi.label} kpi={kpi} />)}
            </div>

            {/* Calendar + Today panel */}
            <div className="grid grid-cols-1 xl:grid-cols-[1fr_360px] gap-3">
                <MonthCalendar />
                <TodayPanel />
            </div>

            {/* Row 2: Asset Health + Stock Low + Compliance */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <AssetHealthWidget />
                <StockLowWidget navigate={navigate} />
                <ComplianceDonutWidget />
            </div>

            {/* Row 3: Backlog + Technician Utilization */}
            <div className="grid grid-cols-1 lg:grid-cols-[1fr_1.4fr] gap-3">
                <BacklogChart />
                <TechUtilizationWidget />
            </div>

            {/* Row 4: Activity Timeline */}
            <ActivityTimeline />
        </div>
    );
}
