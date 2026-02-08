import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { dashboardAPI } from '../services/api';
import { useAuthStore, isAdmin, getRankDisplayName } from '../store/authStore';
import {
    Ship,
    Wrench,
    AlertTriangle,
    Clock,
    CheckCircle,
    Calendar,
    Loader2,
    TrendingUp,
    ArrowRight
} from 'lucide-react';
import { format } from 'date-fns';
import MaintenanceCalendar from '../components/MaintenanceCalendar';

const stagger = {
    animate: { transition: { staggerChildren: 0.07 } },
};

const fadeUp = {
    initial: { opacity: 0, y: 16 },
    animate: { opacity: 1, y: 0, transition: { duration: 0.4, ease: [0.25, 0.46, 0.45, 0.94] as const } },
};

export default function Dashboard() {
    const user = useAuthStore((state) => state.user);
    const isSystemAdmin = isAdmin(user);
    const navigate = useNavigate();

    const { data: stats, isLoading: statsLoading, isError: statsError } = useQuery({
        queryKey: ['dashboard-stats'],
        queryFn: () => dashboardAPI.getStats()
    });

    const { data: upcoming, isLoading: upcomingLoading } = useQuery({
        queryKey: ['dashboard-upcoming'],
        queryFn: () => dashboardAPI.getUpcoming(30)
    });

    const { data: overdue, isLoading: overdueLoading } = useQuery({
        queryKey: ['dashboard-overdue'],
        queryFn: () => dashboardAPI.getOverdue()
    });

    const { data: activity, isLoading: activityLoading } = useQuery({
        queryKey: ['dashboard-activity'],
        queryFn: () => dashboardAPI.getActivity(5)
    });

    if (statsLoading) {
        return (
            <div className="flex items-center justify-center h-64">
                <div className="flex flex-col items-center gap-3">
                    <Loader2 className="w-8 h-8 animate-spin text-maritime-500" />
                    <span className="text-sm text-gray-400 font-medium">Loading dashboard...</span>
                </div>
            </div>
        );
    }

    if (statsError) {
        return (
            <div className="flex flex-col items-center justify-center h-64 text-center">
                <div className="w-16 h-16 rounded-2xl bg-red-50 dark:bg-red-900/20 flex items-center justify-center mb-4">
                    <AlertTriangle className="w-8 h-8 text-red-400" />
                </div>
                <p className="text-lg font-semibold text-gray-900 dark:text-white">Failed to load dashboard</p>
                <p className="text-gray-500 mt-1 text-sm">Please check your connection and try again.</p>
            </div>
        );
    }

    const statCards = [
        {
            label: 'Vessels',
            value: stats?.data?.vessels || 0,
            icon: Ship,
            color: 'blue',
            className: 'stat-blue',
            iconBg: 'bg-blue-500',
            route: '/vessels',
        },
        {
            label: 'Parts',
            value: stats?.data?.parts || 0,
            icon: Wrench,
            color: 'emerald',
            className: 'stat-green',
            iconBg: 'bg-emerald-500',
            route: '/vessels',
        },
        {
            label: 'Pending Approval',
            value: stats?.data?.pendingApprovals || 0,
            icon: Clock,
            color: 'amber',
            className: 'stat-yellow',
            iconBg: 'bg-amber-500',
            route: '/maintenance?status=PENDING',
        },
        {
            label: 'Overdue',
            value: stats?.data?.overdueMaintenance || 0,
            icon: AlertTriangle,
            color: 'red',
            className: 'stat-red',
            iconBg: 'bg-red-500',
            route: '/maintenance?status=OVERDUE',
        },
    ];

    return (
        <motion.div variants={stagger} initial="initial" animate="animate" className="space-y-6">
            {/* Welcome Hero */}
            <motion.div variants={fadeUp} className="relative overflow-hidden bg-gradient-to-br from-maritime-600 via-maritime-700 to-maritime-900 rounded-2xl p-6 lg:p-8 text-white">
                <div className="absolute top-0 right-0 w-64 h-64 bg-white/5 rounded-full -translate-y-1/2 translate-x-1/4" />
                <div className="absolute bottom-0 left-0 w-48 h-48 bg-white/5 rounded-full translate-y-1/2 -translate-x-1/4" />
                <div className="relative">
                    <div className="flex items-center gap-2 text-maritime-200 text-sm mb-1">
                        <TrendingUp className="w-4 h-4" />
                        <span>Overview</span>
                    </div>
                    <h1 className="text-2xl lg:text-3xl font-bold tracking-tight">
                        Welcome back, {user?.name}
                    </h1>
                    <p className="mt-1.5 text-maritime-200 text-sm">
                        {isSystemAdmin ? 'System Administrator' : getRankDisplayName(user?.rank)} • {user?.companyName || 'Ship Maintenance'}
                    </p>
                </div>
            </motion.div>

            {/* Stats Grid */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 lg:gap-4">
                {statCards.map((card) => (
                    <motion.div
                        key={card.label}
                        variants={fadeUp}
                        className={`group relative rounded-2xl border p-4 lg:p-5 cursor-pointer transition-all duration-300 hover:shadow-card-hover hover:-translate-y-0.5 ${card.className}`}
                        onClick={() => navigate(card.route)}
                    >
                        <div className="flex items-start justify-between">
                            <div className={`w-10 h-10 lg:w-11 lg:h-11 rounded-xl ${card.iconBg} flex items-center justify-center shadow-sm`}>
                                <card.icon className="w-5 h-5 text-white" />
                            </div>
                            <ArrowRight className="w-4 h-4 text-gray-300 dark:text-gray-600 opacity-0 group-hover:opacity-100 group-hover:translate-x-0.5 transition-all duration-200" />
                        </div>
                        <div className="mt-3">
                            <p className="text-2xl lg:text-3xl font-bold text-gray-900 dark:text-white tabular-nums">
                                {card.value}
                            </p>
                            <p className="text-xs lg:text-sm text-gray-500 dark:text-gray-400 font-medium mt-0.5">{card.label}</p>
                        </div>
                    </motion.div>
                ))}
            </div>

            {/* Main Content Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 lg:gap-6">
                {/* Maintenance Calendar */}
                <motion.div variants={fadeUp}>
                    <MaintenanceCalendar
                        upcoming={upcoming?.data?.map((item: any) => ({
                            id: item.id,
                            title: item.title || item.name,
                            date: item.date,
                            vessel: item.vessel,
                            machine: item.machine,
                            daysRemaining: item.daysRemaining
                        })) || []}
                        overdue={overdue?.data?.map((item: any) => ({
                            id: item.id,
                            title: item.name,
                            date: item.nextMaintenanceDate || item.date,
                            vessel: item.vessel,
                            machine: item.machine,
                            daysOverdue: item.daysOverdue
                        })) || []}
                    />
                </motion.div>

                {/* Overdue Maintenance */}
                {(overdue?.data?.length > 0 || overdueLoading) && (
                    <motion.div variants={fadeUp} className="card overflow-hidden">
                        <div className="px-5 py-4 border-b border-gray-100 dark:border-gray-700/50">
                            <div className="flex items-center gap-2.5">
                                <div className="w-8 h-8 rounded-lg bg-red-50 dark:bg-red-900/20 flex items-center justify-center">
                                    <AlertTriangle className="w-4 h-4 text-red-500" />
                                </div>
                                <h2 className="font-semibold text-gray-900 dark:text-white text-sm">
                                    Overdue Maintenance
                                </h2>
                            </div>
                        </div>
                        <div className="divide-y divide-gray-100 dark:divide-gray-700/50">
                            {overdue?.data?.slice(0, 5).map((item: any) => (
                                <div key={item.id} className="px-5 py-3.5 hover:bg-gray-50/80 dark:hover:bg-gray-700/30 transition-colors">
                                    <div className="flex items-center justify-between gap-3">
                                        <div className="min-w-0">
                                            <p className="font-medium text-gray-900 dark:text-white text-sm truncate">
                                                {item.name}
                                            </p>
                                            <p className="text-xs text-gray-500 mt-0.5">
                                                {item.vessel} • {item.machine}
                                            </p>
                                        </div>
                                        <span className="badge-danger flex-shrink-0">
                                            {item.daysOverdue}d overdue
                                        </span>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </motion.div>
                )}

                {/* Upcoming Maintenance */}
                <motion.div variants={fadeUp} className="card overflow-hidden">
                    <div className="px-5 py-4 border-b border-gray-100 dark:border-gray-700/50">
                        <div className="flex items-center gap-2.5">
                            <div className="w-8 h-8 rounded-lg bg-maritime-50 dark:bg-maritime-900/20 flex items-center justify-center">
                                <Calendar className="w-4 h-4 text-maritime-600" />
                            </div>
                            <h2 className="font-semibold text-gray-900 dark:text-white text-sm">
                                Upcoming Maintenance
                            </h2>
                        </div>
                    </div>
                    <div className="divide-y divide-gray-100 dark:divide-gray-700/50">
                        {upcomingLoading ? (
                            <div className="p-8 text-center">
                                <Loader2 className="w-5 h-5 animate-spin mx-auto text-gray-300" />
                            </div>
                        ) : upcoming?.data?.length === 0 ? (
                            <div className="p-8 text-center">
                                <div className="w-12 h-12 rounded-2xl bg-emerald-50 dark:bg-emerald-900/20 flex items-center justify-center mx-auto mb-3">
                                    <CheckCircle className="w-6 h-6 text-emerald-500" />
                                </div>
                                <p className="text-sm text-gray-500 font-medium">No upcoming maintenance</p>
                            </div>
                        ) : (
                            upcoming?.data?.slice(0, 5).map((item: any) => (
                                <div key={item.id} className="px-5 py-3.5 hover:bg-gray-50/80 dark:hover:bg-gray-700/30 transition-colors">
                                    <div className="flex items-center justify-between gap-3">
                                        <div className="min-w-0">
                                            <p className="font-medium text-gray-900 dark:text-white text-sm truncate">
                                                {item.title}
                                            </p>
                                            <p className="text-xs text-gray-500 mt-0.5">
                                                {item.vessel} • {item.machine}
                                            </p>
                                        </div>
                                        <div className="text-right flex-shrink-0">
                                            <p className="text-sm font-semibold text-gray-900 dark:text-white tabular-nums">
                                                {item.date && format(new Date(item.date), 'd MMM')}
                                            </p>
                                            <span className={`text-[11px] font-medium ${item.daysRemaining <= 3 ? 'text-red-500' :
                                                    item.daysRemaining <= 7 ? 'text-amber-500' :
                                                        'text-gray-400'
                                                }`}>
                                                {item.daysRemaining}d left
                                            </span>
                                        </div>
                                    </div>
                                </div>
                            ))
                        )}
                    </div>
                </motion.div>

                {/* Recent Activity */}
                <motion.div variants={fadeUp} className="card overflow-hidden lg:col-span-2">
                    <div className="px-5 py-4 border-b border-gray-100 dark:border-gray-700/50">
                        <h2 className="font-semibold text-gray-900 dark:text-white text-sm">
                            Recent Activities
                        </h2>
                    </div>
                    <div className="divide-y divide-gray-100 dark:divide-gray-700/50">
                        {activityLoading ? (
                            <div className="p-8 text-center">
                                <Loader2 className="w-5 h-5 animate-spin mx-auto text-gray-300" />
                            </div>
                        ) : activity?.data?.length === 0 ? (
                            <div className="p-8 text-center text-sm text-gray-500 font-medium">
                                No recent activity
                            </div>
                        ) : (
                            activity?.data?.map((item: any) => (
                                <div key={item.id} className="px-5 py-3.5 flex items-center justify-between gap-4 hover:bg-gray-50/80 dark:hover:bg-gray-700/30 transition-colors">
                                    <div className="min-w-0">
                                        <p className="text-sm text-gray-900 dark:text-white font-medium">{item.description}</p>
                                        <p className="text-xs text-gray-500 mt-0.5">{item.vessel}</p>
                                    </div>
                                    <div className="text-right flex-shrink-0">
                                        <span className={`badge ${item.status === 'APPROVED' ? 'badge-success' :
                                                item.status === 'REJECTED' ? 'badge-danger' :
                                                    'badge-warning'
                                            }`}>
                                            {item.status === 'APPROVED' ? 'Approved' :
                                                item.status === 'REJECTED' ? 'Rejected' :
                                                    'Pending'}
                                        </span>
                                        <p className="text-[11px] text-gray-400 mt-1 tabular-nums">
                                            {item.date && format(new Date(item.date), 'd MMM HH:mm')}
                                        </p>
                                    </div>
                                </div>
                            ))
                        )}
                    </div>
                </motion.div>
            </div>
        </motion.div>
    );
}
