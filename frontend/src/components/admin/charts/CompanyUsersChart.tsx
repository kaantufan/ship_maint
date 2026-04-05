import { motion } from 'framer-motion';
import {
    BarChart,
    Bar,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer,
    Cell,
} from 'recharts';

interface CompanyDataPoint {
    company: string;
    users: number;
}

interface CompanyUsersChartProps {
    data: CompanyDataPoint[];
    maxBars?: number;
    className?: string;
}

function CompanyUsersChart({
    data,
    maxBars = 8,
    className = '',
}: CompanyUsersChartProps) {
    // Sort by users desc and take top N
    const sortedData = [...data]
        .sort((a, b) => b.users - a.users)
        .slice(0, maxBars);

    // Generate colors based on rank
    const getBarColor = (index: number) => {
        if (index === 0) return '#f59e0b'; // Gold for #1
        if (index === 1) return '#a1a1aa'; // Silver for #2
        if (index === 2) return '#92400e'; // Bronze for #3
        return '#3f3f46'; // Zinc for others
    };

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
            transition={{ duration: 0.4, delay: 0.3 }}
        >
            {/* Header */}
            <div className="mb-6">
                <h3 className="text-base font-semibold text-zinc-100">Top Companies</h3>
                <p className="text-sm text-zinc-500">Companies by user count</p>
            </div>

            {/* Chart */}
            <div className="h-[300px]">
                <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                        data={sortedData}
                        layout="vertical"
                        margin={{ top: 5, right: 30, left: 20, bottom: 5 }}
                    >
                        <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" horizontal={false} />
                        <XAxis
                            type="number"
                            tick={{ fill: '#71717a', fontSize: 12 }}
                            tickLine={false}
                            axisLine={{ stroke: 'rgba(255,255,255,0.1)' }}
                        />
                        <YAxis
                            type="category"
                            dataKey="company"
                            tick={{ fill: '#a1a1aa', fontSize: 11 }}
                            tickLine={false}
                            axisLine={{ stroke: 'rgba(255,255,255,0.1)' }}
                            width={100}
                        />
                        <Tooltip
                            cursor={{ fill: 'rgba(255,255,255,0.05)' }}
                            contentStyle={{
                                backgroundColor: '#18181b',
                                border: '1px solid rgba(255,255,255,0.1)',
                                borderRadius: '8px',
                                color: '#fafafa',
                            }}
                        />
                        <Bar
                            dataKey="users"
                            radius={[0, 4, 4, 0]}
                            animationDuration={1000}
                        >
                            {sortedData.map((_, index) => (
                                <Cell
                                    key={`cell-${index}`}
                                    fill={getBarColor(index)}
                                />
                            ))}
                        </Bar>
                    </BarChart>
                </ResponsiveContainer>
            </div>

            {/* Rank indicators */}
            <div className="flex items-center justify-center gap-4 mt-4">
                <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-amber-500" />
                    <span className="text-xs text-zinc-500">1st</span>
                </div>
                <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-zinc-400" />
                    <span className="text-xs text-zinc-500">2nd</span>
                </div>
                <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-amber-800" />
                    <span className="text-xs text-zinc-500">3rd</span>
                </div>
            </div>
        </motion.div>
    );
}

export { CompanyUsersChart, type CompanyUsersChartProps };
