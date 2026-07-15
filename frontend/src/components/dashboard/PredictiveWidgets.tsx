import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Pulse as Activity, TrendUp as TrendingUp, TrendDown as TrendingDown, GearSix as Settings, Users } from '@phosphor-icons/react';
import api from '../../services/client';
import { useFacilityStore } from '../../store/facilityStore';

interface HighRiskPart {
  partId: string;
  partName: string;
  riskPercent: number;
  confidence?: number;
  provenance?: PredictionProvenance;
}

interface PredictionProvenance {
  method: string;
  sampleSize: number;
}

interface CostForecast {
  forecastedCost: number;
  trend: 'up' | 'down' | 'stable';
  confidence: number;
  provenance?: PredictionProvenance;
}

interface PMRecommendation {
  partId: string;
  partName: string;
  currentIntervalDays: number;
  optimalIntervalDays: number;
  potentialSavings: number;
  confidence?: number;
  provenance?: PredictionProvenance;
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
    <div className="bg-n-panel border border-n-border rounded-card p-5">
      <div className="flex items-center gap-2 mb-4">
        <Icon className="w-5 h-5 text-n-accent" />
        <h3 className="text-sm font-semibold text-n-text">{title}</h3>
        {badge && <span className="ml-auto">{badge}</span>}
      </div>
      {children}
    </div>
  );
}

function Evidence({ confidence, provenance }: {
  confidence: number;
  provenance: PredictionProvenance;
}) {
  const { t } = useTranslation();
  return (
    <p className="mt-3 border-t border-n-border pt-2 text-xs text-n-muted">
      {t('dashboard.predictive.confidence', { percent: confidence })}
      <span aria-hidden="true"> · </span>
      {t('dashboard.predictive.evidence', { count: provenance.sampleSize })}
    </p>
  );
}

function hasTrustMetadata(value: {
  confidence?: number;
  provenance?: PredictionProvenance;
} | null | undefined): value is {
  confidence: number;
  provenance: PredictionProvenance;
} {
  return !!value
    && typeof value.confidence === 'number'
    && Number.isFinite(value.confidence)
    && value.confidence >= 0
    && value.confidence <= 100
    && typeof value.provenance?.method === 'string'
    && value.provenance.method.length > 0
    && typeof value.provenance.sampleSize === 'number'
    && value.provenance.sampleSize > 0;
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

function EquipmentHealthCard({ parts }: { parts: Array<HighRiskPart & { confidence: number; provenance: PredictionProvenance }> }) {
  const { t } = useTranslation();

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
      <Evidence confidence={top3[0].confidence} provenance={top3[0].provenance} />
    </CardShell>
  );
}

function CostForecastCard({ forecast }: { forecast: CostForecast & { provenance: PredictionProvenance } }) {
  const { t } = useTranslation();

  const TrendIcon = forecast.trend === 'up' ? TrendingUp : TrendingDown;
  const trendColor = forecast.trend === 'up' ? 'text-n-crit' : 'text-n-ok';

  return (
    <CardShell
      icon={TrendingUp}
      title={t('dashboard.predictive.costForecast')}
    >
      <div className="flex items-center gap-2">
        <span className="text-2xl font-bold text-n-text">
          ${forecast.forecastedCost.toLocaleString()}
        </span>
        <TrendIcon className={`w-5 h-5 ${trendColor}`} />
      </div>
      <p className="text-xs text-n-muted mt-1">{t('dashboard.predictive.quarterlyForecast')}</p>
      <Evidence confidence={forecast.confidence} provenance={forecast.provenance} />
    </CardShell>
  );
}

function PMOptimizationCard({ recommendations }: {
  recommendations: Array<PMRecommendation & { confidence: number; provenance: PredictionProvenance }>;
}) {
  const { t } = useTranslation();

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
      <Evidence confidence={top3[0].confidence} provenance={top3[0].provenance} />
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

function PrerequisiteState() {
  const { t } = useTranslation();
  return (
    <div role="status" className="rounded-card border border-n-border bg-n-panel p-5">
      <div className="flex items-start gap-3">
        <Activity className="mt-0.5 h-5 w-5 shrink-0 text-n-accent" aria-hidden="true" />
        <div>
          <h3 className="text-sm font-semibold text-n-text">{t('dashboard.predictive.prerequisiteTitle')}</h3>
          <p className="mt-1 text-sm text-n-muted">{t('dashboard.predictive.prerequisiteHint')}</p>
          <ul className="mt-3 list-disc space-y-1 pl-4 text-xs text-n-muted">
            <li>{t('dashboard.predictive.failurePrerequisite')}</li>
            <li>{t('dashboard.predictive.costPrerequisite')}</li>
            <li>{t('dashboard.predictive.pmPrerequisite')}</li>
          </ul>
        </div>
      </div>
    </div>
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
      <div role="alert" className="rounded-card border border-n-crit/25 bg-n-panel p-5 text-sm text-n-crit">
        {t('dashboard.predictive.loadError')}
      </div>
    );
  }

  if (isLoading) {
    return (
      <div
        role="status"
        aria-busy="true"
        className="rounded-card border border-n-border bg-n-panel p-5"
        aria-label={t('common.loading')}
      >
        <Skeleton />
      </div>
    );
  }

  const trustedParts = Array.isArray(data?.highRiskParts)
    ? data.highRiskParts.filter((part): part is HighRiskPart & { confidence: number; provenance: PredictionProvenance } =>
        hasTrustMetadata(part)
        && Number.isFinite(part.riskPercent)
        && part.riskPercent >= 0
        && part.riskPercent <= 100
      )
    : [];
  const trustedForecast = data?.costForecast
    && typeof data.costForecast.forecastedCost === 'number'
    && Number.isFinite(data.costForecast.forecastedCost)
    && data.costForecast.forecastedCost >= 0
    && hasTrustMetadata(data.costForecast)
      ? data.costForecast as CostForecast & { provenance: PredictionProvenance }
      : null;
  const trustedRecommendations = Array.isArray(data?.pmRecommendations)
    ? data.pmRecommendations.filter((recommendation): recommendation is PMRecommendation & { confidence: number; provenance: PredictionProvenance } =>
        hasTrustMetadata(recommendation)
      )
    : [];
  const technicians = Array.isArray(data?.technicianWorkload) ? data.technicianWorkload : [];
  const hasMissingPredictions = trustedParts.length === 0
    || !trustedForecast
    || trustedRecommendations.length === 0;

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      {trustedParts.length > 0 && <EquipmentHealthCard parts={trustedParts} />}
      {trustedForecast && <CostForecastCard forecast={trustedForecast} />}
      {trustedRecommendations.length > 0 && <PMOptimizationCard recommendations={trustedRecommendations} />}
      {technicians.length > 0 && <WorkloadCard technicians={technicians} />}
      {hasMissingPredictions && <PrerequisiteState />}
    </div>
  );
}
