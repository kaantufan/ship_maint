import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Card, Badge } from '../../ui';
import { WidgetProps } from '../types';
import { useFacilityStore } from '../../../store/facilityStore';
import { predictionAPI } from '../../../services/api';
import { CircleNotch as Loader2, Brain, Warning as AlertTriangle, Clock, Calendar, TrendUp as TrendingUp, Wrench } from '@phosphor-icons/react';
import { format } from 'date-fns';
import { enUS } from 'date-fns/locale';

interface Prediction {
  id: string;
  partId: string;
  partName: string;
  predictionType: 'MTBF' | 'FAILURE_PROBABILITY' | 'RUL' | 'COST_FORECAST';
  value: number;
  unit?: string;
  confidence: number;
  nextFailureDate?: string;
  recommendedAction?: string;
}

const PREDICTION_CONFIG = {
  MTBF: {
    icon: Clock,
    color: 'text-[rgb(var(--n-accent))]',
    bgColor: 'bg-[rgb(var(--n-accent))]/10',
    label: 'predictions.types.MTBF'
  },
  FAILURE_PROBABILITY: {
    icon: AlertTriangle,
    color: 'text-[rgb(var(--n-crit))]',
    bgColor: 'bg-[rgb(var(--n-crit))]/10',
    label: 'predictions.types.FAILURE_PROBABILITY'
  },
  RUL: {
    icon: Calendar,
    color: 'text-[rgb(var(--n-warn))]',
    bgColor: 'bg-[rgb(var(--n-warn))]/10',
    label: 'predictions.types.RUL'
  },
  COST_FORECAST: {
    icon: TrendingUp,
    color: 'text-[rgb(var(--n-ok))]',
    bgColor: 'bg-[rgb(var(--n-ok))]/10',
    label: 'predictions.types.COST_FORECAST'
  }
};

export default function PredictionCards({ config, className }: WidgetProps) {
  const { t } = useTranslation();
  const currentFacility = useFacilityStore((s) => s.currentFacility);
  
  const { data, isLoading } = useQuery({
    queryKey: ['predictions', currentFacility?.id],
    queryFn: () => predictionAPI.getAll(currentFacility?.id),
    refetchInterval: 600000
  });

  if (isLoading) {
    return (
      <Card variant="elevated" className={`h-full flex items-center justify-center ${className}`}>
        <Loader2 className="w-6 h-6 animate-spin text-[rgb(var(--n-accent))]" />
      </Card>
    );
  }

  const predictions: Prediction[] = data?.data || [];
  
  const filteredPredictions = predictions.filter(p => {
    if (config?.showMTBF && p.predictionType === 'MTBF') return true;
    if (config?.showFailureProbability && p.predictionType === 'FAILURE_PROBABILITY') return true;
    if (config?.showRUL && p.predictionType === 'RUL') return true;
    if (config?.showCostForecast && p.predictionType === 'COST_FORECAST') return true;
    return !(config?.showMTBF || config?.showFailureProbability || config?.showRUL || config?.showCostForecast);
  }).slice(0, 5);

  return (
    <Card variant="elevated" className={`h-full flex flex-col ${className}`}>
      <div className="p-4 border-b border-[rgb(var(--n-border))]/30">
        <div className="flex items-center gap-2">
          <Brain className="w-5 h-5 text-[rgb(var(--n-accent))]" />
          <div>
            <h3 className="text-sm font-semibold text-[rgb(var(--n-text-0))]">
              {t('dashboard.widgets.predictions.title')}
            </h3>
            <p className="text-xs text-[rgb(var(--n-muted))]">
              {t('dashboard.widgets.predictions.subtitle')}
            </p>
          </div>
        </div>
      </div>
      
      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {filteredPredictions.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-center">
            <Brain className="w-10 h-10 text-[rgb(var(--n-muted))] mb-3" />
            <p className="text-sm font-medium text-[rgb(var(--n-text-0))]">
              {t('dashboard.widgets.predictions.noData')}
            </p>
            <p className="text-xs text-[rgb(var(--n-muted))] mt-1">
              {t('dashboard.widgets.predictions.moreDataNeeded')}
            </p>
          </div>
        ) : (
          filteredPredictions.map((prediction) => {
            const predConfig = PREDICTION_CONFIG[prediction.predictionType];
            const Icon = predConfig.icon;
            
            return (
              <div 
                key={prediction.id}
                className="p-3 rounded-lg bg-[rgb(var(--n-panel-alt))]/30 hover:bg-[rgb(var(--n-panel-alt))]/50 transition-colors"
              >
                <div className="flex items-start gap-3">
                  <div className={`w-8 h-8 rounded-lg ${predConfig.bgColor} flex items-center justify-center flex-shrink-0`}>
                    <Icon className={`w-4 h-4 ${predConfig.color}`} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between">
                      <p className="text-xs text-[rgb(var(--n-muted))] truncate">
                        {prediction.partName}
                      </p>
                      <Badge variant={prediction.confidence > 0.8 ? 'success' : prediction.confidence > 0.5 ? 'warning' : 'default'} size="sm">
                        {Math.round(prediction.confidence * 100)}%
                      </Badge>
                    </div>
                    
                    <p className="text-sm font-semibold text-[rgb(var(--n-text-0))] mt-1">
                      {prediction.predictionType === 'FAILURE_PROBABILITY' ? (
                        <span className={prediction.value > 0.7 ? 'text-[rgb(var(--n-crit))]' : prediction.value > 0.4 ? 'text-[rgb(var(--n-warn))]' : 'text-[rgb(var(--n-ok))]'}>
                          {Math.round(prediction.value * 100)}% {t('predictions.failureProbability')}
                        </span>
                      ) : prediction.predictionType === 'MTBF' ? (
                        <span>
                          {Math.round(prediction.value)} {prediction.unit || 'hours'} {t('predictions.mtbf')}
                        </span>
                      ) : (
                        <span>
                          {prediction.value.toLocaleString()} {prediction.unit}
                        </span>
                      )}
                    </p>
                    
                    {prediction.nextFailureDate && (
                      <p className="text-xs text-[rgb(var(--n-crit))] mt-1 flex items-center gap-1">
                        <Calendar className="w-3 h-3" />
                        {t('predictions.estimatedFailure')}: {format(new Date(prediction.nextFailureDate), 'MMM d', { locale: enUS })}
                      </p>
                    )}
                    
                    {prediction.recommendedAction && (
                      <div className="flex items-start gap-1 mt-2 pt-2 border-t border-[rgb(var(--n-border))]/20">
                        <Wrench className="w-3 h-3 text-[rgb(var(--n-accent))] mt-0.5" />
                        <p className="text-xs text-[rgb(var(--n-accent))]">
                          {prediction.recommendedAction}
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </Card>
  );
}
