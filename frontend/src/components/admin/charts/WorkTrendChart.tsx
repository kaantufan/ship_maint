import { motion } from 'framer-motion';
import {
    ComposedChart,
    Bar,
    Line,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer,
    Legend,
} from 'recharts';

interface WorkTrendDataPoint {
    date: string;
    created: number;
    completed: number;
    completionRate: number;
}

interface WorkTrendChartProps {
    data: WorkTrendDataPoint[];
    className?: string;
}

function WorkTrendChart({
    data,
    className = '',
}: WorkTrendChartProps) {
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
            transition={{ duration: 0.4, delay: 0.1 }}
        >
            {/* Header */}
            <div className="mb-6">
                <h3 className="text-base font-semibold text-zinc-100">Work Trend</h3>
                <p className="text-sm text-zinc-500">Daily work creation and completion rate</p>
            </div>

            {/* Chart */}
            <div className="h-[300px]">
                <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={data} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
                        <XAxis
                            dataKey="date"
                            tick={{ fill: '#71717a', fontSize: 12 }}
                            tickLine={false}
                            axisLine={{ stroke: 'rgba(255,255,255,0.1)' }}
                        />
                        <YAxis
                            yAxisId="left"
                            tick={{ fill: '#71717a', fontSize: 12 }}
                            tickLine={false}
                            axisLine={{ stroke: 'rgba(255,255,255,0.1)' }}
                        />
                        <YAxis
                            yAxisId="right"
                            orientation="right"
                            domain={[0, 100]}
                            tick={{ fill: '#71717a', fontSize: 12 }}
                            tickLine={false}
                            axisLine={{ stroke: 'rgba(255,255,255,0.1)' }}
                            tickFormatter={(value) => `${value}%`}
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
                        <Legend
                            wrapperStyle={{ paddingTop: '20px' }}
                            iconType="circle"
                        />
                        <Bar
                            yAxisId="left"
                            dataKey="created"
                            name="Created"
                            fill="#f59e0b"
                            fillOpacity={0.8}
                            radius={[4, 4, 0, 0]}
                            animationDuration={1000}
                        />
                        <Bar
                            yAxisId="left"
                            dataKey="completed"
                            name="Completed"
                            fill="#10b981"
                            fillOpacity={0.8}
                            radius={[4, 4, 0, 0]}
                            animationDuration={1000}
                        />
                        <Line
                            yAxisId="right"
                            type="monotone"
                            dataKey="completionRate"
                            name="Completion Rate %"
                            stroke="#a855f7"
                            strokeWidth={3}
                            dot={{ fill: '#a855f7', strokeWidth: 0, r: 4 }}
                            animationDuration={1500}
                        />
                    </ComposedChart>
                </ResponsiveContainer>
            </div>
        </motion.div>
    );
}

export { WorkTrendChart, type WorkTrendChartProps };
