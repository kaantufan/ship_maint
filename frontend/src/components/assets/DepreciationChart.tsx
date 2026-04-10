import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { LineChart, Line, XAxis, YAxis, ResponsiveContainer, Tooltip } from 'recharts';
import { Card } from '../ui';

interface DepreciationData {
  year: number;
  bookValue: number;
  accumulatedDepreciation: number;
}

interface DepreciationChartProps {
  purchasePrice: number;
  salvageValue: number;
  usefulLifeYears: number;
  depreciationMethod: 'LINEAR' | 'DECLINING_BALANCE';
  className?: string;
}

export default function DepreciationChart({
  purchasePrice,
  salvageValue,
  usefulLifeYears,
  depreciationMethod,
  className
}: DepreciationChartProps) {
  const { t } = useTranslation();

  const data = useMemo<DepreciationData[]>(() => {
    const chartData: DepreciationData[] = [];
    
    if (depreciationMethod === 'LINEAR') {
      // Linear: (Cost - Salvage) / Life
      const annualDepreciation = (purchasePrice - salvageValue) / usefulLifeYears;
      
      for (let year = 0; year <= usefulLifeYears; year++) {
        const accumulatedDepreciation = annualDepreciation * year;
        const bookValue = purchasePrice - accumulatedDepreciation;
        
        chartData.push({
          year,
          bookValue: Math.max(bookValue, salvageValue),
          accumulatedDepreciation: Math.min(accumulatedDepreciation, purchasePrice - salvageValue)
        });
      }
    } else {
      // Declining Balance: rate = 2 / Life
      const rate = 2 / usefulLifeYears;
      let bookValue = purchasePrice;
      let accumulatedDepreciation = 0;
      
      for (let year = 0; year <= usefulLifeYears; year++) {
        if (year === 0) {
          chartData.push({ year, bookValue, accumulatedDepreciation });
        } else {
          const yearlyDepreciation = bookValue * rate;
          bookValue = Math.max(bookValue - yearlyDepreciation, salvageValue);
          accumulatedDepreciation = purchasePrice - bookValue;
          
          chartData.push({
            year,
            bookValue,
            accumulatedDepreciation
          });
        }
      }
    }
    
    return chartData;
  }, [purchasePrice, salvageValue, usefulLifeYears, depreciationMethod]);

  return (
    <Card variant="elevated" className={className}>
      <div className="p-4 border-b border-[rgb(var(--n-border))]/30">
        <h3 className="text-sm font-semibold text-[rgb(var(--n-text-0))]">
          {t('assets.depreciation.title')}
        </h3>
        <p className="text-xs text-[rgb(var(--n-muted))]">
          {t(`assets.depreciation.method.${depreciationMethod}`)}
        </p>
      </div>
      
      <div className="p-4 h-64">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data}>
            <XAxis 
              dataKey="year" 
              tickFormatter={(year) => `Y${year}`}
              tick={{ fontSize: 10, fill: 'rgb(var(--n-muted))' }}
            />
            <YAxis 
              tickFormatter={(value) => `$${(value / 1000).toFixed(0)}k`}
              tick={{ fontSize: 10, fill: 'rgb(var(--n-muted))' }}
            />
            <Tooltip 
              formatter={(value) => [`$${(value as number)?.toLocaleString() || 0}`, '']}
              contentStyle={{
                backgroundColor: 'rgb(var(--n-panel))',
                border: '1px solid rgb(var(--n-border))',
                borderRadius: '8px'
              }}
            />
            <Line 
              type="monotone" 
              dataKey="bookValue" 
              stroke="rgb(var(--n-accent))" 
              strokeWidth={2}
              name={t('assets.depreciation.bookValue')}
              dot={false}
            />
            <Line 
              type="monotone" 
              dataKey="accumulatedDepreciation" 
              stroke="rgb(var(--n-warn))" 
              strokeWidth={2}
              name={t('assets.depreciation.accumulated')}
              dot={false}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
      
      <div className="p-4 border-t border-[rgb(var(--n-border))]/30">
        <div className="grid grid-cols-3 gap-4 text-center">
          <div>
            <p className="text-xs text-[rgb(var(--n-muted))]">{t('assets.depreciation.initial')}</p>
            <p className="text-sm font-semibold text-[rgb(var(--n-text-0))]">
              ${purchasePrice.toLocaleString()}
            </p>
          </div>
          <div>
            <p className="text-xs text-[rgb(var(--n-muted))]">{t('assets.depreciation.salvage')}</p>
            <p className="text-sm font-semibold text-[rgb(var(--n-ok))]">
              ${salvageValue.toLocaleString()}
            </p>
          </div>
          <div>
            <p className="text-xs text-[rgb(var(--n-muted))]">{t('assets.depreciation.total')}</p>
            <p className="text-sm font-semibold text-[rgb(var(--n-warn))]">
              ${(purchasePrice - salvageValue).toLocaleString()}
            </p>
          </div>
        </div>
      </div>
    </Card>
  );
}
