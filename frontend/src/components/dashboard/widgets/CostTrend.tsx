import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Card, Select } from '../../ui';
import { WidgetProps } from '../types';
import { useFacilityStore } from '../../../store/facilityStore';
import { workOrdersAPI } from '../../../services/api';
import { CircleNotch as Loader2, TrendUp as TrendingUp, TrendDown as TrendingDown, CurrencyDollar as DollarSign } from '@phosphor-icons/react';
import { BarChart, Bar, XAxis, YAxis, ResponsiveContainer, Tooltip, LineChart, Line } from 'recharts';
import { useState } from 'react';

const PERIODS = [
  { value: '7d', label: 'Last 7 Days' },
  { value: '30d', label: 'Last 30 Days' },
  { value: '90d', label: 'Last 90 Days' },
  { value: '1y', label: 'Last Year' }
];

export default function CostTrend({ config, className }: WidgetProps) {
  const { t } = useTranslation();
  const currentFacility = useFacilityStore((s) => s.currentFacility);
  const [period, setPeriod] = useState(config?.period || '30d');
  
  const { data, isLoading } = useQuery({
    queryKey: ['costTrends', currentFacility?.id, period, config?.groupBy],
    queryFn: () => workOrdersAPI.getAll({ facilityId: currentFacility?.id, period, groupBy: config?.groupBy || 'category', includeCosts: 'true' }),
    refetchInterval: 300000
  });

  if (isLoading) {
    return (
      <Card variant="elevated" className={`h-full flex items-center justify-center ${className}`}>
        <Loader2 className="w-6 h-6 animate-spin text-[rgb(var(--n-accent))]" />
      </Card>
    );
  }

  const costs = data?.data || [];
  const totalCost = costs.reduce((sum: number, c: any) => sum + (c.cost || 0), 0);
  const trend = data?.trend || 0;
  
  const TrendIcon = trend >= 0 ? TrendingUp : TrendingDown;
  const trendColor = trend >= 0 ? 'text-[rgb(var(--n-crit))]' : 'text-[rgb(var(--n-ok))]';

  return (
    <Card variant="elevated" className={`h-full flex flex-col ${className}`}>
      <div className="p-4 border-b border-[rgb(var(--n-border))]/30">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <DollarSign className="w-5 h-5 text-[rgb(var(--n-accent))]" />
            <div>
              <h3 className="text-sm font-semibold text-[rgb(var(--n-text-0))]">
                {t('dashboard.widgets.costTrend.title')}
              </h3>
              <p className="text-xs text-[rgb(var(--n-muted))]">
                {t('dashboard.widgets.costTrend.subtitle')}
              </p>
            </div>
          </div>
          <Select
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
            className="text-xs"
          >
            {PERIODS.map(p => (
              <option key={p.value} value={p.value}>{p.label}</option>
            ))}
          </Select>
        </div>
      </div>
      
      <div className="flex items-center gap-4 p-4 border-b border-[rgb(var(--n-border))]/20">
        <div className="flex-1">
          <p className="text-xs text-[rgb(var(--n-muted))]">{t('dashboard.widgets.costTrend.total')}</p>
          <p className="text-2xl font-bold text-[rgb(var(--n-text-0))]">
            ${totalCost.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
          </p>
        </div>
        <div className="flex items-center gap-1">
          <TrendIcon className={`w-4 h-4 ${trendColor}`} />
          <span className={`text-sm font-medium ${trendColor}`}>
            {Math.abs(trend).toFixed(1)}%
          </span>
        </div>
      </div>
      
      <div className="flex-1 p-4 min-h-0">
        {config?.groupBy === 'time' ? (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={costs}>
              <XAxis 
                dataKey="label" 
                tick={{ fontSize: 10, fill: 'rgb(var(--n-muted))' }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis 
                tick={{ fontSize: 10, fill: 'rgb(var(--n-muted))' }}
                axisLine={false}
                tickLine={false}
                tickFormatter={(v) => `$${v/1000}k`}
                width={50}
              />
              <Tooltip 
                formatter={(value) => [`$${(value as number).toLocaleString()}`, t('common.cost')]}
                contentStyle={{
                  backgroundColor: 'rgb(var(--n-panel))',
                  border: '1px solid rgb(var(--n-border))',
                  borderRadius: '8px'
                }}
              />
              <Line 
                type="monotone" 
                dataKey="cost" 
                stroke="rgb(var(--n-accent))" 
                strokeWidth={2}
                dot={{ fill: 'rgb(var(--n-accent))', r: 3 }}
              />
            </LineChart>
          </ResponsiveContainer>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={costs} layout="vertical" margin={{ left: 80 }}>
              <XAxis type="number" hide />
              <YAxis 
                type="category" 
                dataKey="category" 
                width={70}
                tick={{ fontSize: 10, fill: 'rgb(var(--n-text-1))' }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip 
                formatter={(value) => [`$${(value as number).toLocaleString()}`, t('common.cost')]}
                contentStyle={{
                  backgroundColor: 'rgb(var(--n-panel))',
                  border: '1px solid rgb(var(--n-border))',
                  borderRadius: '8px'
                }}
              />
              <Bar dataKey="cost" fill="rgb(var(--n-accent))" radius={[0, 4, 4, 0]} maxBarSize={30} />
            </BarChart>
          </ResponsiveContainer>
        )}
      </div>
    </Card>
  );
}
