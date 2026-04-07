import React from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  type TooltipProps,
} from 'recharts';

interface AreaConfig {
  dataKey: string;
  color: string;
  name: string;
  stackId?: string;
}

interface GodAreaChartProps {
  data: Record<string, unknown>[];
  areas: AreaConfig[];
  xAxisKey: string;
  height?: number;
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

const GodAreaChart: React.FC<GodAreaChartProps> = ({
  data,
  areas,
  xAxisKey,
  height = 300,
}) => {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data}>
        <defs>
          {areas.map((area) => (
            <linearGradient
              key={`grad-${area.dataKey}`}
              id={`gradient-${area.dataKey}`}
              x1="0"
              y1="0"
              x2="0"
              y2="1"
            >
              <stop offset="0%" stopColor={area.color} stopOpacity={0.3} />
              <stop offset="100%" stopColor={area.color} stopOpacity={0} />
            </linearGradient>
          ))}
        </defs>
        <CartesianGrid stroke="#334155" strokeDasharray="4 4" vertical={false} />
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
        <Tooltip content={<CustomTooltip />} />
        <Legend wrapperStyle={{ color: '#CBD5E1', fontSize: 12 }} />
        {areas.map((area) => (
          <Area
            key={area.dataKey}
            type="monotone"
            dataKey={area.dataKey}
            stroke={area.color}
            fill={`url(#gradient-${area.dataKey})`}
            name={area.name}
            stackId={area.stackId}
            strokeWidth={2}
          />
        ))}
      </AreaChart>
    </ResponsiveContainer>
  );
};

export default GodAreaChart;
