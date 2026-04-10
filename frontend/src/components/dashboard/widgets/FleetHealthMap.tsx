import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Card, Badge } from '../../ui';
import { WidgetProps } from '../types';
import { useFacilityStore } from '../../../store/facilityStore';
import { partsAPI, sensorAPI } from '../../../services/api';
import { CircleNotch as Loader2, Warning as AlertTriangle, CheckCircle as CheckCircle2, WarningCircle as AlertCircle } from '@phosphor-icons/react';

interface HealthItem {
  id: string;
  name: string;
  system: string;
  health: number;
  status: 'healthy' | 'warning' | 'critical';
  alerts: string[];
}

export default function FleetHealthMap({ config, className }: WidgetProps) {
  const { t } = useTranslation();
  const currentFacility = useFacilityStore((s) => s.currentFacility);
  
  const { data: partsData, isLoading: partsLoading } = useQuery({
    queryKey: ['partsHealth', currentFacility?.id],
    queryFn: () => partsAPI.getAll({ facilityId: currentFacility?.id || '', includeHealth: 'true' }),
    refetchInterval: 60000
  });

  const { data: sensorsData, isLoading: sensorsLoading } = useQuery({
    queryKey: ['sensorLatest', currentFacility?.id],
    queryFn: () => sensorAPI.getLatest(currentFacility?.id),
    refetchInterval: 30000
  });

  const isLoading = partsLoading || sensorsLoading;

  if (isLoading) {
    return (
      <Card variant="elevated" className={`h-full flex items-center justify-center ${className}`}>
        <Loader2 className="w-6 h-6 animate-spin text-[rgb(var(--n-accent))]" />
      </Card>
    );
  }

  const parts = partsData?.data || [];
  const sensors = sensorsData?.data || [];
  
  // Calculate health based on parts data and sensor readings
  const healthItems: HealthItem[] = parts.map((part: any) => {
    const partSensors = sensors.filter((s: any) => s.partId === part.id);
    const hasCritical = partSensors.some((s: any) => s.status === 'CRITICAL');
    const hasWarning = partSensors.some((s: any) => s.status === 'WARNING');
    
    let health = part.healthScore || 100;
    let status: HealthItem['status'] = 'healthy';
    const alerts: string[] = [];

    if (hasCritical) {
      health = Math.min(health, 40);
      status = 'critical';
      alerts.push(t('dashboard.widgets.fleetHealth.criticalSensor'));
    } else if (hasWarning) {
      health = Math.min(health, 70);
      status = 'warning';
      alerts.push(t('dashboard.widgets.fleetHealth.warningSensor'));
    }

    if (part.daysUntilMaintenance && part.daysUntilMaintenance < 7) {
      alerts.push(t('dashboard.widgets.fleetHealth.maintenanceSoon', { days: part.daysUntilMaintenance }));
    }

    return {
      id: part.id,
      name: part.name,
      system: part.system?.name || 'Other',
      health,
      status,
      alerts
    };
  });

  const groupBy = config?.groupBy || 'system';
  const grouped = healthItems.reduce((acc, item) => {
    const key = (item as any)[groupBy] || 'Other';
    if (!acc[key]) acc[key] = [];
    acc[key].push(item);
    return acc;
  }, {} as Record<string, HealthItem[]>);

  const getHealthIcon = (status: HealthItem['status']) => {
    switch (status) {
      case 'healthy': return <CheckCircle2 className="w-4 h-4 text-[rgb(var(--n-ok))]" />;
      case 'warning': return <AlertCircle className="w-4 h-4 text-[rgb(var(--n-warn))]" />;
      case 'critical': return <AlertTriangle className="w-4 h-4 text-[rgb(var(--n-crit))]" />;
    }
  };

  return (
    <Card variant="elevated" className={`h-full flex flex-col ${className}`}>
      <div className="p-4 border-b border-[rgb(var(--n-border))]/30">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-[rgb(var(--n-text-0))]">
              {t('dashboard.widgets.fleetHealth.title')}
            </h3>
            <p className="text-xs text-[rgb(var(--n-muted))]">
              {t('dashboard.widgets.fleetHealth.subtitle', { count: healthItems.length })}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="success" dot>
              {healthItems.filter(i => i.status === 'healthy').length}
            </Badge>
            <Badge variant="warning" dot>
              {healthItems.filter(i => i.status === 'warning').length}
            </Badge>
            <Badge variant="danger" dot>
              {healthItems.filter(i => i.status === 'critical').length}
            </Badge>
          </div>
        </div>
      </div>
      
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {Object.entries(grouped).map(([group, items]) => (
          <div key={group} className="space-y-2">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[rgb(var(--n-muted))]">
              {group}
            </h4>
            <div className="space-y-2">
              {items.map(item => (
                <div 
                  key={item.id}
                  className="flex items-center gap-3 p-3 rounded-lg bg-[rgb(var(--n-panel-alt))]/30 hover:bg-[rgb(var(--n-panel-alt))]/50 transition-colors"
                >
                  {getHealthIcon(item.status)}
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-[rgb(var(--n-text-0))] truncate">
                      {item.name}
                    </p>
                    <div className="flex items-center gap-2 mt-1">
                      <div className="flex-1 h-1.5 bg-[rgb(var(--n-border))] rounded-full overflow-hidden">
                        <div 
                          className={`h-full rounded-full ${
                            item.status === 'healthy' ? 'bg-[rgb(var(--n-ok))]' :
                            item.status === 'warning' ? 'bg-[rgb(var(--n-warn))]' :
                            'bg-[rgb(var(--n-crit))]'
                          }`}
                          style={{ width: `${item.health}%` }}
                        />
                      </div>
                      <span className="text-xs font-medium text-[rgb(var(--n-muted))]">
                        {item.health}%
                      </span>
                    </div>
                    {config?.showAlerts && item.alerts.length > 0 && (
                      <p className="text-xs text-[rgb(var(--n-crit))] mt-1 truncate">
                        {item.alerts[0]}
                      </p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}
