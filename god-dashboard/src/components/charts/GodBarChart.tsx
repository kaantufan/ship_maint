import React from 'react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  type TooltipProps,
} from 'recharts';

interface BarConfig {
  dataKey: string;
  color: string;
  name: string;
  stackId?: string;
}

interface GodBarChartProps {
  data: Record<string, unknown>[];
  bars: BarConfig[];
  xAxisKey: string;
  height?: number;
  layout?: 'vertical' | 'horizontal';
}

const CustomTooltip: React.FC<TooltipProps<number, string>> = ({
  active,
  payload,
  label,
}) => {
  if (!active || !payload?.length) return null;

  return (
    <div
      style={{
        background: 'rgba(15, 23, 42, 0.85)',
        backdropFilter: 'blur(12px)',
        border: '1px solid rgba(255, 255, 255, 0.08)',
        borderRadius: 8,
        padding: '10px 14px',
      }}
    >
      <p style={{ color: '#F8FAFC', fontSize: 12, marginBottom: 6 }}>{label}</p>
      {payload.map((entry) => (
        <p
          key={entry.dataKey}
          style={{ color: entry.color, fontSize: 12, margin: '2px 0' }}
        >
          {entry.name}: {entry.value}
        </p>
      ))}
    </div>
  );
};

const GodBarChart: React.FC<GodBarChartProps> = ({
  data,
  bars,
  xAxisKey,
  height = 300,
  layout = 'horizontal',
}) => {
  const isVertical = layout === 'vertical';

  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} layout={layout}>
        <CartesianGrid stroke="#334155" strokeDasharray="4 4" vertical={false} />
        {isVertical ? (
          <>
            <XAxis
              type="number"
              tick={{ fill: '#CBD5E1', fontSize: 12 }}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              dataKey={xAxisKey}
              type="category"
              tick={{ fill: '#CBD5E1', fontSize: 12 }}
              axisLine={false}
              tickLine={false}
              width={80}
            />
          </>
        ) : (
          <>
            <XAxis
              dataKey={xAxisKey}
              tick={{ fill: '#CBD5E1', fontSize: 12 }}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              tick={{ fill: '#CBD5E1', fontSize: 12 }}
              axisLine={false}
              tickLine={false}
            />
          </>
        )}
        <Tooltip content={<CustomTooltip />} />
        <Legend wrapperStyle={{ color: '#CBD5E1', fontSize: 12 }} />
        {bars.map((bar) => (
          <Bar
            key={bar.dataKey}
            dataKey={bar.dataKey}
            fill={bar.color}
            name={bar.name}
            stackId={bar.stackId}
            radius={[4, 4, 0, 0]}
          />
        ))}
      </BarChart>
    </ResponsiveContainer>
  );
};

export default GodBarChart;
