import { useQuery } from '@tanstack/react-query';
import { dashboardAPI } from '../services/api';
import { DashboardStats } from '../../../shared/types';
import {
    Building2,
    Wrench,
    AlertTriangle,
    CheckCircle,
    Calendar,
    Activity,
    ChevronRight,
} from 'lucide-react';
import { formatDistanceToNow, format } from 'date-fns';
import { tr } from 'date-fns/locale';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import StatCard from '../components/StatCard';
import MaintenanceCalendar from '../components/MaintenanceCalendar';
import HintButton from '../components/HintButton';
import {
    PieChart, Pie, Cell, ResponsiveContainer, Tooltip,
} from 'recharts';

const CHART_COLORS = {
    pending: '#f59e0b',
    approved: '#10b981',
    rejected: '#ef4444',
    overdue: '#dc2626',
    upcoming: '#0f766e',
};

const statusLabels: Record<string, string> = {
    PENDING: 'Bekliyor',
    APPROVED: 'Onaylı',
    REJECTED: 'Reddedildi',
};

export default function Dashboard() {
    const { data: statsData, isLoading: statsLoading } = useQuery({
        queryKey: ['dashboard-stats'],
        queryFn: () => dashboardAPI.getStats()
    });

    const { data: upcomingData } = useQuery({
        queryKey: ['dashboard-upcoming'],
        queryFn: () => dashboardAPI.getUpcoming(30)
    });

    const { data: overdueData } = useQuery({
        queryKey: ['dashboard-overdue'],
        queryFn: () => dashboardAPI.getOverdue()
    });

    const { data: activityData } = useQuery({
        queryKey: ['dashboard-activity'],
        queryFn: () => dashboardAPI.getActivity(10)
    });

    const stats: DashboardStats = statsData?.data || {
        facilities: 0,
        parts: 0,
        upcomingMaintenance: 0,
        overdueMaintenance: 0,
        pendingApprovals: 0,
        lowStockItems: 0
    };

    const upcoming = upcomingData?.data || [];
    const overdue = overdueData?.data || [];
    const activities = activityData?.data || [];

    // Pie chart data for maintenance status
    const pieData = [
        { name: 'Bekliyor', value: stats.pendingApprovals, color: CHART_COLORS.pending },
        { name: 'Gecikmiş', value: stats.overdueMaintenance, color: CHART_COLORS.overdue },
        { name: 'Yaklaşan', value: upcoming.length, color: CHART_COLORS.upcoming },
    ].filter(d => d.value > 0);

    const totalMaintenance = pieData.reduce((sum, d) => sum + d.value, 0);

    // Map data for calendar component
    const calendarUpcoming = upcoming.map((item: any) => ({
        id: item.id,
        title: item.title || item.name,
        date: item.date,
        facility: item.facility,
        system: item.system,
        type: 'upcoming' as const,
        daysRemaining: item.daysRemaining,
    }));

    const calendarOverdue = overdue.map((item: any) => ({
        id: item.id,
        title: item.name,
        date: item.dueDate,
        facility: item.facility,
        system: item.system,
        type: 'overdue' as const,
        daysOverdue: item.daysOverdue,
    }));

    if (statsLoading) {
        return (
            <div className="space-y-6">
                <div className="h-8 w-48 skeleton" />
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    {[1, 2, 3, 4].map(i => (
                        <div key={i} className="h-32 skeleton rounded-xl" />
                    ))}
                </div>
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    <div className="h-80 skeleton rounded-xl" />
                    <div className="h-80 skeleton rounded-xl" />
                </div>
            </div>
        );
    }

    return (
        <div className="space-y-6">
            {/* Page Header */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                    <div className="flex items-center gap-2">
                        <h1 className="page-title">Dashboard</h1>
                        <HintButton hint="Bu panel tesis bakım süreçlerinizin genel durumunu özetler. Kartlar, grafikler ve listeler ile bakım operasyonlarınızı tek bakışta takip edebilirsiniz." />
                    </div>
                    <p className="page-subtitle">Tesis bakım yönetim sistemi genel durumu</p>
                </div>
                <div className="flex items-center gap-2 text-xs text-stone-400 dark:text-stone-500">
                    <div className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                    Son güncelleme: {format(new Date(), 'dd MMM yyyy, HH:mm', { locale: tr })}
                </div>
            </div>

            {/* Stat Cards - 4 Column Grid */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <StatCard
                    title="Toplam Tesis"
                    value={stats.facilities}
                    icon={Building2}
                    color="blue"
                    onClick={() => {}}
                    delay={0}
                    subtitle="Aktif tesisler"
                />
                <StatCard
                    title="Toplam Parça"
                    value={stats.parts}
                    icon={Wrench}
                    color="green"
                    delay={0.05}
                    subtitle="Takip edilen"
                />
                <StatCard
                    title="Gecikmiş Bakım"
                    value={stats.overdueMaintenance}
                    icon={AlertTriangle}
                    color="red"
                    delay={0.1}
                    subtitle="Acil müdahale"
                />
                <StatCard
                    title="Onay Bekliyor"
                    value={stats.pendingApprovals}
                    icon={CheckCircle}
                    color="purple"
                    delay={0.15}
                    subtitle="İnceleme gerekli"
                />
            </div>

            {/* Charts Row */}
            <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
                {/* Donut Chart */}
                <motion.div
                    initial={{ opacity: 0, y: 16 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.2 }}
                    className="lg:col-span-2 card p-6"
                >
                    <h3 className="text-base font-semibold text-stone-900 dark:text-white mb-1 flex items-center gap-1.5">Bakım Durumu <HintButton hint="Bu grafik aktif bakım kayıtlarınızın durumuna göre dağılımını gösterir: bekleyen onaylar, gecikmiş ve yaklaşan bakımları bir arada görmenizi sağlar." /></h3>
                    <p className="text-xs text-stone-500 dark:text-stone-400 mb-4">Aktif bakım kayıtlarının dağılımı</p>

                    {totalMaintenance === 0 ? (
                        <div className="flex items-center justify-center h-52">
                            <div className="text-center">
                                <CheckCircle size={32} className="text-emerald-400 mx-auto mb-2" />
                                <p className="text-sm text-stone-500">Tüm bakımlar güncel</p>
                            </div>
                        </div>
                    ) : (
                        <div className="flex items-center gap-4">
                            <div className="relative w-44 h-44 flex-shrink-0">
                                <ResponsiveContainer width="100%" height="100%">
                                    <PieChart>
                                        <Pie
                                            data={pieData}
                                            cx="50%"
                                            cy="50%"
                                            innerRadius={50}
                                            outerRadius={72}
                                            paddingAngle={3}
                                            dataKey="value"
                                            strokeWidth={0}
                                        >
                                            {pieData.map((entry, index) => (
                                                <Cell key={index} fill={entry.color} />
                                            ))}
                                        </Pie>
                                        <Tooltip
                                            formatter={(value, name) => [value, name]}
                                            contentStyle={{
                                                borderRadius: '12px',
                                                border: '1px solid #e2e8f0',
                                                boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
                                                fontSize: '13px',
                                            }}
                                        />
                                    </PieChart>
                                </ResponsiveContainer>
                                {/* Center label */}
                                <div className="absolute inset-0 flex flex-col items-center justify-center">
                                    <span className="text-xl font-semibold text-stone-900 dark:text-white">{totalMaintenance}</span>
                                    <span className="text-[10px] text-stone-400 uppercase tracking-wider">Toplam</span>
                                </div>
                            </div>
                            <div className="space-y-3 flex-1">
                                {pieData.map((d) => (
                                    <div key={d.name} className="flex items-center justify-between">
                                        <div className="flex items-center gap-2">
                                            <div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: d.color }} />
                                            <span className="text-sm text-stone-600 dark:text-stone-300">{d.name}</span>
                                        </div>
                                        <span className="text-sm font-semibold text-stone-900 dark:text-white">{d.value}</span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </motion.div>

                {/* Calendar */}
                <motion.div
                    initial={{ opacity: 0, y: 16 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.25 }}
                    className="lg:col-span-3"
                >
                    <div className="relative">
                        <div className="absolute top-4 right-4 z-10">
                            <HintButton hint="Takvimde bakım tarihlerini görselleştirin. Kırmızı noktalar gecikmiş, mavi noktalar yaklaşan bakımları gösterir. Bir güne tıklayarak detayları görüntüleyin." />
                        </div>
                        <MaintenanceCalendar upcoming={calendarUpcoming} overdue={calendarOverdue} />
                    </div>
                </motion.div>
            </div>

            {/* Lower Section — Lists */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Overdue Maintenance */}
                <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.3 }}>
                    <div className="card overflow-hidden">
                        <div className="flex items-center justify-between px-6 py-4 border-b border-stone-100 dark:border-zinc-700/60">
                            <div className="flex items-center gap-2.5">
                                <div className="p-1.5 rounded-lg bg-stone-100 dark:bg-zinc-700/40">
                                    <AlertTriangle size={16} className="text-red-500" />
                                </div>
                                <h3 className="font-semibold text-stone-900 dark:text-white">Gecikmiş Bakımlar</h3>
                                <HintButton hint="Planlanan tarihini geçmiş bakımları listeler. Gecikme süresi arttıkça risk büyür — öncelikli olarak müdahale edin." />
                                {overdue.length > 0 && (
                                    <span className="min-w-[20px] h-5 flex items-center justify-center rounded-full bg-red-100 dark:bg-red-500/20 text-red-600 dark:text-red-400 text-[11px] font-bold px-1.5">
                                        {overdue.length}
                                    </span>
                                )}
                            </div>
                            <Link
                                to="/maintenance"
                                className="text-xs font-medium text-primary-700 dark:text-primary-400 hover:text-primary-700 flex items-center gap-1"
                            >
                                Tümünü Gör <ChevronRight size={14} />
                            </Link>
                        </div>
                        <div className="divide-y divide-stone-50 dark:divide-zinc-700/30">
                            {overdue.length === 0 ? (
                                <div className="flex flex-col items-center py-12">
                                    <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 mb-3">
                                        <CheckCircle size={24} className="text-emerald-500" />
                                    </div>
                                    <p className="text-sm font-medium text-stone-900 dark:text-white">Gecikmiş bakım yok</p>
                                    <p className="text-xs text-stone-400 mt-0.5">Tüm bakımlar zamanında yapılıyor</p>
                                </div>
                            ) : (
                                overdue.slice(0, 6).map((item: any) => (
                                    <div key={item.id} className="flex items-center gap-3 px-6 py-3.5 hover:bg-stone-50/80 dark:hover:bg-zinc-700/20 transition-colors">
                                        <div className="w-1 h-8 rounded-full bg-red-500 flex-shrink-0" />
                                        <div className="flex-1 min-w-0">
                                            <p className="text-sm font-medium text-stone-900 dark:text-white truncate">{item.name}</p>
                                            <p className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">{item.facility} · {item.system}</p>
                                        </div>
                                        <span className="badge-danger text-[11px]">{item.daysOverdue} gün gecikmiş</span>
                                    </div>
                                ))
                            )}
                        </div>
                    </div>
                </motion.div>

                {/* Upcoming Maintenance */}
                <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.35 }}>
                    <div className="card overflow-hidden">
                        <div className="flex items-center justify-between px-6 py-4 border-b border-stone-100 dark:border-zinc-700/60">
                            <div className="flex items-center gap-2.5">
                                <div className="p-1.5 rounded-lg bg-stone-100 dark:bg-zinc-700/40">
                                    <Calendar size={16} className="text-amber-500" />
                                </div>
                                <h3 className="font-semibold text-stone-900 dark:text-white">Yaklaşan Bakımlar</h3>
                                <HintButton hint="Önümüzdeki 30 gün içinde yapılması gereken bakımlar. Kırmızı: ≤3 gün, turuncu: ≤7 gün, mavi: >7 gün kaldı." />
                                {upcoming.length > 0 && (
                                    <span className="min-w-[20px] h-5 flex items-center justify-center rounded-full bg-amber-100 dark:bg-amber-500/20 text-amber-600 dark:text-amber-400 text-[11px] font-bold px-1.5">
                                        {upcoming.length}
                                    </span>
                                )}
                            </div>
                            <Link
                                to="/maintenance"
                                className="text-xs font-medium text-primary-700 dark:text-primary-400 hover:text-primary-700 flex items-center gap-1"
                            >
                                Tümünü Gör <ChevronRight size={14} />
                            </Link>
                        </div>
                        <div className="divide-y divide-stone-50 dark:divide-zinc-700/30">
                            {upcoming.length === 0 ? (
                                <div className="flex flex-col items-center py-12">
                                    <div className="p-3 rounded-xl bg-stone-50 dark:bg-zinc-700/50 mb-3">
                                        <Calendar size={24} className="text-stone-400" />
                                    </div>
                                    <p className="text-sm font-medium text-stone-900 dark:text-white">Planlanmış bakım yok</p>
                                    <p className="text-xs text-stone-400 mt-0.5">Önümüzdeki 30 gün için bakım planı boş</p>
                                </div>
                            ) : (
                                upcoming.slice(0, 6).map((item: any) => (
                                    <div key={item.id} className="flex items-center gap-3 px-6 py-3.5 hover:bg-stone-50/80 dark:hover:bg-zinc-700/20 transition-colors">
                                        <div className={`w-1 h-8 rounded-full flex-shrink-0 ${
                                            item.daysRemaining <= 3 ? 'bg-red-500' :
                                            item.daysRemaining <= 7 ? 'bg-amber-500' : 'bg-primary-600'
                                        }`} />
                                        <div className="flex-1 min-w-0">
                                            <p className="text-sm font-medium text-stone-900 dark:text-white truncate">{item.title || item.name}</p>
                                            <p className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">{item.facility} · {item.system}</p>
                                        </div>
                                        <span className={`text-[11px] ${
                                            item.daysRemaining <= 3 ? 'badge-danger' :
                                            item.daysRemaining <= 7 ? 'badge-warning' : 'badge-info'
                                        }`}>
                                            {item.daysRemaining} gün
                                        </span>
                                    </div>
                                ))
                            )}
                        </div>
                    </div>
                </motion.div>
            </div>

            {/* Activity Feed */}
            <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.4 }}>
                <div className="card overflow-hidden">
                    <div className="flex items-center justify-between px-6 py-4 border-b border-stone-100 dark:border-zinc-700/60">
                        <div className="flex items-center gap-2.5">
                            <div className="p-1.5 rounded-lg bg-stone-100 dark:bg-zinc-700/40">
                                <Activity size={16} className="text-primary-600" />
                            </div>
                            <h3 className="font-semibold text-stone-900 dark:text-white">Son Aktiviteler</h3>
                            <HintButton hint="En son bakım kayıtlarını kronolojik sırayla gösterir. Her kaydın onay durumunu ve ne zaman yapıldığını takip edin." />
                        </div>
                    </div>
                    <div className="divide-y divide-stone-50 dark:divide-zinc-700/30">
                        {activities.length === 0 ? (
                            <div className="flex flex-col items-center py-12">
                                <div className="p-3 rounded-xl bg-stone-50 dark:bg-zinc-700/50 mb-3">
                                    <Activity size={24} className="text-stone-400" />
                                </div>
                                <p className="text-sm font-medium text-stone-900 dark:text-white">Henüz aktivite yok</p>
                            </div>
                        ) : (
                            activities.map((a: any, index: number) => (
                                <div key={a.id} className="flex items-start gap-3 px-6 py-3.5 hover:bg-stone-50/80 dark:hover:bg-zinc-700/20 transition-colors">
                                    {/* Timeline line */}
                                    <div className="flex flex-col items-center flex-shrink-0 pt-1">
                                        <div className={`w-2.5 h-2.5 rounded-full ring-2 ring-white dark:ring-zinc-800 ${
                                            a.status === 'APPROVED' ? 'bg-emerald-500' :
                                            a.status === 'PENDING' ? 'bg-amber-500' :
                                            a.status === 'REJECTED' ? 'bg-red-500' : 'bg-stone-400'
                                        }`} />
                                        {index < activities.length - 1 && (
                                            <div className="w-px h-full bg-stone-100 dark:bg-zinc-700/60 mt-1.5" />
                                        )}
                                    </div>
                                    <div className="flex-1 min-w-0 pb-1">
                                        <div className="flex items-center gap-2">
                                            <p className="text-sm text-stone-900 dark:text-white truncate flex-1">{a.description}</p>
                                            <span className={`text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded ${
                                                a.status === 'APPROVED' ? 'text-emerald-600 bg-emerald-50 dark:text-emerald-400 dark:bg-emerald-500/10' :
                                                a.status === 'PENDING' ? 'text-amber-600 bg-amber-50 dark:text-amber-400 dark:bg-amber-500/10' :
                                                a.status === 'REJECTED' ? 'text-red-600 bg-red-50 dark:text-red-400 dark:bg-red-500/10' : ''
                                            }`}>
                                                {statusLabels[a.status] || a.status}
                                            </span>
                                        </div>
                                        <div className="flex items-center gap-2 mt-1">
                                            <span className="text-xs text-stone-500">{a.facility}</span>
                                            <span className="text-stone-300 dark:text-stone-600">·</span>
                                            <span className="text-xs text-stone-400">
                                                {a.date && formatDistanceToNow(new Date(a.date), { addSuffix: true, locale: tr })}
                                            </span>
                                        </div>
                                    </div>
                                </div>
                            ))
                        )}
                    </div>
                </div>
            </motion.div>
        </div>
    );
}
