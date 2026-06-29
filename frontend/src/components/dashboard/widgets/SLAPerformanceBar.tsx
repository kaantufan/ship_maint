import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { BarChart, Bar, XAxis, YAxis, ResponsiveContainer, Tooltip, Cell } from 'recharts';
import { Card } from '../../ui';
import { WidgetProps } from '../types';
import { useFacilityStore } from '../../../store/facilityStore';
import { slaAPI } from '../../../services/api';
import { CircleNotch as Loader2 } from '@phosphor-icons/react';

export default function SLAPerformanceBar({ config, className }: WidgetProps) {
  const { t } = useTranslation();
  const currentFacility = useFacilityStore((s) => s.currentFacility);
  
  const { data, isLoading } = useQuery({
    queryKey: ['slaPerformance', currentFacility?.id, config?.timeRange],
    queryFn: () => slaAPI.getPerformance(currentFacility?.id, config?.timeRange || '7d'),
    refetchInterval: 300000
  });

  if (isLoading) {
    return (
      <Card variant="elevated" className={`h-full flex items-center justify-center ${className}`}>
        <Loader2 className="w-6 h-6 animate-spin text-[rgb(var(--n-accent))]" />
      </Card>
    );
  }

  const performance = data?.data || [];
  
  const chartData = performance.map((p: any) => ({
    name: p.metric,
    value: p.complianceRate,
    target: p.target,
    color: p.complianceRate >= p.target ? 'rgb(var(--n-ok))' : p.complianceRate >= p.target * 0.8 ? 'rgb(var(--n-warn))' : 'rgb(var(--n-crit))'
  }));

  return (
    <Card variant="elevated" className={`h-full flex flex-col ${className}`}>
      <div className="p-4 border-b border-[rgb(var(--n-border))]/30">
        <h3 className="text-sm font-semibold text-[rgb(var(--n-text-0))]">
          {t('dashboard.widgets.slaPerformance.title')}
        </h3>
        <p className="text-xs text-[rgb(var(--n-muted))]">
          {t('dashboard.widgets.slaPerformance.subtitle')}
        </p>
      </div>
      
      <div className="flex-1 p-4 min-h-0">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={chartData} layout="vertical" margin={{ left: 80 }}>
            <XAxis type="number" domain={[0, 100]} hide />
            <YAxis 
              type="category" 
              dataKey="name" 
              width={70}
              tick={{ fontSize: 11, fill: 'rgb(var(--n-text-1))' }}
              axisLine={false}
              tickLine={false}
            />
            <Tooltip 
              formatter={(value) => [`${(value as number).toFixed(1)}%`, t('dashboard.widgets.slaPerformance.compliance')]}
              contentStyle={{
                backgroundColor: 'rgb(var(--n-panel))',
                border: '1px solid rgb(var(--n-border))',
                borderRadius: '8px'
              }}
            />
            <Bar dataKey="value" radius={[0, 4, 4, 0]} maxBarSize={30}>
              {chartData.map((entry: any, index: number) => (
                <Cell key={`cell-${index}`} fill={entry.color} />
              ))}
            </Bar>
            {config?.showTargets && (
              <Bar dataKey="target" fill="transparent" stroke="rgb(var(--n-muted))" strokeDasharray="4 4" radius={[0, 4, 4, 0]} />
            )}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </Card>
  );
}
