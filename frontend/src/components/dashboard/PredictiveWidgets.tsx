import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Pulse as Activity, TrendUp as TrendingUp, TrendDown as TrendingDown, GearSix as Settings, Users } from '@phosphor-icons/react';
import api from '../../services/client';
import { useFacilityStore } from '../../store/facilityStore';

interface HighRiskPart {
  partId: string;
  partName: string;
  riskPercent: number;
}

interface CostForecast {
  forecastedCost: number;
  trend: 'up' | 'down' | 'stable';
  confidence: number;
}

interface PMRecommendation {
  partId: string;
  partName: string;
  currentIntervalDays: number;
  optimalIntervalDays: number;
  potentialSavings: number;
}

interface Technician {
  userId: string;
  name: string;
  openWorkOrders: number;
}

interface DashboardSummary {
  highRiskParts: HighRiskPart[] | null;
  costForecast: CostForecast | null;
  pmRecommendations: PMRecommendation[] | null;
  technicianWorkload?: Technician[] | null;
}

function Skeleton() {
  return (
    <div className="animate-pulse space-y-3">
      <div className="h-4 bg-n-panel-alt rounded w-3/4" />
      <div className="h-3 bg-n-panel-alt rounded w-1/2" />
      <div className="h-3 bg-n-panel-alt rounded w-2/3" />
    </div>
  );
}

function CardShell({ icon: Icon, title, children, badge }: {
  icon: React.ElementType;
  title: string;
  children: React.ReactNode;
  badge?: React.ReactNode;
}) {
  return (
    <div className="bg-n-panel border border-n-border rounded-card p-5 shadow-panel">
      <div className="flex items-center gap-2 mb-4">
        <Icon className="w-5 h-5 text-n-accent" />
        <h3 className="text-sm font-semibold text-n-text">{title}</h3>
        {badge && <span className="ml-auto">{badge}</span>}
      </div>
      {children}
    </div>
  );
}

function RiskBadge({ percent }: { percent: number }) {
  const color = percent > 70
    ? 'bg-[rgb(var(--n-crit))]/10 text-n-crit'
    : percent >= 50
      ? 'bg-[rgb(var(--n-warn))]/10 text-n-warn'
      : 'bg-[rgb(var(--n-ok))]/10 text-n-ok';

  return (
    <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${color}`}>
      {percent}%
    </span>
  );
}

function EquipmentHealthCard({ parts }: { parts: HighRiskPart[] | null }) {
  const { t } = useTranslation();

  if (!Array.isArray(parts) || parts.length === 0) {
    return (
      <CardShell icon={Activity} title={t('dashboard.predictive.equipmentHealth')}>
        <p className="text-sm text-n-muted">{t('dashboard.predictive.insufficientData')}</p>
      </CardShell>
    );
  }

  const top3 = parts.slice(0, 3);

  return (
    <CardShell icon={Activity} title={t('dashboard.predictive.equipmentHealth')}>
      <ul className="space-y-2">
        {top3.map((part) => (
          <li key={part.partId} className="flex items-center justify-between">
            <span className="text-sm text-n-text truncate mr-2">{part.partName}</span>
            <RiskBadge percent={part.riskPercent} />
          </li>
        ))}
      </ul>
    </CardShell>
  );
}

function CostForecastCard({ forecast }: { forecast: CostForecast | null }) {
  const { t } = useTranslation();

  if (!forecast || typeof forecast?.forecastedCost !== 'number') {
    return (
      <CardShell icon={TrendingUp} title={t('dashboard.predictive.costForecast')}>
        <p className="text-sm text-n-muted">{t('dashboard.predictive.needCostHistory')}</p>
      </CardShell>
    );
  }

  const TrendIcon = forecast.trend === 'up' ? TrendingUp : TrendingDown;
  const trendColor = forecast.trend === 'up' ? 'text-n-crit' : 'text-n-ok';

  return (
    <CardShell
      icon={TrendingUp}
      title={t('dashboard.predictive.costForecast')}
      badge={
        <span className="text-xs text-n-muted font-medium">
          {t('dashboard.predictive.confidence', { percent: forecast.confidence })}
        </span>
      }
    >
      <div className="flex items-center gap-2">
        <span className="text-2xl font-bold text-n-text">
          ${forecast.forecastedCost.toLocaleString()}
        </span>
        <TrendIcon className={`w-5 h-5 ${trendColor}`} />
      </div>
      <p className="text-xs text-n-muted mt-1">{t('dashboard.predictive.quarterlyForecast')}</p>
    </CardShell>
  );
}

function PMOptimizationCard({ recommendations }: { recommendations: PMRecommendation[] | null }) {
  const { t } = useTranslation();

  if (!Array.isArray(recommendations) || recommendations.length === 0) {
    return (
      <CardShell icon={Settings} title={t('dashboard.predictive.pmOptimization')}>
        <p className="text-sm text-n-muted">{t('dashboard.predictive.needMaintenanceHistory')}</p>
      </CardShell>
    );
  }

  const top3 = recommendations.slice(0, 3);

  return (
    <CardShell icon={Settings} title={t('dashboard.predictive.pmOptimization')}>
      <ul className="space-y-3">
        {top3.map((rec) => (
          <li key={rec.partId} className="text-sm">
            <div className="flex items-center justify-between">
              <span className="text-n-text font-medium truncate mr-2">{rec.partName}</span>
              <span className="text-n-ok text-xs font-medium whitespace-nowrap">
                {t('dashboard.predictive.save', { amount: rec.potentialSavings.toLocaleString() })}
              </span>
            </div>
            <div className="text-xs text-n-muted mt-0.5">
              {rec.currentIntervalDays}d → {rec.optimalIntervalDays}d
            </div>
          </li>
        ))}
      </ul>
    </CardShell>
  );
}

function WorkloadCard({ technicians }: { technicians: Technician[] | null }) {
  const { t } = useTranslation();

  if (!Array.isArray(technicians) || technicians.length === 0) {
    return (
      <CardShell icon={Users} title={t('dashboard.predictive.teamWorkload')}>
        <p className="text-sm text-n-muted">{t('dashboard.predictive.noActiveTechnicians')}</p>
      </CardShell>
    );
  }

  const top5 = technicians.slice(0, 5);
  const maxWO = Math.max(...top5.map((t) => t.openWorkOrders), 1);

  return (
    <CardShell icon={Users} title={t('dashboard.predictive.teamWorkload')}>
      <ul className="space-y-2">
        {top5.map((tech) => {
          const pct = Math.round((tech.openWorkOrders / maxWO) * 100);
          return (
            <li key={tech.userId}>
              <div className="flex items-center justify-between text-xs mb-1">
                <span className="text-n-text truncate mr-2">{tech.name}</span>
                <span className="text-n-muted">{tech.openWorkOrders}</span>
              </div>
              <div className="w-full h-2 bg-n-panel-alt rounded-full overflow-hidden">
                <div
                  className="h-full bg-n-accent rounded-full transition-all"
                  style={{ width: `${pct}%` }}
                />
              </div>
            </li>
          );
        })}
      </ul>
    </CardShell>
  );
}

export default function PredictiveWidgets() {
  const { t } = useTranslation();
  const currentFacilityId = useFacilityStore((state) => state.currentFacilityId);
  const { data, isLoading, isError } = useQuery<DashboardSummary>({
    // Predictive data is facility-scoped. Keeping the facility ID in the key
    // prevents React Query from briefly showing another facility's cached AI
    // summary after a switch. The shared axios interceptor attaches the same
    // selected ID as X-Facility-ID when this query runs.
    queryKey: ['predictions', 'dashboard-summary', currentFacilityId],
    queryFn: async () => {
      const res = await api.get('/predictions/dashboard-summary');
      return res.data.data;
    },
    enabled: !!currentFacilityId,
    staleTime: 5 * 60 * 1000,
    retry: 1,
  });

  if (!currentFacilityId) {
    return (
      <div
        role="status"
        className="bg-n-panel border border-n-border rounded-card p-5 shadow-panel flex items-center gap-3"
      >
        <Activity className="w-5 h-5 text-n-accent" />
        <p className="text-sm text-n-muted">{t('facilities.selectFacility')}</p>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {[Activity, TrendingUp, Settings, Users].map((Icon, i) => (
          <div key={i} className="bg-n-panel border border-n-border rounded-card p-5 shadow-panel">
            <div className="flex items-center gap-2 mb-4">
              <Icon className="w-5 h-5 text-n-accent" />
            </div>
            <p className="text-sm text-n-crit">{t('dashboard.predictive.loadError')}</p>
          </div>
        ))}
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {[
          { key: 'equipmentHealth', icon: Activity },
          { key: 'costForecast', icon: TrendingUp },
          { key: 'pmOptimization', icon: Settings },
          { key: 'teamWorkload', icon: Users },
        ].map(({ key, icon: Icon }) => (
          <CardShell key={key} icon={Icon} title={t(`dashboard.predictive.${key}`)}>
            <Skeleton />
          </CardShell>
        ))}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      <EquipmentHealthCard parts={Array.isArray(data?.highRiskParts) ? data.highRiskParts : null} />
      <CostForecastCard forecast={data?.costForecast ?? null} />
      <PMOptimizationCard recommendations={Array.isArray(data?.pmRecommendations) ? data.pmRecommendations : null} />
      <WorkloadCard technicians={Array.isArray(data?.technicianWorkload) ? data.technicianWorkload : null} />
    </div>
  );
}
