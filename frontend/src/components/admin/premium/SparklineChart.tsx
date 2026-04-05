import {
    AreaChart,
    Area,
    ResponsiveContainer,
} from 'recharts';
import type { FC } from 'react';

interface SparklineProps {
    data: number[];
    color?: string;
    height?: number;
    className?: string;
}

const SparklineChart: FC<SparklineProps> = ({
    data,
    color = '#f59e0b',
    height = 40,
    className = '',
}) => {
    const chartData = data.map((value, index) => ({ value, index }));

    return (
        <div className={className} style={{ height }} aria-hidden="true">
            <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 0, right: 0, bottom: 0, left: 0 }}>
                    <defs>
                        <linearGradient id={`sparklineGradient-${color.replace('#', '')}`} x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor={color} stopOpacity={0.3} />
                            <stop offset="95%" stopColor={color} stopOpacity={0} />
                        </linearGradient>
                    </defs>
                    <Area
                        type="monotone"
                        dataKey="value"
                        stroke={color}
                        strokeWidth={2}
                        fill={`url(#sparklineGradient-${color.replace('#', '')})`}
                        animationDuration={1500}
                    />
                </AreaChart>
            </ResponsiveContainer>
        </div>
    );
};

export default SparklineChart;
export type { SparklineProps as SparklineChartProps };
