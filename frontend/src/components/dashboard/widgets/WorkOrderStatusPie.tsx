import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { PieChart, Pie, Cell, ResponsiveContainer, Legend, Tooltip } from 'recharts';
import { Card } from '../../ui';
import { WidgetProps } from '../types';
import { useFacilityStore } from '../../../store/facilityStore';
import { workOrdersAPI } from '../../../services/api';
import { CircleNotch as Loader2 } from '@phosphor-icons/react';

const COLORS = {
  OPEN: 'rgb(var(--n-accent))',
  IN_PROGRESS: 'rgb(var(--n-warn))',
  COMPLETED: 'rgb(var(--n-ok))',
  CANCELLED: 'rgb(var(--n-muted))',
  ON_HOLD: 'rgb(var(--n-accent-light))'
};

export default function WorkOrderStatusPie({ config, className }: WidgetProps) {
  const { t } = useTranslation();
  const currentFacility = useFacilityStore((s) => s.currentFacility);
  
  const { data, isLoading } = useQuery({
    queryKey: ['workOrderStats', currentFacility?.id],
    queryFn: () => workOrdersAPI.getStats(),
    refetchInterval: 60000
  });

  if (isLoading) {
    return (
      <Card variant="elevated" className={`h-full flex items-center justify-center ${className}`}>
        <Loader2 className="w-6 h-6 animate-spin text-[rgb(var(--n-accent))]" />
      </Card>
    );
  }

  const stats = data?.data || {};
  const chartData = [
    { name: t('workOrders.status.OPEN'), value: stats.open || 0, key: 'OPEN' },
    { name: t('workOrders.status.IN_PROGRESS'), value: stats.inProgress || 0, key: 'IN_PROGRESS' },
    { name: t('workOrders.status.COMPLETED'), value: stats.completed || 0, key: 'COMPLETED' },
    { name: t('workOrders.status.ON_HOLD'), value: stats.onHold || 0, key: 'ON_HOLD' },
    { name: t('workOrders.status.CANCELLED'), value: stats.cancelled || 0, key: 'CANCELLED' }
  ].filter(d => d.value > 0);

  const total = chartData.reduce((sum, d) => sum + d.value, 0);

  return (
    <Card variant="elevated" className={`h-full flex flex-col ${className}`}>
      <div className="p-4 border-b border-[rgb(var(--n-border))]/30">
        <h3 className="text-sm font-semibold text-[rgb(var(--n-text-0))]">
          {t('dashboard.widgets.workOrderStatus.title')}
        </h3>
        <p className="text-xs text-[rgb(var(--n-muted))]">
          {t('dashboard.widgets.workOrderStatus.total', { count: total })}
        </p>
      </div>
      
      <div className="flex-1 p-4 min-h-0">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={chartData}
              cx="50%"
              cy="50%"
              innerRadius={60}
              outerRadius={80}
              paddingAngle={2}
              dataKey="value"
            >
              {chartData.map((entry) => (
                <Cell 
                  key={entry.key} 
                  fill={COLORS[entry.key as keyof typeof COLORS] || 'rgb(var(--n-muted))'} 
                />
              ))}
            </Pie>
            <Tooltip 
              contentStyle={{
                backgroundColor: 'rgb(var(--n-panel))',
                border: '1px solid rgb(var(--n-border))',
                borderRadius: '8px'
              }}
            />
            {config?.showLegend !== false && (
              <Legend 
                verticalAlign="bottom" 
                height={36}
                iconType="circle"
                wrapperStyle={{ fontSize: '11px' }}
              />
            )}
          </PieChart>
        </ResponsiveContainer>
      </div>
    </Card>
  );
}
