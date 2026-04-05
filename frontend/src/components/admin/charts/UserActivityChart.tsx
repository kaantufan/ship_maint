import { useState } from 'react';
import { motion } from 'framer-motion';
import {
    AreaChart,
    Area,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer,
} from 'recharts';

interface ActivityDataPoint {
    date: string;
    dau: number;
    mau: number;
}

interface UserActivityChartProps {
    data: ActivityDataPoint[];
    className?: string;
}

type TimeRange = '7d' | '30d' | '90d';

function UserActivityChart({
    data,
    className = '',
}: UserActivityChartProps) {
    const [range, setRange] = useState<TimeRange>('30d');

    // Filter data based on range
    const filteredData = data.slice(-parseInt(range));

    return (
        <motion.div
            className={`
                rounded-xl
                bg-white/5 backdrop-blur-md
                border border-white/10
                p-5
                ${className}
            `}
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4 }}
        >
            {/* Header */}
            <div className="flex items-center justify-between mb-6">
                <div>
                    <h3 className="text-base font-semibold text-zinc-100">User Activity</h3>
                    <p className="text-sm text-zinc-500">Daily Active vs Monthly Active Users</p>
                </div>
                <div className="flex items-center gap-1 bg-white/5 rounded-lg p-1">
                    {(['7d', '30d', '90d'] as TimeRange[]).map((r) => (
                        <button
                            key={r}
                            onClick={() => setRange(r)}
                            className={`
                                px-3 py-1.5 text-xs font-medium rounded-md
                                transition-all duration-200
                                ${range === r
                                    ? 'bg-amber-500/20 text-amber-400'
                                    : 'text-zinc-500 hover:text-zinc-300'
                                }
                            `}
                        >
                            {r === '7d' ? '7 Days' : r === '30d' ? '30 Days' : '90 Days'}
                        </button>
                    ))}
                </div>
            </div>

            {/* Chart */}
            <div className="h-[300px]">
                <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={filteredData} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                        <defs>
                            <linearGradient id="dauGradient" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.3} />
                                <stop offset="95%" stopColor="#f59e0b" stopOpacity={0} />
                            </linearGradient>
                            <linearGradient id="mauGradient" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="5%" stopColor="#10b981" stopOpacity={0.2} />
                                <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                            </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
                        <XAxis
                            dataKey="date"
                            tick={{ fill: '#71717a', fontSize: 12 }}
                            tickLine={false}
                            axisLine={{ stroke: 'rgba(255,255,255,0.1)' }}
                        />
                        <YAxis
                            tick={{ fill: '#71717a', fontSize: 12 }}
                            tickLine={false}
                            axisLine={{ stroke: 'rgba(255,255,255,0.1)' }}
                        />
                        <Tooltip
                            contentStyle={{
                                backgroundColor: '#18181b',
                                border: '1px solid rgba(255,255,255,0.1)',
                                borderRadius: '8px',
                                color: '#fafafa',
                            }}
                            labelStyle={{ color: '#a1a1aa' }}
                        />
                        <Area
                            type="monotone"
                            dataKey="dau"
                            name="Daily Active"
                            stroke="#f59e0b"
                            strokeWidth={2}
                            fill="url(#dauGradient)"
                            animationDuration={1500}
                        />
                        <Area
                            type="monotone"
                            dataKey="mau"
                            name="Monthly Active"
                            stroke="#10b981"
                            strokeWidth={2}
                            fill="url(#mauGradient)"
                            animationDuration={1500}
                        />
                    </AreaChart>
                </ResponsiveContainer>
            </div>

            {/* Legend */}
            <div className="flex items-center justify-center gap-6 mt-4">
                <div className="flex items-center gap-2">
                    <span className="w-3 h-1 rounded-full bg-amber-500" />
                    <span className="text-xs text-zinc-400">Daily Active</span>
                </div>
                <div className="flex items-center gap-2">
                    <span className="w-3 h-1 rounded-full bg-emerald-500" />
                    <span className="text-xs text-zinc-400">Monthly Active</span>
                </div>
            </div>
        </motion.div>
    );
}

export { UserActivityChart, type UserActivityChartProps };
