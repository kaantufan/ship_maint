import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { fleetAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { Link } from 'react-router-dom';
import {
    Boat as Ship, Buildings as Building2, Wrench, Warning as AlertTriangle, CaretRight as ChevronRight,
    Sliders as SlidersHorizontal, Pulse as Activity, ChartBar as BarChart3, Shield,
    Clock,
} from '@phosphor-icons/react';
import { motion } from 'framer-motion';
import SearchInput from '../components/SearchInput';
import HealthScoreGauge, { getScoreColor } from '../components/HealthScoreGauge';
import StatCard from '../components/StatCard';
import {
    BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell,
} from 'recharts';

const SEVERITY_COLORS: Record<string, string> = {
    critical: 'bg-n-crit/10 text-n-crit',
    high: 'bg-n-warn/10 text-n-warn',
    medium: 'bg-n-warn/10 text-n-warn',
    low: 'bg-n-panel-alt text-n-accent',
};

const ALERT_TYPE_ICONS: Record<string, any> = {
    overdue_maintenance: Clock,
};

export default function FleetDashboard() {
    const { t } = useTranslation();
    const [healthFilter, setHealthFilter] = useState<'all' | 'critical' | 'warning' | 'good'>('all');
    const [search, setSearch] = useState('');
    const [view, setView] = useState<'grid' | 'chart'>('grid');

    const SEVERITY_CONFIG = useMemo(() => ({
        critical: { color: SEVERITY_COLORS.critical, label: t('fleet.severity.critical', 'Critical') },
        high: { color: SEVERITY_COLORS.high, label: t('fleet.severity.high', 'High') },
        medium: { color: SEVERITY_COLORS.medium, label: t('fleet.severity.medium', 'Medium') },
        low: { color: SEVERITY_COLORS.low, label: t('fleet.severity.low', 'Low') },
    }), [t]);

    const { data: overviewData, isLoading: overviewLoading } = useQuery({
        queryKey: queryKeys.fleet.overview(),
        queryFn: fleetAPI.getOverview,
    });

    const { data: healthData, isLoading: healthLoading } = useQuery({
        queryKey: queryKeys.fleet.health(),
        queryFn: fleetAPI.getHealthScores,
    });

    const { data: alertsData } = useQuery({
        queryKey: queryKeys.fleet.alerts(),
        queryFn: () => fleetAPI.getAlerts(20),
    });

    const { data: comparisonData } = useQuery({
        queryKey: queryKeys.fleet.comparison(),
        queryFn: fleetAPI.getComparison,
    });

    const overview = overviewData?.data || {
        totalFacilities: 0, totalSystems: 0, totalParts: 0,
        overdueMaintenance: 0,
        overallHealth: 100, healthStatus: 'good',
    };
    const healthScores: any[] = healthData?.data || [];
    const alerts: any[] = alertsData?.data || [];
    const comparison: any[] = comparisonData?.data || [];

    // Filter facilities
    const filteredFacilities = healthScores.filter((f) => {
        if (healthFilter !== 'all' && f.healthStatus !== healthFilter) return false;
        if (search) {
            const q = search.toLowerCase();
            return f.name.toLowerCase().includes(q) || f.facilityType?.toLowerCase().includes(q);
        }
        return true;
    });

    // Chart data
    const chartData = healthScores.map((f) => ({
        name: f.name.length > 12 ? f.name.substring(0, 12) + '…' : f.name,
        fullName: f.name,
        score: f.healthScore,
        color: getScoreColor(f.healthScore).stroke,
    }));

    const isLoading = overviewLoading || healthLoading;

    if (isLoading) {
        return (
            <div className="space-y-6">
                <div className="h-8 w-56 skeleton" />
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    {[1, 2, 3, 4].map((i) => <div key={i} className="h-32 skeleton rounded-lg" />)}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {[1, 2, 3].map((i) => <div key={i} className="h-48 skeleton rounded-lg" />)}
                </div>
            </div>
        );
    }

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div className="flex items-center gap-3">
                    <div className="p-2 bg-n-accent rounded-lg text-white">
                        <Ship className="w-6 h-6" />
                    </div>
                    <div>
                        <h1 className="text-2xl font-bold text-n-text">{t('fleet.overview', 'Fleet Overview')}</h1>
                        <p className="text-sm text-n-muted">{t('fleet.overviewDesc', 'Health status and alerts for all facilities')}</p>
                    </div>
                </div>
                <div className="flex items-center gap-3">
                    <HealthScoreGauge score={overview.overallHealth} size="sm" showLabel={false} />
                    <div>
                        <div className="text-xs text-n-muted">{t('fleet.healthScore', 'Fleet Health Score')}</div>
                        <div className={`text-lg font-bold ${getScoreColor(overview.overallHealth).text}`}>
                            {Math.round(overview.overallHealth)}%
                        </div>
                    </div>
                </div>
            </div>

            {/* Overview Stats */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <StatCard title={t('fleet.totalFacilities', 'Total Facilities')} value={overview.totalFacilities} icon={Building2} color="blue" delay={0} subtitle={`${overview.totalSystems} ${t('fleet.systems', 'systems')}`} />
                <StatCard title={t('fleet.overdueMaintenance', 'Overdue Maintenance')} value={overview.overdueMaintenance} icon={Wrench} color="red" delay={0.05} subtitle={t('fleet.emergencyResponse', 'Emergency response')} />
            </div>

            {/* Filter Bar + View Toggle */}
            <div className="card p-4">
                <div className="flex flex-wrap items-center gap-3">
                    <SearchInput value={search} onChange={setSearch} placeholder={t('fleet.searchFacilities', 'Search facilities...')} className="flex-1 min-w-[200px]" />
                    <div className="flex items-center gap-1 bg-n-panel-alt rounded-lg p-1">
                        {([['all', t('common.all', 'All')], ['critical', t('fleet.severity.critical', 'Critical')], ['warning', t('fleet.severity.warning', 'Warning')], ['good', t('fleet.severity.good', 'Good')]] as const).map(([key, label]) => (
                            <button key={key} onClick={() => setHealthFilter(key)}
                                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors duration-200 ${
                                    healthFilter === key
                                        ? 'bg-n-panel text-n-text shadow-sm'
                                        : 'text-n-muted hover:text-n-text-sub'
                                }`}>
                                {label}
                                {key !== 'all' && (
                                    <span className="ml-1 text-[10px]">
                                        ({healthScores.filter((f) => f.healthStatus === key).length})
                                    </span>
                                )}
                            </button>
                        ))}
                    </div>
                    <div className="flex items-center gap-1 bg-n-panel-alt rounded-lg p-1">
                        <button onClick={() => setView('grid')} className={`p-1.5 rounded-md ${view === 'grid' ? 'bg-n-panel shadow-sm' : ''}`} title={t('fleet.viewGrid')}>
                            <SlidersHorizontal className="w-4 h-4 text-n-text-sub" />
                        </button>
                        <button onClick={() => setView('chart')} className={`p-1.5 rounded-md ${view === 'chart' ? 'bg-n-panel shadow-sm' : ''}`} title={t('fleet.viewChart')}>
                            <BarChart3 className="w-4 h-4 text-n-text-sub" />
                        </button>
                    </div>
                </div>
            </div>

            {/* Facility Grid or Chart */}
            {view === 'grid' ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {filteredFacilities.length === 0 ? (
                        <div className="col-span-full card p-12 text-center">
                            <Ship className="w-12 h-12 mx-auto text-n-muted/40 mb-3" />
                            <p className="text-n-muted">{t('fleet.noFacilitiesFound', 'No facilities found matching filter criteria')}</p>
                        </div>
                    ) : (
                        filteredFacilities.map((facility: any, idx: number) => (
                            <motion.div
                                key={facility.facilityId}
                                initial={{ opacity: 0, y: 16 }}
                                animate={{ opacity: 1, y: 0 }}
                                transition={{ delay: Math.min(idx * 0.05, 0.3), duration: 0.25, ease: [0.4, 0, 0.2, 1] }}
                                style={{ willChange: 'opacity, transform' }}
                            >
                                <Link to={`/facilities/${facility.facilityId}`} className="block">
                                    <div className={`card p-5 hover:shadow-panel-hover transition-all duration-200 border-l-4 ${
                                        facility.healthStatus === 'critical' ? 'border-l-n-crit' :
                                        facility.healthStatus === 'warning' ? 'border-l-n-warn' : 'border-l-n-ok'
                                    }`}>
                                        <div className="flex items-start justify-between gap-3">
                                            <div className="flex-1 min-w-0">
                                                <h3 className="font-semibold text-n-text truncate">{facility.name}</h3>
                                                <div className="flex items-center gap-2 mt-1">
                                                    {facility.facilityType && (
                                                        <span className="text-xs text-n-accent bg-n-panel-alt px-2.5 py-1 rounded-md font-bold">
                                                            {facility.facilityType}
                                                        </span>
                                                    )}
                                                    {facility.identifier && (
                                                        <span className="text-xs text-n-muted">{facility.identifier}</span>
                                                    )}
                                                </div>
                                            </div>
                                            <HealthScoreGauge score={facility.healthScore} size="sm" showLabel={false} />
                                        </div>

                                        {/* Mini Stats */}
                                        <div className="grid grid-cols-1 gap-2 mt-4">
                                            <MiniStat label={t('fleet.overdue', 'Overdue')} value={facility.overdueMaintenanceCount} color={facility.overdueMaintenanceCount > 0 ? 'text-n-crit' : 'text-n-muted'} />
                                        </div>

                                        {/* Footer */}
                                        <div className="flex items-center justify-between mt-4 pt-3 border-t border-n-border">
                                            <span className="text-xs text-n-muted">{facility.systemCount} {t('fleet.systems', 'systems')} · {facility.totalParts} {t('fleet.parts', 'parts')}</span>
                                            <ChevronRight className="w-4 h-4 text-n-muted" />
                                        </div>
                                    </div>
                                </Link>
                            </motion.div>
                        ))
                    )}
                </div>
            ) : (
                /* Comparison Chart View */
                <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} className="card p-6">
                    <h3 className="text-base font-semibold text-n-text mb-1">{t('fleet.healthComparison', 'Facility Health Comparison')}</h3>
                    <p className="text-xs text-n-muted mb-4">{t('fleet.compareHealthScores', 'Compare facility health scores')}</p>
                    {chartData.length === 0 ? (
                        <div className="flex items-center justify-center h-52 text-n-muted">{t('common.noData', 'No data')}</div>
                    ) : (
                        <div style={{ height: Math.max(250, chartData.length * 40 + 60) }}>
                            <ResponsiveContainer width="100%" height="100%">
                                <BarChart data={chartData} layout="vertical" margin={{ left: 20, right: 20 }}>
                                    <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                                    <XAxis type="number" domain={[0, 100]} tick={{ fontSize: 12 }} />
                                    <YAxis type="category" dataKey="name" width={100} tick={{ fontSize: 12 }} />
                                    <Tooltip
                                        formatter={(value: any) => [`${value}%`, t('fleet.healthScore', 'Health Score')]}
                                        labelFormatter={(label) => {
                                            const item = chartData.find((d) => d.name === label);
                                            return item?.fullName || label;
                                        }}
                                        contentStyle={{ borderRadius: '8px', border: '1px solid #e2e8f0', boxShadow: '0 4px 12px rgba(0,0,0,0.08)', fontSize: '13px' }}
                                    />
                                    <Bar dataKey="score" radius={[0, 6, 6, 0]} barSize={24}>
                                        {chartData.map((entry, index) => (
                                            <Cell key={index} fill={entry.color} />
                                        ))}
                                    </Bar>
                                </BarChart>
                            </ResponsiveContainer>
                        </div>
                    )}
                </motion.div>
            )}

            {/* Alerts & Comparison Section */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Alert Feed */}
                <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2, duration: 0.2, ease: [0.4, 0, 0.2, 1] }}>
                    <div className="card overflow-hidden">
                        <div className="flex items-center justify-between px-6 py-4 border-b border-n-border">
                            <div className="flex items-center gap-2.5">
                                <div className="p-1.5 rounded-lg bg-n-panel-alt">
                                    <AlertTriangle size={16} className="text-n-crit" />
                                </div>
                                <h3 className="font-semibold text-n-text">{t('fleet.alerts', 'Fleet Alerts')}</h3>
                                {alerts.length > 0 && (
                                    <span className="min-w-[20px] h-5 flex items-center justify-center rounded-full bg-n-crit/10 text-n-crit text-[11px] font-bold px-1.5">
                                        {alerts.length}
                                    </span>
                                )}
                            </div>
                        </div>
                        <div className="divide-y divide-n-border/50 max-h-[400px] overflow-y-auto">
                            {alerts.length === 0 ? (
                                <div className="flex flex-col items-center py-12">
                                    <div className="p-3 rounded-lg bg-n-ok/10 mb-3">
                                        <Shield size={24} className="text-n-ok" />
                                    </div>
                                    <p className="text-sm font-medium text-n-text">{t('fleet.noAlerts', 'No alerts')}</p>
                                    <p className="text-xs text-n-muted mt-0.5">{t('fleet.allNormal', 'All facilities are in normal condition')}</p>
                                </div>
                            ) : (
                                alerts.map((alert: any, idx: number) => {
                                    const AlertIcon = ALERT_TYPE_ICONS[alert.type] || AlertTriangle;
                                    const sev = SEVERITY_CONFIG[alert.severity as keyof typeof SEVERITY_CONFIG] || SEVERITY_CONFIG.medium;
                                    return (
                                        <div key={idx} className="flex items-start gap-3 px-6 py-3.5 hover:bg-n-panel-alt transition-colors duration-200">
                                            <div className={`p-1.5 rounded-lg ${
                                                alert.severity === 'critical' ? 'bg-n-crit/10' :
                                                alert.severity === 'high' ? 'bg-n-warn/10' :
                                                'bg-n-warn/10'
                                            }`}>
                                                <AlertIcon size={14} className={
                                                    alert.severity === 'critical' ? 'text-n-crit' :
                                                    alert.severity === 'high' ? 'text-n-warn' : 'text-n-warn'
                                                } />
                                            </div>
                                            <div className="flex-1 min-w-0">
                                                <p className="text-sm font-medium text-n-text truncate">{alert.title}</p>
                                                <p className="text-xs text-n-muted mt-0.5">{alert.subtitle}</p>
                                            </div>
                                            <span className={`text-[11px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-md ${sev.color}`}>
                                                {sev.label}
                                            </span>
                                        </div>
                                    );
                                })
                            )}
                        </div>
                    </div>
                </motion.div>

                {/* Comparison Table */}
                <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.25, duration: 0.2, ease: [0.4, 0, 0.2, 1] }}>
                    <div className="card overflow-hidden">
                        <div className="flex items-center justify-between px-6 py-4 border-b border-n-border">
                            <div className="flex items-center gap-2.5">
                                <div className="p-1.5 rounded-lg bg-n-panel-alt">
                                    <Activity size={16} className="text-n-accent" />
                                </div>
                                <h3 className="font-semibold text-n-text">{t('fleet.comparison', 'Facility Comparison')}</h3>
                            </div>
                        </div>
                        <div className="overflow-x-auto">
                            <table className="w-full">
                                <thead>
                                    <tr className="border-b border-n-border bg-n-panel-alt">
                                        <th className="text-left p-3 text-xs font-semibold text-n-muted uppercase">{t('fleet.facility', 'Facility')}</th>
                                        <th className="text-center p-3 text-xs font-semibold text-n-muted uppercase">{t('fleet.systems', 'Systems')}</th>
                                        <th className="text-center p-3 text-xs font-semibold text-n-muted uppercase">{t('fleet.parts', 'Parts')}</th>
                                        <th className="text-center p-3 text-xs font-semibold text-n-muted uppercase">{t('fleet.overdue', 'Overdue')}</th>
                                        <th className="text-center p-3 text-xs font-semibold text-n-muted uppercase">{t('workOrders.title', 'Work Orders')}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {comparison.length === 0 ? (
                                        <tr><td colSpan={5} className="p-8 text-center text-n-muted">{t('common.noData', 'No data')}</td></tr>
                                    ) : (
                                        comparison.map((f: any) => (
                                            <tr key={f.facilityId} className="border-b border-n-border/50 hover:bg-n-panel-alt">
                                                <td className="p-3">
                                                    <Link to={`/facilities/${f.facilityId}`} className="text-sm font-medium text-n-text hover:text-n-accent">
                                                        {f.name}
                                                    </Link>
                                                </td>
                                                <td className="p-3 text-center text-sm text-n-text-sub">{f.systems}</td>
                                                <td className="p-3 text-center text-sm text-n-text-sub">{f.totalParts}</td>
                                                <td className="p-3 text-center">
                                                    <span className={`text-sm font-medium ${f.overdueParts > 0 ? 'text-n-crit' : 'text-n-muted'}`}>
                                                        {f.overdueParts}
                                                    </span>
                                                </td>
                                                <td className="p-3 text-center text-sm text-n-text-sub">{f.workOrders}</td>
                                            </tr>
                                        ))
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </motion.div>
            </div>
        </div>
    );
}

function MiniStat({ label, value, color }: { label: string; value: number; color: string }) {
    return (
        <div className="text-center">
            <div className={`text-lg font-bold ${color}`}>{value}</div>
            <div className="text-[10px] text-n-muted uppercase tracking-wider">{label}</div>
        </div>
    );
}
