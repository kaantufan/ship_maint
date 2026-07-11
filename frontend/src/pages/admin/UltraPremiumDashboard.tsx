import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { motion, AnimatePresence } from 'framer-motion';
import {
    Users,
    Pulse as Activity,
    ClipboardText as ClipboardList,
    Clock,
    DownloadSimple as Download,
    CaretDown as ChevronDown,
    Buildings as Building2,
    ArrowUpRight,
    EnvelopeSimple as Mail,
    Phone,
    MapPin,
    Shield,
    TrendUp as TrendingUp,
    ArrowsClockwise as RefreshCw,
    WarningCircle as AlertCircle,
} from '@phosphor-icons/react';
import {
    AreaChart,
    Area,
    Bar,
    Line,
    PieChart,
    Pie,
    Cell,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer,
    Legend,
    ComposedChart,
} from 'recharts';
import { format, formatDistanceToNow } from 'date-fns';

// Premium Components
import NumberTicker from '../../components/admin/premium/NumberTicker';
import ActivityPulse from '../../components/admin/premium/ActivityPulse';
import MetricCard from '../../components/admin/premium/MetricCard';
import StatTrend from '../../components/admin/premium/StatTrend';

// UI Components
import { Card, CardHeader, CardContent } from '../../components/ui/card';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../../components/ui/dialog';

// API
import { analyticsAPI } from '../../services/adminApi';

// ============================================
// TYPES (Real API Response Types)
// ============================================

type Period = '7d' | '30d' | '90d';

// Overview data from API
interface OverviewData {
    totalUsers: number;
    activeUsers24h: number;
    totalTenants: number;
    totalWorks: number;
    worksThisMonth: number;
    userTrend?: number;
    workTrend?: number;
    activeNow?: number;
}

// Users analytics from API
interface UsersAnalytics {
    dailyActive: Array<{ date: string; count: number }>;
    monthlyActive: Array<{ date: string; count: number }>;
    newUsers: Array<{ date: string; count: number }>;
}

// Works analytics from API
interface WorksAnalytics {
    creationTrend: Array<{ date: string; count: number }>;
    statusDistribution: Array<{ status: string; count: number }>;
    avgCompletionTime: number;
    completionTrend?: Array<{ date: string; count: number }>;
}

// Activity log from API
interface ActivityLog {
    id: string;
    action: string;
    user: {
        id: string;
        name: string;
        email: string;
        avatar?: string;
    };
    tenant?: {
        id: string;
        name: string;
    };
    timestamp: string;
    description: string;
    metadata?: Record<string, unknown>;
}

// User from API
interface User {
    id: string;
    name: string;
    email: string;
    role: string;
    company: string;
    companyId: string;
    lastActive: string;
    workCount: number;
    status: 'active' | 'inactive';
    avatar?: string;
    phone?: string;
    location?: string;
    joinDate: string;
}

// Top company from API
interface TopCompany {
    id: string;
    name: string;
    userCount: number;
    workCount: number;
    trend?: number;
}

// ============================================
// SKELETON COMPONENTS
// ============================================

function MetricCardSkeleton() {
    return (
        <div className="rounded-xl bg-white/5 backdrop-blur-md border border-white/10 p-6 animate-pulse">
            <div className="flex items-center gap-3 mb-4">
                <div className="w-10 h-10 rounded-lg bg-white/10" />
                <div className="h-4 w-24 bg-white/10 rounded" />
            </div>
            <div className="h-9 w-32 bg-white/10 rounded mb-4" />
            <div className="h-10 bg-white/10 rounded" />
        </div>
    );
}

function ChartSkeleton({ height = 300 }: { height?: number }) {
    return (
        <div
            className="w-full bg-white/5 rounded-lg animate-pulse"
            style={{ height }}
        />
    );
}

function TableSkeleton({ rows = 5 }: { rows?: number }) {
    return (
        <div className="space-y-3">
            {Array.from({ length: rows }).map((_, i) => (
                <div key={i} className="flex items-center gap-4 p-3 bg-white/5 rounded-lg animate-pulse">
                    <div className="w-9 h-9 rounded-full bg-white/10" />
                    <div className="flex-1 space-y-2">
                        <div className="h-4 w-1/3 bg-white/10 rounded" />
                        <div className="h-3 w-1/4 bg-white/10 rounded" />
                    </div>
                </div>
            ))}
        </div>
    );
}

// ============================================
// ACTIVITY LOG HELPERS
// ============================================

function getActivityIcon(action: string) {
    const iconClass = "w-4 h-4";
    if (action.includes('LOGIN') || action.includes('login')) {
        return <Users className={iconClass} />;
    }
    if (action.includes('WORK') && action.includes('CREATE')) {
        return <ClipboardList className={iconClass} />;
    }
    if (action.includes('WORK') && (action.includes('COMPLETE') || action.includes('UPDATE'))) {
        return <TrendingUp className={iconClass} />;
    }
    if (action.includes('TENANT') || action.includes('COMPANY')) {
        return <Building2 className={iconClass} />;
    }
    return <Activity className={iconClass} />;
}

function getActivityColor(action: string) {
    if (action.includes('LOGIN') || action.includes('login')) {
        return 'bg-blue-500/20 text-blue-400';
    }
    if (action.includes('WORK') && action.includes('CREATE')) {
        return 'bg-amber-500/20 text-amber-400';
    }
    if (action.includes('WORK') && (action.includes('COMPLETE') || action.includes('UPDATE'))) {
        return 'bg-emerald-500/20 text-emerald-400';
    }
    if (action.includes('TENANT') || action.includes('COMPANY')) {
        return 'bg-purple-500/20 text-purple-400';
    }
    return 'bg-zinc-500/20 text-zinc-400';
}

// Status colors for work distribution
const STATUS_COLORS: Record<string, string> = {
    'pending': '#f59e0b',
    'in_progress': '#3b82f6',
    'completed': '#10b981',
    'cancelled': '#ef4444',
    'on_hold': '#8b5cf6',
    'draft': '#6b7280',
    'PENDING': '#f59e0b',
    'IN_PROGRESS': '#3b82f6',
    'COMPLETED': '#10b981',
    'CANCELLED': '#ef4444',
    'ON_HOLD': '#8b5cf6',
    'DRAFT': '#6b7280',
};

// ============================================
// USER DETAIL MODAL
// ============================================

function UserDetailModal({ user, isOpen, onClose }: { user: User | null; isOpen: boolean; onClose: () => void }) {
    const { t } = useTranslation();
    if (!user) return null;

    return (
        <Dialog open={isOpen} onOpenChange={onClose}>
            <DialogContent className="max-w-lg bg-[#0f1117] border-white/10 text-zinc-50">
                <DialogHeader>
                    <DialogTitle className="text-xl font-bold text-zinc-50">{t('admin.dashboard.userModal.title')}</DialogTitle>
                </DialogHeader>

                <div className="space-y-6">
                    {/* Profile Header */}
                    <div className="flex items-center gap-4">
                        {user.avatar ? (
                            <img
                                src={user.avatar}
                                alt={user.name}
                                className="w-16 h-16 rounded-full object-cover"
                            />
                        ) : (
                            <div className="w-16 h-16 rounded-full bg-gradient-to-br from-amber-500 to-amber-600 flex items-center justify-center text-xl font-bold text-zinc-900">
                                {user.name.split(' ').map(n => n[0]).join('')}
                            </div>
                        )}
                        <div>
                            <h3 className="text-lg font-semibold text-zinc-50">{user.name}</h3>
                            <p className="text-sm text-zinc-400">{t('admin.dashboard.userModal.roleAtCompany', { role: user.role, company: user.company })}</p>
                            <div className="flex items-center gap-2 mt-1">
                                <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium ${
                                    user.status === 'active' ? 'bg-emerald-500/20 text-emerald-400' : 'bg-zinc-500/20 text-zinc-400'
                                }`}>
                                    <ActivityPulse active={user.status === 'active'} size="sm" />
                                    {user.status === 'active' ? t('common.active') : t('common.inactive')}
                                </span>
                            </div>
                        </div>
                    </div>

                    {/* Stats Grid */}
                    <div className="grid grid-cols-2 gap-4">
                        <div className="bg-white/5 rounded-lg p-4 border border-white/10">
                            <div className="flex items-center gap-2 text-zinc-400 mb-1">
                                <ClipboardList className="w-4 h-4" />
                                <span className="text-xs">{t('admin.dashboard.userModal.totalWorks')}</span>
                            </div>
                            <p className="text-2xl font-bold text-zinc-50">{user.workCount}</p>
                        </div>
                        <div className="bg-white/5 rounded-lg p-4 border border-white/10">
                            <div className="flex items-center gap-2 text-zinc-400 mb-1">
                                <Clock className="w-4 h-4" />
                                <span className="text-xs">{t('devices.lastActive')}</span>
                            </div>
                            <p className="text-sm font-medium text-zinc-50">
                                {(user.lastActive ? formatDistanceToNow(new Date(user.lastActive), { addSuffix: true }) : t('admin.dashboard.never'))}
                            </p>
                        </div>
                    </div>

                    {/* Contact Info */}
                    <div className="space-y-3">
                        <div className="flex items-center gap-3 text-sm">
                            <Mail className="w-4 h-4 text-zinc-400" />
                            <span className="text-zinc-300">{user.email}</span>
                        </div>
                        {user.phone && (
                            <div className="flex items-center gap-3 text-sm">
                                <Phone className="w-4 h-4 text-zinc-400" />
                                <span className="text-zinc-300">{user.phone}</span>
                            </div>
                        )}
                        {user.location && (
                            <div className="flex items-center gap-3 text-sm">
                                <MapPin className="w-4 h-4 text-zinc-400" />
                                <span className="text-zinc-300">{user.location}</span>
                            </div>
                        )}
                        <div className="flex items-center gap-3 text-sm">
                            <Clock className="w-4 h-4 text-zinc-400" />
                            <span className="text-zinc-300">{t('admin.dashboard.userModal.joined', { date: user.joinDate ? format(new Date(user.joinDate), 'MMM dd, yyyy') : '-' })}</span>
                        </div>
                    </div>

                    {/* Actions */}
                    <div className="flex gap-3 pt-4 border-t border-white/10">
                        <Button variant="outline" className="flex-1 border-white/20 hover:bg-white/5 text-zinc-300">
                            <Mail className="w-4 h-4 mr-2" />
                            {t('admin.dashboard.userModal.contact')}
                        </Button>
                        <Button className="flex-1 bg-amber-500 hover:bg-amber-600 text-zinc-900 font-medium">
                            <Shield className="w-4 h-4 mr-2" />
                            {t('admin.dashboard.userModal.manageAccess')}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

// ============================================
// ERROR & EMPTY STATES
// ============================================

function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
    const { t } = useTranslation();
    return (
        <div className="flex flex-col items-center justify-center p-8 bg-white/5 rounded-xl border border-white/10">
            <AlertCircle className="w-12 h-12 text-rose-400 mb-4" />
            <p className="text-zinc-300 mb-4">{message}</p>
            <Button onClick={onRetry} variant="outline" className="border-white/20 hover:bg-white/5">
                <RefreshCw className="w-4 h-4 mr-2" />
                {t('common.retry')}
            </Button>
        </div>
    );
}

function EmptyState({ message }: { message: string }) {
    return (
        <div className="flex flex-col items-center justify-center p-8 bg-white/5 rounded-xl border border-white/10">
            <p className="text-zinc-400">{message}</p>
        </div>
    );
}

// ============================================
// MAIN DASHBOARD COMPONENT
// ============================================

export default function UltraPremiumDashboard() {
    const { t } = useTranslation();
    const [selectedPeriod, setSelectedPeriod] = useState<Period>('30d');
    const [selectedUser, setSelectedUser] = useState<User | null>(null);
    const [isUserModalOpen, setIsUserModalOpen] = useState(false);
    const [isPeriodDropdownOpen, setIsPeriodDropdownOpen] = useState(false);

    // ==========================================
    // REAL API QUERIES
    // ==========================================

    // Overview stats - refetch every 30s
    const {
        data: overview,
        isLoading: isOverviewLoading,
        error: overviewError,
        refetch: refetchOverview,
    } = useQuery<OverviewData>({
        queryKey: ['admin', 'overview'],
        queryFn: () => analyticsAPI.getOverview(),
        refetchInterval: 30000,
    });

    // Users analytics - depends on period
    const {
        data: usersAnalytics,
        isLoading: isUsersLoading,
        error: usersError,
        refetch: refetchUsers,
    } = useQuery<UsersAnalytics>({
        queryKey: ['admin', 'users', selectedPeriod],
        queryFn: () => analyticsAPI.getUsers(selectedPeriod),
    });

    // Works analytics - depends on period
    const {
        data: worksAnalytics,
        isLoading: isWorksLoading,
        error: worksError,
        refetch: refetchWorks,
    } = useQuery<WorksAnalytics>({
        queryKey: ['admin', 'works', selectedPeriod],
        queryFn: () => analyticsAPI.getWorks(selectedPeriod),
    });

    // Activity logs - refetch every 10s
    const {
        data: activityLogsData,
        isLoading: isLogsLoading,
        error: logsError,
        refetch: refetchLogs,
    } = useQuery({
        queryKey: ['admin', 'logs'],
        queryFn: () => analyticsAPI.getActivityLogs({ limit: 50 }),
        refetchInterval: 10000,
    });

    // AI usage analytics
    const {
        data: aiUsage,
        isLoading: isAiLoading,
    } = useQuery({
        queryKey: ['admin', 'ai-usage', selectedPeriod],
        queryFn: () => analyticsAPI.getAiUsage(selectedPeriod),
    });

    // System health snapshot — refetch every 30s
    const {
        data: systemHealth,
        isLoading: isHealthLoading,
        refetch: refetchHealth,
    } = useQuery({
        queryKey: ['admin', 'system-health'],
        queryFn: () => analyticsAPI.getSystemHealth(),
        refetchInterval: 30000,
    });

    // ==========================================
    // DERIVED DATA
    // ==========================================

    // Transform users analytics for area chart (DAU + MAU)
    const activityChartData = useMemo(() => {
        if (!usersAnalytics?.dailyActive) return [];

        return usersAnalytics.dailyActive.map((day: { date: string; count: number }, index: number) => ({
            date: day.date ? format(new Date(day.date), 'MMM dd') : '',
            dau: day.count,
            mau: usersAnalytics.monthlyActive?.[index]?.count || day.count * 3,
        }));
    }, [usersAnalytics]);

    // Transform works analytics for combo chart
    const workTrendData = useMemo(() => {
        if (!worksAnalytics?.creationTrend) return [];

        return worksAnalytics.creationTrend.map((day: { date: string; count: number }, index: number) => ({
            date: day.date ? format(new Date(day.date), 'MMM dd') : '',
            created: day.count,
            completed: worksAnalytics.completionTrend?.[index]?.count || Math.floor(day.count * 0.7),
        }));
    }, [worksAnalytics]);

    // Transform status distribution for pie chart
    const workDistributionData = useMemo(() => {
        if (!worksAnalytics?.statusDistribution) return [];

        return worksAnalytics.statusDistribution.map((item: { status: string; count: number }) => ({
            name: item.status.replace(/_/g, ' ').replace(/\b\w/g, (l: string) => l.toUpperCase()),
            value: item.count,
            color: STATUS_COLORS[item.status] || '#6b7280',
        }));
    }, [worksAnalytics]);

    // Activity logs - safely extract array from API response
    const activityLogs: ActivityLog[] = useMemo(() => {
        if (!activityLogsData) return [];
        // API returns { data: { logs: [...], totalCount: number } }
        // or directly { logs: [...], totalCount: number }
        const responseData = activityLogsData.data || activityLogsData;
        return responseData.logs || [];
    }, [activityLogsData]);

    // Recent users from users analytics or separate endpoint
    const recentUsers: User[] = useMemo(() => {
        // If API provides recent users, use them; otherwise return empty
        // This should be populated from a separate endpoint or included in overview
        return [];
    }, []);

    // Top companies
    const topCompanies: TopCompany[] = useMemo(() => {
        // If API provides top companies, use them; otherwise return empty
        return [];
    }, []);

    // Sparkline data for metric cards (last 7 days)
    const userSparkline = useMemo(() => {
        if (!usersAnalytics?.dailyActive) return [];
        return usersAnalytics.dailyActive.slice(-7).map((d: { date: string; count: number }) => d.count);
    }, [usersAnalytics]);

    const workSparkline = useMemo(() => {
        if (!worksAnalytics?.creationTrend) return [];
        return worksAnalytics.creationTrend.slice(-7).map((d: { date: string; count: number }) => d.count);
    }, [worksAnalytics]);

    // ==========================================
    // HANDLERS
    // ==========================================

    const handleExport = () => {
        const data = {
            period: selectedPeriod,
            generatedAt: new Date().toISOString(),
            overview,
            usersAnalytics,
            worksAnalytics,
            activityLogs,
        };
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `analytics-${selectedPeriod}-${format(new Date(), 'yyyy-MM-dd')}.json`;
        a.click();
        URL.revokeObjectURL(url);
    };

    const handleRefresh = () => {
        refetchOverview();
        refetchUsers();
        refetchWorks();
        refetchLogs();
    };

    const handleUserClick = (user: User) => {
        setSelectedUser(user);
        setIsUserModalOpen(true);
    };

    // ==========================================
    // RENDER HELPERS
    // ==========================================

    const hasAnyError = overviewError || usersError || worksError || logsError;

    // Animation variants
    const containerVariants = {
        hidden: { opacity: 0 },
        visible: {
            opacity: 1,
            transition: { staggerChildren: 0.1 },
        },
    };

    const itemVariants = {
        hidden: { opacity: 0, y: 20 },
        visible: {
            opacity: 1,
            y: 0,
            transition: { duration: 0.4, ease: "easeOut" as const },
        },
    };

    return (
        <div className="min-h-screen bg-[#0a0a0f]">
            <div className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
                {/* ==========================================
                    HEADER SECTION (Sticky, Glassmorphism)
                ========================================== */}
                <motion.div
                    initial={false}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5 }}
                    className="sticky top-0 z-40 -mx-4 px-4 py-4 bg-[#0a0a0f]/80 backdrop-blur-xl border-b border-white/10 lg:mx-0 lg:px-0 lg:rounded-xl lg:border lg:bg-white/5 lg:backdrop-blur-md"
                >
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                        {/* Left: Logo + Title */}
                        <div className="flex items-center gap-3">
                            <div className="w-10 h-10 rounded-lg bg-gradient-to-br from-amber-500 to-amber-600 flex items-center justify-center">
                                <Activity className="w-5 h-5 text-zinc-900" />
                            </div>
                            <div>
                                <h1 className="text-xl font-bold text-zinc-100">
                                    {t('admin.dashboard.title')}
                                </h1>
                                <p className="text-sm text-zinc-400">{t('admin.dashboard.subtitle')}</p>
                            </div>
                        </div>

                        {/* Right: Period Selector + Refresh + Export */}
                        <div className="flex items-center gap-3">
                            {/* Period Selector - Segmented Control */}
                            <div className="flex items-center bg-white/5 rounded-lg p-1 border border-white/10">
                                {(['7d', '30d', '90d'] as Period[]).map((period) => (
                                    <button
                                        key={period}
                                        onClick={() => setSelectedPeriod(period)}
                                        className={`px-3 py-1.5 text-sm font-medium rounded-md transition-all ${
                                            selectedPeriod === period
                                                ? 'bg-amber-500 text-zinc-900'
                                                : 'text-zinc-400 hover:text-zinc-200'
                                        }`}
                                    >
                                        {period === '7d' ? '7d' : period === '30d' ? '30d' : '90d'}
                                    </button>
                                ))}
                            </div>

                            {/* Refresh Button */}
                            <Button
                                onClick={handleRefresh}
                                variant="outline"
                                size="icon"
                                className="border-white/20 hover:bg-white/5 text-zinc-400"
                            >
                                <RefreshCw className="w-4 h-4" />
                            </Button>

                            {/* Export Dropdown */}
                            <div className="relative">
                                <Button
                                    onClick={() => setIsPeriodDropdownOpen(!isPeriodDropdownOpen)}
                                    variant="outline"
                                    className="border-white/20 hover:bg-white/5 text-zinc-300"
                                >
                                    <Download className="w-4 h-4 mr-2" />
                                    {t('common.export')}
                                    <ChevronDown className={`w-4 h-4 ml-2 transition-transform ${isPeriodDropdownOpen ? 'rotate-180' : ''}`} />
                                </Button>

                                <AnimatePresence>
                                    {isPeriodDropdownOpen && (
                                        <motion.div
                                            initial={false}
                                            animate={{ opacity: 1, y: 0 }}
                                            exit={{ opacity: 0, y: -10 }}
                                            className="absolute right-0 mt-2 w-48 bg-[#0f1117] border border-white/10 rounded-lg shadow-2xl z-50 overflow-hidden"
                                        >
                                            <button
                                                onClick={() => {
                                                    handleExport();
                                                    setIsPeriodDropdownOpen(false);
                                                }}
                                                className="w-full px-4 py-2.5 text-left text-sm text-zinc-300 hover:bg-white/5 transition-colors flex items-center gap-2"
                                            >
                                                <Download className="w-4 h-4" />
                                                {t('admin.dashboard.exportJson')}
                                            </button>
                                        </motion.div>
                                    )}
                                </AnimatePresence>
                            </div>
                        </div>
                    </div>
                </motion.div>

                {/* Error State */}
                {hasAnyError && (
                    <ErrorState
                        message={t('admin.dashboard.loadError')}
                        onRetry={handleRefresh}
                    />
                )}

                {/* ==========================================
                    ROW 1: METRIC CARDS (4 columns)
                ========================================== */}
                <motion.div
                    variants={containerVariants}
                    initial="hidden"
                    animate="visible"
                    className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6"
                >
                    {isOverviewLoading ? (
                        <>
                            <MetricCardSkeleton />
                            <MetricCardSkeleton />
                            <MetricCardSkeleton />
                            <MetricCardSkeleton />
                        </>
                    ) : (
                        <>
                            {/* Total Users */}
                            <motion.div variants={itemVariants}>
                                <MetricCard
                                    title={t('admin.dashboard.totalUsers')}
                                    value={overview?.totalUsers || 0}
                                    trend={overview?.userTrend || 12.5}
                                    icon={Users}
                                    sparklineData={userSparkline}
                                />
                            </motion.div>

                            {/* Active Now */}
                            <motion.div variants={itemVariants}>
                                <Card className="relative overflow-hidden p-6 bg-white/5 backdrop-blur-md border border-white/10 rounded-xl hover:bg-white/[0.07] hover:border-white/20 transition-all duration-300 group">
                                    <div className="absolute -right-10 -top-10 w-32 h-32 bg-emerald-500/10 rounded-full blur-3xl group-hover:bg-emerald-500/20 transition-all duration-500" />
                                    <div className="relative z-10">
                                        <div className="flex items-center justify-between mb-4">
                                            <div className="flex items-center gap-3">
                                                <div className="w-10 h-10 rounded-lg bg-emerald-500/10 flex items-center justify-center">
                                                    <Activity className="w-5 h-5 text-emerald-500" />
                                                </div>
                                                <span className="text-sm font-medium text-zinc-400">{t('admin.dashboard.activeNow')}</span>
                                            </div>
                                            <ActivityPulse active={true} size="md" />
                                        </div>
                                        <div className="flex items-baseline gap-2">
                                            <NumberTicker
                                                value={overview?.activeUsers24h || overview?.activeNow || 0}
                                                className="text-3xl font-bold text-zinc-50"
                                            />
                                            <span className="text-xs text-emerald-400 font-medium">{t('admin.dashboard.liveLower')}</span>
                                        </div>
                                        <p className="text-xs text-zinc-500 mt-2">{t('admin.dashboard.activeNowDesc')}</p>
                                    </div>
                                </Card>
                            </motion.div>

                            {/* Total Works */}
                            <motion.div variants={itemVariants}>
                                <MetricCard
                                    title={t('admin.dashboard.userModal.totalWorks')}
                                    value={overview?.totalWorks || 0}
                                    trend={overview?.workTrend || 8.3}
                                    icon={ClipboardList}
                                    sparklineData={workSparkline}
                                />
                            </motion.div>

                            {/* Avg Session */}
                            <motion.div variants={itemVariants}>
                                <Card className="relative overflow-hidden p-6 bg-white/5 backdrop-blur-md border border-white/10 rounded-xl hover:bg-white/[0.07] hover:border-white/20 transition-all duration-300 group">
                                    <div className="absolute -right-10 -top-10 w-32 h-32 bg-blue-500/10 rounded-full blur-3xl group-hover:bg-blue-500/20 transition-all duration-500" />
                                    <div className="relative z-10">
                                        <div className="flex items-center justify-between mb-4">
                                            <div className="flex items-center gap-3">
                                                <div className="w-10 h-10 rounded-lg bg-blue-500/10 flex items-center justify-center">
                                                    <Clock className="w-5 h-5 text-blue-500" />
                                                </div>
                                                <span className="text-sm font-medium text-zinc-400">{t('admin.dashboard.worksThisMonth')}</span>
                                            </div>
                                        </div>
                                        <div className="flex items-baseline gap-1">
                                            <NumberTicker
                                                value={overview?.worksThisMonth || 0}
                                                className="text-3xl font-bold text-zinc-50"
                                            />
                                        </div>
                                        <p className="text-xs text-zinc-500 mt-2">{t('admin.dashboard.worksThisMonthDesc')}</p>
                                    </div>
                                </Card>
                            </motion.div>
                        </>
                    )}
                </motion.div>

                {/* ==========================================
                    ROW 2: CHARTS (60/40 split)
                ========================================== */}
                <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
                    {/* User Activity Chart - 3 cols (60%) */}
                    <motion.div
                        initial={false}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: 0.2 }}
                        className="lg:col-span-3"
                    >
                        <Card className="h-full bg-white/5 backdrop-blur-md border border-white/10 rounded-xl overflow-hidden">
                            <CardHeader className="p-6 border-b border-white/10">
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-3">
                                        <div className="w-10 h-10 rounded-lg bg-amber-500/10 flex items-center justify-center">
                                            <Users className="w-5 h-5 text-amber-500" />
                                        </div>
                                        <div>
                                            <h3 className="text-lg font-semibold text-zinc-100">{t('admin.dashboard.userActivity')}</h3>
                                            <p className="text-sm text-zinc-400">{t('admin.dashboard.userActivityDesc')}</p>
                                        </div>
                                    </div>
                                </div>
                            </CardHeader>
                            <CardContent className="p-6">
                                {isUsersLoading ? (
                                    <ChartSkeleton height={300} />
                                ) : activityChartData.length === 0 ? (
                                    <EmptyState message={t('admin.dashboard.noUserActivity')} />
                                ) : (
                                    <div className="h-[300px]">
                                        <ResponsiveContainer width="100%" height="100%">
                                            <AreaChart data={activityChartData} margin={{ top: 10, right: 10, bottom: 0, left: 0 }}>
                                                <defs>
                                                    <linearGradient id="dauGradient" x1="0" y1="0" x2="0" y2="1">
                                                        <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.3} />
                                                        <stop offset="95%" stopColor="#f59e0b" stopOpacity={0} />
                                                    </linearGradient>
                                                    <linearGradient id="mauGradient" x1="0" y1="0" x2="0" y2="1">
                                                        <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.3} />
                                                        <stop offset="95%" stopColor="#3b82f6" stopOpacity={0} />
                                                    </linearGradient>
                                                </defs>
                                                <CartesianGrid strokeDasharray="3 3" stroke="#27272a" vertical={false} />
                                                <XAxis
                                                    dataKey="date"
                                                    stroke="#52525b"
                                                    fontSize={12}
                                                    tickLine={false}
                                                    axisLine={false}
                                                />
                                                <YAxis
                                                    stroke="#52525b"
                                                    fontSize={12}
                                                    tickLine={false}
                                                    axisLine={false}
                                                />
                                                <Tooltip
                                                    contentStyle={{
                                                        backgroundColor: '#0f1117',
                                                        border: '1px solid rgba(255,255,255,0.1)',
                                                        borderRadius: '8px',
                                                        color: '#fafafa',
                                                    }}
                                                />
                                                <Legend wrapperStyle={{ paddingTop: '20px' }} />
                                                <Area
                                                    type="monotone"
                                                    dataKey="dau"
                                                    name={t('admin.dashboard.dau')}
                                                    stroke="#f59e0b"
                                                    strokeWidth={2}
                                                    fill="url(#dauGradient)"
                                                    animationDuration={1500}
                                                />
                                                <Area
                                                    type="monotone"
                                                    dataKey="mau"
                                                    name={t('admin.dashboard.mau')}
                                                    stroke="#3b82f6"
                                                    strokeWidth={2}
                                                    fill="url(#mauGradient)"
                                                    animationDuration={1500}
                                                />
                                            </AreaChart>
                                        </ResponsiveContainer>
                                    </div>
                                )}
                            </CardContent>
                        </Card>
                    </motion.div>

                    {/* Work Status Distribution - 2 cols (40%) */}
                    <motion.div
                        initial={false}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: 0.3 }}
                        className="lg:col-span-2"
                    >
                        <Card className="h-full bg-white/5 backdrop-blur-md border border-white/10 rounded-xl overflow-hidden">
                            <CardHeader className="p-6 border-b border-white/10">
                                <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 rounded-lg bg-amber-500/10 flex items-center justify-center">
                                        <ClipboardList className="w-5 h-5 text-amber-500" />
                                    </div>
                                    <div>
                                        <h3 className="text-lg font-semibold text-zinc-100">{t('admin.dashboard.worksByStatus')}</h3>
                                        <p className="text-sm text-zinc-400">{t('admin.dashboard.worksByStatusDesc')}</p>
                                    </div>
                                </div>
                            </CardHeader>
                            <CardContent className="p-6">
                                {isWorksLoading ? (
                                    <ChartSkeleton height={300} />
                                ) : workDistributionData.length === 0 ? (
                                    <EmptyState message={t('admin.dashboard.noWorkStatus')} />
                                ) : (
                                    <div className="h-[300px]">
                                        <ResponsiveContainer width="100%" height="100%">
                                            <PieChart>
                                                <Pie
                                                    data={workDistributionData}
                                                    cx="50%"
                                                    cy="50%"
                                                    innerRadius={60}
                                                    outerRadius={100}
                                                    paddingAngle={2}
                                                    dataKey="value"
                                                    animationDuration={1500}
                                                >
                                                    {workDistributionData.map((entry: { name: string; value: number; color: string }, index: number) => (
                                                        <Cell key={`cell-${index}`} fill={entry.color} />
                                                    ))}
                                                </Pie>
                                                <Tooltip
                                                    contentStyle={{
                                                        backgroundColor: '#0f1117',
                                                        border: '1px solid rgba(255,255,255,0.1)',
                                                        borderRadius: '8px',
                                                        color: '#fafafa',
                                                    }}
                                                    formatter={(value) => [typeof value === 'number' ? value.toLocaleString() : value, t('admin.dashboard.count')]}
                                                />
                                                <Legend
                                                    verticalAlign="bottom"
                                                    height={36}
                                                    wrapperStyle={{ paddingTop: '20px' }}
                                                />
                                            </PieChart>
                                        </ResponsiveContainer>
                                    </div>
                                )}
                            </CardContent>
                        </Card>
                    </motion.div>
                </div>

                {/* ==========================================
                    ROW 3: WORK TRENDS (Full width)
                ========================================== */}
                <motion.div
                    initial={false}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.4 }}
                >
                    <Card className="bg-white/5 backdrop-blur-md border border-white/10 rounded-xl overflow-hidden">
                        <CardHeader className="p-6 border-b border-white/10">
                            <div className="flex items-center gap-3">
                                <div className="w-10 h-10 rounded-lg bg-amber-500/10 flex items-center justify-center">
                                    <TrendingUp className="w-5 h-5 text-amber-500" />
                                </div>
                                <div>
                                    <h3 className="text-lg font-semibold text-zinc-100">{t('admin.dashboard.workTrends')}</h3>
                                    <p className="text-sm text-zinc-400">{t('admin.dashboard.workTrendsDesc')}</p>
                                </div>
                            </div>
                        </CardHeader>
                        <CardContent className="p-6">
                            {isWorksLoading ? (
                                <ChartSkeleton height={300} />
                            ) : workTrendData.length === 0 ? (
                                <EmptyState message={t('admin.dashboard.noWorkTrend')} />
                            ) : (
                                <div className="h-[300px]">
                                    <ResponsiveContainer width="100%" height="100%">
                                        <ComposedChart data={workTrendData} margin={{ top: 10, right: 10, bottom: 0, left: 0 }}>
                                            <CartesianGrid strokeDasharray="3 3" stroke="#27272a" vertical={false} />
                                            <XAxis
                                                dataKey="date"
                                                stroke="#52525b"
                                                fontSize={12}
                                                tickLine={false}
                                                axisLine={false}
                                            />
                                            <YAxis
                                                stroke="#52525b"
                                                fontSize={12}
                                                tickLine={false}
                                                axisLine={false}
                                            />
                                            <Tooltip
                                                contentStyle={{
                                                    backgroundColor: '#0f1117',
                                                    border: '1px solid rgba(255,255,255,0.1)',
                                                    borderRadius: '8px',
                                                    color: '#fafafa',
                                                }}
                                            />
                                            <Legend />
                                            <Bar
                                                dataKey="created"
                                                name={t('certificates.created')}
                                                fill="#f59e0b"
                                                radius={[4, 4, 0, 0]}
                                                animationDuration={1500}
                                            />
                                            <Line
                                                type="monotone"
                                                dataKey="completed"
                                                name={t('workOrders.completed')}
                                                stroke="#10b981"
                                                strokeWidth={2}
                                                dot={{ fill: '#10b981', strokeWidth: 0, r: 4 }}
                                                animationDuration={1500}
                                            />
                                        </ComposedChart>
                                    </ResponsiveContainer>
                                </div>
                            )}
                        </CardContent>
                    </Card>
                </motion.div>

                {/* ==========================================
                    ROW 4: ACTIVITY FEED & TOP COMPANIES (50/50)
                ========================================== */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    {/* Activity Feed */}
                    <motion.div
                        initial={false}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: 0.5 }}
                    >
                        <Card className="h-full bg-white/5 backdrop-blur-md border border-white/10 rounded-xl overflow-hidden">
                            <CardHeader className="p-6 border-b border-white/10">
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-3">
                                        <div className="w-10 h-10 rounded-lg bg-amber-500/10 flex items-center justify-center">
                                            <Activity className="w-5 h-5 text-amber-500" />
                                        </div>
                                        <div>
                                            <h3 className="text-lg font-semibold text-zinc-100">{t('admin.dashboard.liveActivity')}</h3>
                                            <p className="text-sm text-zinc-400">{t('admin.dashboard.liveActivityDesc')}</p>
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <ActivityPulse active={true} size="sm" />
                                        <span className="text-xs text-emerald-400">{t('common.live')}</span>
                                    </div>
                                </div>
                            </CardHeader>
                            <CardContent className="p-0">
                                <div className="max-h-96 overflow-y-auto p-6 space-y-3">
                                    {isLogsLoading ? (
                                        <TableSkeleton rows={6} />
                                    ) : activityLogs.length === 0 ? (
                                        <EmptyState message={t('admin.dashboard.noActivityLogs')} />
                                    ) : (
                                        activityLogs.slice(0, 20).map((log, index) => (
                                            <motion.div
                                                key={log.id}
                                                initial={false}
                                                animate={{ opacity: 1, x: 0 }}
                                                transition={{ delay: index * 0.05 }}
                                                className="flex items-start gap-3 p-3 bg-white/[0.03] hover:bg-white/[0.05] rounded-lg transition-colors border border-white/5"
                                            >
                                                <div className={`w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 ${getActivityColor(log.action)}`}>
                                                    {getActivityIcon(log.action)}
                                                </div>
                                                <div className="flex-1 min-w-0">
                                                    <p className="text-sm text-zinc-300 font-medium truncate">
                                                        {log.description || log.action}
                                                    </p>
                                                    <div className="flex items-center gap-2 mt-1">
                                                        {log.user?.name && (
                                                            <span className="text-xs text-zinc-500">{log.user.name}</span>
                                                        )}
                                                        <span className="text-xs text-zinc-600">
                                                            {formatDistanceToNow(new Date((log as any).timestamp || (log as any).createdAt || Date.now()), { addSuffix: true })}
                                                        </span>
                                                    </div>
                                                </div>
                                            </motion.div>
                                        ))
                                    )}
                                </div>
                            </CardContent>
                        </Card>
                    </motion.div>

                    {/* Top Companies */}
                    <motion.div
                        initial={false}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: 0.6 }}
                    >
                        <Card className="h-full bg-white/5 backdrop-blur-md border border-white/10 rounded-xl overflow-hidden">
                            <CardHeader className="p-6 border-b border-white/10">
                                <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 rounded-lg bg-amber-500/10 flex items-center justify-center">
                                        <Building2 className="w-5 h-5 text-amber-500" />
                                    </div>
                                    <div>
                                        <h3 className="text-lg font-semibold text-zinc-100">{t('admin.dashboard.topCompanies')}</h3>
                                        <p className="text-sm text-zinc-400">{t('admin.dashboard.topCompaniesDesc')}</p>
                                    </div>
                                </div>
                            </CardHeader>
                            <CardContent className="p-6">
                                {topCompanies.length === 0 ? (
                                    <EmptyState message={t('admin.dashboard.noCompanyData')} />
                                ) : (
                                    <div className="space-y-3">
                                        {topCompanies.slice(0, 5).map((company, index) => (
                                            <div
                                                key={company.id}
                                                className="flex items-center gap-4 p-3 bg-white/[0.03] rounded-lg border border-white/5"
                                            >
                                                <div className="w-8 h-8 rounded-lg bg-amber-500/10 flex items-center justify-center text-amber-500 font-bold text-sm">
                                                    {index + 1}
                                                </div>
                                                <div className="flex-1 min-w-0">
                                                    <p className="text-sm font-medium text-zinc-200 truncate">{company.name}</p>
                                                    <div className="flex items-center gap-3 mt-1 text-xs text-zinc-500">
                                                        <span>{t('admin.dashboard.usersCount', { count: company.userCount })}</span>
                                                        <span>•</span>
                                                        <span>{t('admin.dashboard.worksCount', { count: company.workCount })}</span>
                                                    </div>
                                                </div>
                                                {company.trend !== undefined && (
                                                    <StatTrend value={company.trend} />
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </CardContent>
                        </Card>
                    </motion.div>
                </div>

                {/* ==========================================
                    ROW 5: RECENT USERS TABLE (Full width)
                ========================================== */}
                <motion.div
                    initial={false}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.7 }}
                >
                    <Card className="bg-white/5 backdrop-blur-md border border-white/10 rounded-xl overflow-hidden">
                        <CardHeader className="p-6 border-b border-white/10">
                            <div className="flex items-center justify-between">
                                <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 rounded-lg bg-amber-500/10 flex items-center justify-center">
                                        <Users className="w-5 h-5 text-amber-500" />
                                    </div>
                                    <div>
                                        <h3 className="text-lg font-semibold text-zinc-100">{t('admin.dashboard.recentUsers')}</h3>
                                        <p className="text-sm text-zinc-400">{t('admin.dashboard.recentUsersDesc')}</p>
                                    </div>
                                </div>
                                <Button variant="ghost" size="sm" className="text-amber-500 hover:text-amber-400 hover:bg-amber-500/10">
                                    {t('admin.dashboard.viewAll')}
                                    <ArrowUpRight className="w-4 h-4 ml-1" />
                                </Button>
                            </div>
                        </CardHeader>
                        <CardContent className="p-0">
                            <div className="overflow-x-auto">
                                <table className="w-full">
                                    <thead>
                                        <tr className="border-b border-white/10">
                                            <th className="text-left py-4 px-6 text-xs font-medium text-zinc-500 uppercase tracking-wider">{t('admin.dashboard.table.user')}</th>
                                            <th className="text-left py-4 px-6 text-xs font-medium text-zinc-500 uppercase tracking-wider">{t('admin.dashboard.table.company')}</th>
                                            <th className="text-left py-4 px-6 text-xs font-medium text-zinc-500 uppercase tracking-wider">{t('personnel.role')}</th>
                                            <th className="text-left py-4 px-6 text-xs font-medium text-zinc-500 uppercase tracking-wider">{t('admin.dashboard.table.works')}</th>
                                            <th className="text-left py-4 px-6 text-xs font-medium text-zinc-500 uppercase tracking-wider">{t('common.status')}</th>
                                            <th className="text-left py-4 px-6 text-xs font-medium text-zinc-500 uppercase tracking-wider">{t('devices.lastActive')}</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-white/5">
                                        {recentUsers.length === 0 ? (
                                            <tr>
                                                <td colSpan={6} className="py-8 text-center text-zinc-400">
                                                    {t('admin.dashboard.noRecentUsers')}
                                                </td>
                                            </tr>
                                        ) : (
                                            recentUsers.slice(0, 10).map((user) => (
                                                <tr
                                                    key={user.id}
                                                    onClick={() => handleUserClick(user)}
                                                    className="hover:bg-white/[0.03] transition-colors cursor-pointer"
                                                >
                                                    <td className="py-4 px-6">
                                                        <div className="flex items-center gap-3">
                                                            {user.avatar ? (
                                                                <img
                                                                    src={user.avatar}
                                                                    alt={user.name}
                                                                    className="w-9 h-9 rounded-full object-cover"
                                                                />
                                                            ) : (
                                                                <div className="w-9 h-9 rounded-full bg-gradient-to-br from-amber-500 to-amber-600 flex items-center justify-center text-sm font-bold text-zinc-900">
                                                                    {user.name.split(' ').map(n => n[0]).join('')}
                                                                </div>
                                                            )}
                                                            <div>
                                                                <p className="text-sm font-medium text-zinc-200">{user.name}</p>
                                                                <p className="text-xs text-zinc-500">{user.email}</p>
                                                            </div>
                                                        </div>
                                                    </td>
                                                    <td className="py-4 px-6">
                                                        <span className="text-sm text-zinc-300">{user.company}</span>
                                                    </td>
                                                    <td className="py-4 px-6">
                                                        <span className="inline-flex px-2.5 py-0.5 rounded-full text-xs font-medium bg-white/10 text-zinc-300 border border-white/5">
                                                            {user.role}
                                                        </span>
                                                    </td>
                                                    <td className="py-4 px-6">
                                                        <span className="text-sm text-zinc-300 font-medium">{user.workCount}</span>
                                                    </td>
                                                    <td className="py-4 px-6">
                                                        <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium ${
                                                            user.status === 'active'
                                                                ? 'bg-emerald-500/10 text-emerald-400'
                                                                : 'bg-zinc-500/20 text-zinc-400'
                                                        }`}>
                                                            <span className={`w-1.5 h-1.5 rounded-full ${
                                                                user.status === 'active' ? 'bg-emerald-400' : 'bg-zinc-500'
                                                            }`} />
                                                            {user.status === 'active' ? t('common.active') : t('common.inactive')}
                                                        </span>
                                                    </td>
                                                    <td className="py-4 px-6">
                                                        <span className="text-sm text-zinc-400">
                                                            {(user.lastActive ? formatDistanceToNow(new Date(user.lastActive), { addSuffix: true }) : t('admin.dashboard.never'))}
                                                        </span>
                                                    </td>
                                                </tr>
                                            ))
                                        )}
                                    </tbody>
                                </table>
                            </div>
                        </CardContent>
                    </Card>
                </motion.div>

                {/* ==========================================
                    AI USAGE SECTION
                ========================================== */}
                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.5 }}
                >
                    <Card className="bg-white/5 backdrop-blur-md border border-white/10 rounded-xl overflow-hidden">
                        <CardHeader className="p-6 border-b border-white/10">
                            <div className="flex items-center justify-between">
                                <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 rounded-lg bg-amber-500/10 flex items-center justify-center">
                                        <Activity className="w-5 h-5 text-amber-500" />
                                    </div>
                                    <div>
                                        <h3 className="text-lg font-semibold text-zinc-100">{t('admin.dashboard.aiUsage')}</h3>
                                        <p className="text-sm text-zinc-400">{t('admin.dashboard.aiUsageDesc', { period: selectedPeriod })}</p>
                                    </div>
                                </div>
                                {aiUsage?.totals && (
                                    <div className="hidden md:flex items-center gap-5 text-right">
                                        <div>
                                            <p className="text-[10px] uppercase tracking-wider text-zinc-500">{t('admin.dashboard.calls')}</p>
                                            <p className="text-lg font-semibold text-zinc-100">{aiUsage.totals.calls.toLocaleString()}</p>
                                        </div>
                                        <div>
                                            <p className="text-[10px] uppercase tracking-wider text-zinc-500">{t('admin.dashboard.tokens')}</p>
                                            <p className="text-lg font-semibold text-zinc-100">{aiUsage.totals.tokens.toLocaleString()}</p>
                                        </div>
                                        <div>
                                            <p className="text-[10px] uppercase tracking-wider text-zinc-500">{t('admin.dashboard.cost')}</p>
                                            <p className="text-lg font-semibold text-amber-300">${(aiUsage.totals.cost ?? 0).toFixed(2)}</p>
                                        </div>
                                        <div>
                                            <p className="text-[10px] uppercase tracking-wider text-zinc-500">{t('common.success')}</p>
                                            <p className="text-lg font-semibold text-emerald-300">{(aiUsage.totals.successRate ?? 0).toFixed(1)}%</p>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </CardHeader>
                        <CardContent className="p-6">
                            {isAiLoading ? (
                                <ChartSkeleton height={260} />
                            ) : !aiUsage || (aiUsage.totals?.calls ?? 0) === 0 ? (
                                <EmptyState message={t('admin.dashboard.noAiUsage')} />
                            ) : (
                                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                                    {/* Daily token trend */}
                                    <div className="lg:col-span-2 h-[260px]">
                                        <p className="text-xs uppercase tracking-wider text-zinc-500 mb-2">{t('admin.dashboard.dailyTokenUsage')}</p>
                                        <ResponsiveContainer width="100%" height="100%">
                                            <ComposedChart data={aiUsage.dailyTrend || []} margin={{ top: 10, right: 10, bottom: 0, left: 0 }}>
                                                <defs>
                                                    <linearGradient id="aiTokensGradient" x1="0" y1="0" x2="0" y2="1">
                                                        <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.4} />
                                                        <stop offset="95%" stopColor="#f59e0b" stopOpacity={0} />
                                                    </linearGradient>
                                                </defs>
                                                <CartesianGrid strokeDasharray="3 3" stroke="#27272a" vertical={false} />
                                                <XAxis dataKey="date" stroke="#52525b" fontSize={11} tickLine={false} axisLine={false} tickFormatter={(d) => d?.slice(5)} />
                                                <YAxis stroke="#52525b" fontSize={11} tickLine={false} axisLine={false} />
                                                <Tooltip contentStyle={{ backgroundColor: '#0f1117', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '8px', color: '#fafafa' }} />
                                                <Area type="monotone" dataKey="tokens" stroke="#f59e0b" strokeWidth={2} fill="url(#aiTokensGradient)" />
                                            </ComposedChart>
                                        </ResponsiveContainer>
                                    </div>

                                    {/* By chatbot list */}
                                    <div>
                                        <p className="text-xs uppercase tracking-wider text-zinc-500 mb-2">{t('admin.dashboard.byChatbot')}</p>
                                        <div className="space-y-2.5">
                                            {(aiUsage.byChatbot || []).slice(0, 5).map((c: any) => {
                                                const max = Math.max(...(aiUsage.byChatbot || []).map((x: any) => x.calls || 0), 1);
                                                const pct = ((c.calls || 0) / max) * 100;
                                                return (
                                                    <div key={c.chatbot}>
                                                        <div className="flex items-center justify-between text-xs mb-1">
                                                            <span className="text-zinc-300 font-medium uppercase">{c.chatbot}</span>
                                                            <span className="text-zinc-500">{t('admin.dashboard.callsCount', { count: c.calls })} · ${(c.costUsd || 0).toFixed(3)}</span>
                                                        </div>
                                                        <div className="h-1.5 rounded-full bg-white/5 overflow-hidden">
                                                            <div className="h-full bg-amber-500/60 rounded-full" style={{ width: `${pct}%` }} />
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                            {(aiUsage.byChatbot || []).length === 0 && (
                                                <p className="text-xs text-zinc-500">{t('common.noData2')}</p>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            )}

                            {/* By model — table */}
                            {aiUsage?.byModel && aiUsage.byModel.length > 0 && (
                                <div className="mt-6 pt-6 border-t border-white/10">
                                    <p className="text-xs uppercase tracking-wider text-zinc-500 mb-3">{t('admin.dashboard.usageByModel')}</p>
                                    <table className="w-full">
                                        <thead>
                                            <tr className="text-left text-[10px] uppercase tracking-wider text-zinc-500">
                                                <th className="pb-2 font-medium">{t('admin.dashboard.modelTable.model')}</th>
                                                <th className="pb-2 font-medium">{t('admin.dashboard.modelTable.provider')}</th>
                                                <th className="pb-2 font-medium text-right">{t('admin.dashboard.calls')}</th>
                                                <th className="pb-2 font-medium text-right">{t('admin.dashboard.tokens')}</th>
                                                <th className="pb-2 font-medium text-right">{t('admin.dashboard.cost')}</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {aiUsage.byModel.slice(0, 6).map((m: any) => (
                                                <tr key={`${m.provider}-${m.model}`} className="border-t border-white/5">
                                                    <td className="py-2 text-sm text-zinc-200 font-mono">{m.model}</td>
                                                    <td className="py-2 text-xs text-zinc-400">{m.provider}</td>
                                                    <td className="py-2 text-sm text-zinc-300 text-right font-medium">{m.calls}</td>
                                                    <td className="py-2 text-sm text-zinc-300 text-right font-mono">{m.totalTokens.toLocaleString()}</td>
                                                    <td className="py-2 text-sm text-amber-300 text-right font-mono">${(m.costUsd || 0).toFixed(4)}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </CardContent>
                    </Card>
                </motion.div>

                {/* ==========================================
                    SYSTEM HEALTH SECTION
                ========================================== */}
                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.55 }}
                >
                    <Card className="bg-white/5 backdrop-blur-md border border-white/10 rounded-xl overflow-hidden">
                        <CardHeader className="p-6 border-b border-white/10">
                            <div className="flex items-center justify-between">
                                <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 rounded-lg bg-emerald-500/10 flex items-center justify-center">
                                        <Shield className="w-5 h-5 text-emerald-400" />
                                    </div>
                                    <div>
                                        <h3 className="text-lg font-semibold text-zinc-100">{t('admin.dashboard.systemHealth')}</h3>
                                        <p className="text-sm text-zinc-400">{t('admin.dashboard.systemHealthDesc')}</p>
                                    </div>
                                </div>
                                {systemHealth?.status && (
                                    <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium border ${
                                        systemHealth.status === 'healthy' ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' :
                                        systemHealth.status === 'degraded' ? 'bg-amber-500/15 text-amber-300 border-amber-500/30' :
                                        'bg-rose-500/15 text-rose-300 border-rose-500/30'
                                    }`}>
                                        <span className={`w-1.5 h-1.5 rounded-full ${
                                            systemHealth.status === 'healthy' ? 'bg-emerald-400' :
                                            systemHealth.status === 'degraded' ? 'bg-amber-400' : 'bg-rose-400'
                                        }`} />
                                        {systemHealth.status === 'healthy' ? t('admin.dashboard.health.healthy') : systemHealth.status === 'degraded' ? t('admin.dashboard.health.degraded') : t('admin.dashboard.health.unhealthy')}
                                    </span>
                                )}
                            </div>
                        </CardHeader>
                        <CardContent className="p-6">
                            {isHealthLoading ? (
                                <ChartSkeleton height={200} />
                            ) : !systemHealth ? (
                                <EmptyState message={t('admin.dashboard.noSystemHealth')} />
                            ) : (
                                <>
                                    <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                                        <div className="rounded-lg bg-white/5 border border-white/10 p-4">
                                            <p className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1">{t('admin.dashboard.health.dbLatency')}</p>
                                            <p className="text-2xl font-semibold text-zinc-100 font-mono">{systemHealth.checks?.database?.latencyMs ?? 0}<span className="text-sm text-zinc-500 font-sans"> ms</span></p>
                                            <p className="text-[10px] text-zinc-500 mt-1">{systemHealth.checks?.database?.status === 'ok' ? t('admin.dashboard.health.normal') : t('admin.dashboard.health.slow')}</p>
                                        </div>
                                        <div className="rounded-lg bg-white/5 border border-white/10 p-4">
                                            <p className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1">{t('admin.dashboard.health.uptime')}</p>
                                            <p className="text-2xl font-semibold text-zinc-100 font-mono">{Math.floor((systemHealth.checks?.process?.uptimeSec ?? 0) / 3600)}<span className="text-sm text-zinc-500 font-sans"> {t('admin.dashboard.health.hoursShort')}</span></p>
                                            <p className="text-[10px] text-zinc-500 mt-1">{Math.floor(((systemHealth.checks?.process?.uptimeSec ?? 0) % 3600) / 60)} {t('admin.dashboard.health.minutesShort')}</p>
                                        </div>
                                        <div className="rounded-lg bg-white/5 border border-white/10 p-4">
                                            <p className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1">{t('admin.dashboard.health.memory')}</p>
                                            <p className="text-2xl font-semibold text-zinc-100 font-mono">{systemHealth.checks?.process?.memoryUsedMb ?? 0}<span className="text-sm text-zinc-500 font-sans"> MB</span></p>
                                            <p className="text-[10px] text-zinc-500 mt-1">heap {systemHealth.checks?.process?.memoryHeapMb ?? 0} MB</p>
                                        </div>
                                        <div className="rounded-lg bg-white/5 border border-white/10 p-4">
                                            <p className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1">{t('admin.dashboard.health.failedLogins')}</p>
                                            <p className={`text-2xl font-semibold font-mono ${
                                                (systemHealth.checks?.security?.failedLogins24h ?? 0) > 20 ? 'text-rose-300' :
                                                (systemHealth.checks?.security?.failedLogins24h ?? 0) > 5 ? 'text-amber-300' : 'text-zinc-100'
                                            }`}>{systemHealth.checks?.security?.failedLogins24h ?? 0}</p>
                                            <p className="text-[10px] text-zinc-500 mt-1">{t('admin.dashboard.health.accountsLocked', { count: systemHealth.checks?.security?.accountsLockedNow ?? 0 })}</p>
                                        </div>
                                    </div>

                                    {/* Row counts */}
                                    {systemHealth.rowCounts && (
                                        <div className="mt-5 pt-5 border-t border-white/10 grid grid-cols-2 md:grid-cols-5 gap-4">
                                            {[
                                                { label: t('admin.nav.tenants'), value: systemHealth.rowCounts.companies },
                                                { label: t('admin.dashboard.rowCounts.users'), value: systemHealth.rowCounts.users },
                                                { label: t('nav.workOrders'), value: systemHealth.rowCounts.workOrders },
                                                { label: t('admin.dashboard.rowCounts.embeddings'), value: systemHealth.rowCounts.embeddings },
                                                { label: t('admin.dashboard.rowCounts.aiLogs'), value: systemHealth.rowCounts.aiLogs24h },
                                            ].map((r) => (
                                                <div key={r.label}>
                                                    <p className="text-[10px] uppercase tracking-wider text-zinc-500 mb-0.5">{r.label}</p>
                                                    <p className="text-lg font-semibold text-zinc-100 font-mono">{(r.value ?? 0).toLocaleString()}</p>
                                                </div>
                                            ))}
                                        </div>
                                    )}

                                    <div className="mt-4 flex items-center justify-between text-[10px] text-zinc-500">
                                        <span>{t('admin.dashboard.lastUpdatedAt', { time: systemHealth.generatedAt ? new Date(systemHealth.generatedAt).toLocaleTimeString('tr-TR') : '-' })}</span>
                                        <button
                                            onClick={() => refetchHealth()}
                                            className="text-zinc-400 hover:text-zinc-100 underline-offset-2 hover:underline"
                                        >{t('common.refresh')}</button>
                                    </div>
                                </>
                            )}
                        </CardContent>
                    </Card>
                </motion.div>

                                {/* ==========================================
                    USER DETAIL MODAL
                ========================================== */}
                <UserDetailModal
                    user={selectedUser}
                    isOpen={isUserModalOpen}
                    onClose={() => setIsUserModalOpen(false)}
                />
            </div>
        </div>
    );
}
