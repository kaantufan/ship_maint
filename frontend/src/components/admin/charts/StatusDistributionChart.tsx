import { motion } from 'framer-motion';
import {
    PieChart,
    Pie,
    Cell,
    ResponsiveContainer,
    Tooltip,
} from 'recharts';

interface StatusDataPoint {
    name: string;
    value: number;
    color: string;
}

interface StatusDistributionChartProps {
    data: StatusDataPoint[];
    total?: number;
    className?: string;
}

function StatusDistributionChart({
    data,
    total,
    className = '',
}: StatusDistributionChartProps) {
    const computedTotal = total || data.reduce((acc, item) => acc + item.value, 0);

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
            transition={{ duration: 0.4, delay: 0.2 }}
        >
            {/* Header */}
            <div className="mb-6">
                <h3 className="text-base font-semibold text-zinc-100">Status Distribution</h3>
                <p className="text-sm text-zinc-500">Work orders by current status</p>
            </div>

            {/* Chart with center text */}
            <div className="relative h-[280px]">
                <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                        <Pie
                            data={data}
                            cx="50%"
                            cy="50%"
                            innerRadius={70}
                            outerRadius={100}
                            paddingAngle={2}
                            dataKey="value"
                            animationDuration={1200}
                            animationBegin={0}
                        >
                            {data.map((entry, index) => (
                                <Cell
                                    key={`cell-${index}`}
                                    fill={entry.color}
                                    stroke="rgba(10,10,15,0.8)"
                                    strokeWidth={2}
                                />
                            ))}
                        </Pie>
                        <Tooltip
                            contentStyle={{
                                backgroundColor: '#18181b',
                                border: '1px solid rgba(255,255,255,0.1)',
                                borderRadius: '8px',
                                color: '#fafafa',
                            }}
                            formatter={(value, name) => {
                                const numValue = typeof value === 'number' ? value : 0;
                                return [`${numValue} (${((numValue / computedTotal) * 100).toFixed(1)}%)`, name];
                            }}
                        />
                    </PieChart>
                </ResponsiveContainer>

                {/* Center text */}
                <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                    <span className="text-3xl font-bold text-zinc-100">{computedTotal}</span>
                    <span className="text-sm text-zinc-500">Total</span>
                </div>
            </div>

            {/* Legend */}
            <div className="grid grid-cols-2 gap-3 mt-4">
                {data.map((item, index) => (
                    <motion.div
                        key={item.name}
                        className="flex items-center gap-2 p-2 rounded-lg bg-white/5 hover:bg-white/10 transition-colors"
                        initial={{ opacity: 0, x: -10 }}
                        animate={{ opacity: 1, x: 0 }}
                        transition={{ delay: 0.3 + index * 0.1, duration: 0.3 }}
                    >
                        <span
                            className="w-3 h-3 rounded-full"
                            style={{ backgroundColor: item.color }}
                        />
                        <div className="flex-1 min-w-0">
                            <p className="text-xs text-zinc-400 truncate">{item.name}</p>
                            <p className="text-sm font-medium text-zinc-200">{item.value}</p>
                        </div>
                        <span className="text-xs text-zinc-500">
                            {((item.value / computedTotal) * 100).toFixed(0)}%
                        </span>
                    </motion.div>
                ))}
            </div>
        </motion.div>
    );
}

export { StatusDistributionChart, type StatusDistributionChartProps };
