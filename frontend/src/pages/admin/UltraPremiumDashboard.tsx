import { useState, useMemo } from 'react';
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
import { analyticsAPI, aiUsageAPI } from '../../services/adminApi';
import type { AiUsageSummary, AiUsageTenantRow, AiUsageTrendPoint, AiUsageModelRow } from '../../services/adminApi';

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
    if (!user) return null;

    return (
        <Dialog open={isOpen} onOpenChange={onClose}>
            <DialogContent className="max-w-lg bg-[#0f1117] border-white/10 text-zinc-50">
                <DialogHeader>
                    <DialogTitle className="text-xl font-bold text-zinc-50">User Details</DialogTitle>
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
                            <p className="text-sm text-zinc-400">{user.role} at {user.company}</p>
                            <div className="flex items-center gap-2 mt-1">
                                <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium ${
                                    user.status === 'active' ? 'bg-emerald-500/20 text-emerald-400' : 'bg-zinc-500/20 text-zinc-400'
                                }`}>
                                    <ActivityPulse active={user.status === 'active'} size="sm" />
                                    {user.status === 'active' ? 'Active' : 'Inactive'}
                                </span>
                            </div>
                        </div>
                    </div>

                    {/* Stats Grid */}
                    <div className="grid grid-cols-2 gap-4">
                        <div className="bg-white/5 rounded-lg p-4 border border-white/10">
                            <div className="flex items-center gap-2 text-zinc-400 mb-1">
                                <ClipboardList className="w-4 h-4" />
                                <span className="text-xs">Total Works</span>
                            </div>
                            <p className="text-2xl font-bold text-zinc-50">{user.workCount}</p>
                        </div>
                        <div className="bg-white/5 rounded-lg p-4 border border-white/10">
                            <div className="flex items-center gap-2 text-zinc-400 mb-1">
                                <Clock className="w-4 h-4" />
                                <span className="text-xs">Last Active</span>
                            </div>
                            <p className="text-sm font-medium text-zinc-50">
                                {formatDistanceToNow(new Date(user.lastActive), { addSuffix: true })}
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
                            <span className="text-zinc-300">Joined {format(new Date(user.joinDate), 'MMM dd, yyyy')}</span>
                        </div>
                    </div>

                    {/* Actions */}
                    <div className="flex gap-3 pt-4 border-t border-white/10">
                        <Button variant="outline" className="flex-1 border-white/20 hover:bg-white/5 text-zinc-300">
                            <Mail className="w-4 h-4 mr-2" />
                            Contact
                        </Button>
                        <Button className="flex-1 bg-amber-500 hover:bg-amber-600 text-zinc-900 font-medium">
                            <Shield className="w-4 h-4 mr-2" />
                            Manage Access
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
    return (
        <div className="flex flex-col items-center justify-center p-8 bg-white/5 rounded-xl border border-white/10">
            <AlertCircle className="w-12 h-12 text-rose-400 mb-4" />
            <p className="text-zinc-300 mb-4">{message}</p>
            <Button onClick={onRetry} variant="outline" className="border-white/20 hover:bg-white/5">
                <RefreshCw className="w-4 h-4 mr-2" />
                Retry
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

    // ──────────────────────────────────────────
    // AI USAGE QUERIES (god dashboard endpoints)
    // ──────────────────────────────────────────
    const { data: aiSummaryRes, refetch: refetchAiSummary } = useQuery({
        queryKey: ['admin', 'ai-usage', 'summary', selectedPeriod],
        queryFn: () => aiUsageAPI.summary(selectedPeriod),
        refetchInterval: 60_000,
    });
    const aiSummary: AiUsageSummary | undefined = aiSummaryRes?.data;

    const { data: aiTenantsRes, refetch: refetchAiTenants } = useQuery({
        queryKey: ['admin', 'ai-usage', 'tenants', selectedPeriod],
        queryFn: () => aiUsageAPI.byTenant(selectedPeriod, 10),
    });
    const aiTopTenants: AiUsageTenantRow[] = aiTenantsRes?.data || [];

    const { data: aiTrendRes, refetch: refetchAiTrend } = useQuery({
        queryKey: ['admin', 'ai-usage', 'trend', selectedPeriod],
        queryFn: () => aiUsageAPI.trend(selectedPeriod),
    });
    const aiTrend: AiUsageTrendPoint[] = useMemo(() => aiTrendRes?.data || [], [aiTrendRes]);

    const { data: aiModelsRes, refetch: refetchAiModels } = useQuery({
        queryKey: ['admin', 'ai-usage', 'models', selectedPeriod],
        queryFn: () => aiUsageAPI.byModel(selectedPeriod),
    });
    const aiModels: AiUsageModelRow[] = aiModelsRes?.data || [];

    // ==========================================
    // DERIVED DATA
    // ==========================================

    // Transform users analytics for area chart (DAU + MAU)
    const activityChartData = useMemo(() => {
        if (!usersAnalytics?.dailyActive) return [];

        return usersAnalytics.dailyActive.map((day: { date: string; count: number }, index: number) => ({
            date: format(new Date(day.date), 'MMM dd'),
            dau: day.count,
            mau: usersAnalytics.monthlyActive?.[index]?.count || day.count * 3,
        }));
    }, [usersAnalytics]);

    // Transform works analytics for combo chart
    const workTrendData = useMemo(() => {
        if (!worksAnalytics?.creationTrend) return [];

        return worksAnalytics.creationTrend.map((day: { date: string; count: number }, index: number) => ({
            date: format(new Date(day.date), 'MMM dd'),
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

    // Recent users — derived from activity logs (last unique users with activity)
    const recentUsers: User[] = useMemo(() => {
        if (!activityLogs.length) return [];
        const seen = new Set<string>();
        const out: User[] = [];
        for (const log of activityLogs) {
            const u = log.user;
            if (!u || seen.has(u.id)) continue;
            seen.add(u.id);
            out.push({
                id: u.id,
                name: u.name,
                email: u.email,
                avatar: u.avatar,
                company: log.tenant?.name || '—',
                companyId: log.tenant?.id || '',
                role: 'USER',
                workCount: 0,
                status: 'active',
                lastActive: log.timestamp,
                joinDate: log.timestamp,
            });
            if (out.length >= 10) break;
        }
        return out;
    }, [activityLogs]);

    // Top companies — derived from AI tenant rows (already ordered by spend).
    // If no AI activity yet, list stays empty until real tenants generate traffic.
    const topCompanies: TopCompany[] = useMemo(() => {
        return aiTopTenants.slice(0, 5).map((t) => ({
            id: t.companyId,
            name: t.companyName,
            userCount: 0, // populate later via separate endpoint
            workCount: t.requestCount,
            trend: 0,
        }));
    }, [aiTopTenants]);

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
        refetchAiSummary();
        refetchAiTenants();
        refetchAiTrend();
        refetchAiModels();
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
                    initial={{ opacity: 0, y: -20 }}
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
                                    Platform Analytics
                                </h1>
                                <p className="text-sm text-zinc-400">Real-time insights and performance metrics</p>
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
                                    Export
                                    <ChevronDown className={`w-4 h-4 ml-2 transition-transform ${isPeriodDropdownOpen ? 'rotate-180' : ''}`} />
                                </Button>

                                <AnimatePresence>
                                    {isPeriodDropdownOpen && (
                                        <motion.div
                                            initial={{ opacity: 0, y: -10 }}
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
                                                Export as JSON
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
                        message="Failed to load some dashboard data. Please try again."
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
                                    title="Total Users"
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
                                                <span className="text-sm font-medium text-zinc-400">Active Now</span>
                                            </div>
                                            <ActivityPulse active={true} size="md" />
                                        </div>
                                        <div className="flex items-baseline gap-2">
                                            <NumberTicker
                                                value={overview?.activeUsers24h || overview?.activeNow || 0}
                                                className="text-3xl font-bold text-zinc-50"
                                            />
                                            <span className="text-xs text-emerald-400 font-medium">live</span>
                                        </div>
                                        <p className="text-xs text-zinc-500 mt-2">Users active in last 24h</p>
                                    </div>
                                </Card>
                            </motion.div>

                            {/* Total Works */}
                            <motion.div variants={itemVariants}>
                                <MetricCard
                                    title="Total Works"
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
                                                <span className="text-sm font-medium text-zinc-400">Works This Month</span>
                                            </div>
                                        </div>
                                        <div className="flex items-baseline gap-1">
                                            <NumberTicker
                                                value={overview?.worksThisMonth || 0}
                                                className="text-3xl font-bold text-zinc-50"
                                            />
                                        </div>
                                        <p className="text-xs text-zinc-500 mt-2">New work orders this month</p>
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
                        initial={{ opacity: 0, y: 20 }}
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
                                            <h3 className="text-lg font-semibold text-zinc-100">User Activity</h3>
                                            <p className="text-sm text-zinc-400">Daily active users and monthly active users</p>
                                        </div>
                                    </div>
                                </div>
                            </CardHeader>
                            <CardContent className="p-6">
                                {isUsersLoading ? (
                                    <ChartSkeleton height={300} />
                                ) : activityChartData.length === 0 ? (
                                    <EmptyState message="No user activity data available" />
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
                                                    name="Daily Active Users"
                                                    stroke="#f59e0b"
                                                    strokeWidth={2}
                                                    fill="url(#dauGradient)"
                                                    animationDuration={1500}
                                                />
                                                <Area
                                                    type="monotone"
                                                    dataKey="mau"
                                                    name="Monthly Active Users"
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
                        initial={{ opacity: 0, y: 20 }}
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
                                        <h3 className="text-lg font-semibold text-zinc-100">Work Orders by Status</h3>
                                        <p className="text-sm text-zinc-400">Distribution by current status</p>
                                    </div>
                                </div>
                            </CardHeader>
                            <CardContent className="p-6">
                                {isWorksLoading ? (
                                    <ChartSkeleton height={300} />
                                ) : workDistributionData.length === 0 ? (
                                    <EmptyState message="No work status data available" />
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
                                                    formatter={(value) => [typeof value === 'number' ? value.toLocaleString() : value, 'Count']}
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
                    initial={{ opacity: 0, y: 20 }}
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
                                    <h3 className="text-lg font-semibold text-zinc-100">Work Trends Over Time</h3>
                                    <p className="text-sm text-zinc-400">Works created vs completed daily</p>
                                </div>
                            </div>
                        </CardHeader>
                        <CardContent className="p-6">
                            {isWorksLoading ? (
                                <ChartSkeleton height={300} />
                            ) : workTrendData.length === 0 ? (
                                <EmptyState message="No work trend data available" />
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
                                                name="Created"
                                                fill="#f59e0b"
                                                radius={[4, 4, 0, 0]}
                                                animationDuration={1500}
                                            />
                                            <Line
                                                type="monotone"
                                                dataKey="completed"
                                                name="Completed"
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
                        initial={{ opacity: 0, y: 20 }}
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
                                            <h3 className="text-lg font-semibold text-zinc-100">Live Activity</h3>
                                            <p className="text-sm text-zinc-400">Real-time system events</p>
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <ActivityPulse active={true} size="sm" />
                                        <span className="text-xs text-emerald-400">Live</span>
                                    </div>
                                </div>
                            </CardHeader>
                            <CardContent className="p-0">
                                <div className="max-h-96 overflow-y-auto p-6 space-y-3">
                                    {isLogsLoading ? (
                                        <TableSkeleton rows={6} />
                                    ) : activityLogs.length === 0 ? (
                                        <EmptyState message="No activity logs available" />
                                    ) : (
                                        activityLogs.slice(0, 20).map((log, index) => (
                                            <motion.div
                                                key={log.id}
                                                initial={{ opacity: 0, x: -20 }}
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
                                                            {formatDistanceToNow(new Date(log.timestamp), { addSuffix: true })}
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
                        initial={{ opacity: 0, y: 20 }}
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
                                        <h3 className="text-lg font-semibold text-zinc-100">Top Companies by Activity</h3>
                                        <p className="text-sm text-zinc-400">Most active tenants on the platform</p>
                                    </div>
                                </div>
                            </CardHeader>
                            <CardContent className="p-6">
                                {topCompanies.length === 0 ? (
                                    <EmptyState message="No company data available" />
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
                                                        <span>{company.userCount} users</span>
                                                        <span>•</span>
                                                        <span>{company.workCount} works</span>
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
                    initial={{ opacity: 0, y: 20 }}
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
                                        <h3 className="text-lg font-semibold text-zinc-100">Recent Users</h3>
                                        <p className="text-sm text-zinc-400">Latest user activity across platform</p>
                                    </div>
                                </div>
                                <Button variant="ghost" size="sm" className="text-amber-500 hover:text-amber-400 hover:bg-amber-500/10">
                                    View All
                                    <ArrowUpRight className="w-4 h-4 ml-1" />
                                </Button>
                            </div>
                        </CardHeader>
                        <CardContent className="p-0">
                            <div className="overflow-x-auto">
                                <table className="w-full">
                                    <thead>
                                        <tr className="border-b border-white/10">
                                            <th className="text-left py-4 px-6 text-xs font-medium text-zinc-500 uppercase tracking-wider">User</th>
                                            <th className="text-left py-4 px-6 text-xs font-medium text-zinc-500 uppercase tracking-wider">Company</th>
                                            <th className="text-left py-4 px-6 text-xs font-medium text-zinc-500 uppercase tracking-wider">Role</th>
                                            <th className="text-left py-4 px-6 text-xs font-medium text-zinc-500 uppercase tracking-wider">Works</th>
                                            <th className="text-left py-4 px-6 text-xs font-medium text-zinc-500 uppercase tracking-wider">Status</th>
                                            <th className="text-left py-4 px-6 text-xs font-medium text-zinc-500 uppercase tracking-wider">Last Active</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-white/5">
                                        {recentUsers.length === 0 ? (
                                            <tr>
                                                <td colSpan={6} className="py-8 text-center text-zinc-400">
                                                    No recent users data available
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
                                                            {user.status === 'active' ? 'Active' : 'Inactive'}
                                                        </span>
                                                    </td>
                                                    <td className="py-4 px-6">
                                                        <span className="text-sm text-zinc-400">
                                                            {formatDistanceToNow(new Date(user.lastActive), { addSuffix: true })}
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
                    AI USAGE SECTION — Platform-wide LLM observability
                ========================================== */}
                <motion.div variants={itemVariants} className="space-y-6">
                    <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-lg bg-fuchsia-500/10 flex items-center justify-center">
                            <Activity className="w-5 h-5 text-fuchsia-400" weight="fill" />
                        </div>
                        <div>
                            <h2 className="text-xl font-bold text-zinc-100">AI Usage</h2>
                            <p className="text-sm text-zinc-400">LLM cost, tokens & model breakdown across all tenants</p>
                        </div>
                    </div>

                    {/* AI Summary KPIs */}
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                        <Card className="bg-white/[0.02] border-white/10 backdrop-blur-xl hover:border-fuchsia-500/30 transition-colors">
                            <CardContent className="p-5">
                                <div className="flex items-center justify-between mb-2">
                                    <p className="text-xs uppercase tracking-wider text-zinc-500">Total Cost</p>
                                    {aiSummary?.costDeltaPct != null && (
                                        <span className={`text-xs font-medium px-1.5 py-0.5 rounded ${
                                            aiSummary.costDeltaPct >= 0 ? 'text-amber-400 bg-amber-500/10' : 'text-emerald-400 bg-emerald-500/10'
                                        }`}>
                                            {aiSummary.costDeltaPct >= 0 ? '+' : ''}{aiSummary.costDeltaPct.toFixed(1)}%
                                        </span>
                                    )}
                                </div>
                                <p className="text-3xl font-bold text-zinc-100 mb-1">
                                    ${(aiSummary?.totalCostUsd ?? 0).toFixed(2)}
                                </p>
                                <p className="text-xs text-zinc-500">
                                    {aiSummary?.requestCount ?? 0} requests · {(aiSummary?.totalTokens ?? 0).toLocaleString()} tokens
                                </p>
                            </CardContent>
                        </Card>

                        <Card className="bg-white/[0.02] border-white/10 backdrop-blur-xl hover:border-fuchsia-500/30 transition-colors">
                            <CardContent className="p-5">
                                <p className="text-xs uppercase tracking-wider text-zinc-500 mb-2">Success Rate</p>
                                <p className="text-3xl font-bold text-zinc-100 mb-1">
                                    {((aiSummary?.successRate ?? 1) * 100).toFixed(1)}%
                                </p>
                                <p className="text-xs text-zinc-500">
                                    Avg latency {aiSummary?.avgLatencyMs ?? 0} ms
                                </p>
                            </CardContent>
                        </Card>

                        <Card className="bg-white/[0.02] border-white/10 backdrop-blur-xl hover:border-fuchsia-500/30 transition-colors">
                            <CardContent className="p-5">
                                <p className="text-xs uppercase tracking-wider text-zinc-500 mb-2">Chat / Embedding</p>
                                <div className="space-y-1">
                                    <div className="flex justify-between text-sm">
                                        <span className="text-zinc-400">Chat</span>
                                        <span className="text-zinc-200 font-medium">
                                            ${(aiSummary?.operations?.chat?.cost ?? 0).toFixed(2)}
                                        </span>
                                    </div>
                                    <div className="flex justify-between text-sm">
                                        <span className="text-zinc-400">Embedding</span>
                                        <span className="text-zinc-200 font-medium">
                                            ${(aiSummary?.operations?.embedding?.cost ?? 0).toFixed(2)}
                                        </span>
                                    </div>
                                </div>
                            </CardContent>
                        </Card>

                        <Card className="bg-white/[0.02] border-white/10 backdrop-blur-xl hover:border-fuchsia-500/30 transition-colors">
                            <CardContent className="p-5">
                                <p className="text-xs uppercase tracking-wider text-zinc-500 mb-2">Token Mix</p>
                                <div className="space-y-1">
                                    <div className="flex justify-between text-sm">
                                        <span className="text-zinc-400">Input</span>
                                        <span className="text-zinc-200 font-medium">
                                            {(aiSummary?.inputTokens ?? 0).toLocaleString()}
                                        </span>
                                    </div>
                                    <div className="flex justify-between text-sm">
                                        <span className="text-zinc-400">Output</span>
                                        <span className="text-zinc-200 font-medium">
                                            {(aiSummary?.outputTokens ?? 0).toLocaleString()}
                                        </span>
                                    </div>
                                </div>
                            </CardContent>
                        </Card>
                    </div>

                    {/* Trend Chart + Top Tenants */}
                    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                        <Card className="lg:col-span-2 bg-white/[0.02] border-white/10 backdrop-blur-xl">
                            <CardHeader className="border-b border-white/5 pb-4">
                                <h3 className="text-lg font-semibold text-zinc-100">Daily Cost Trend</h3>
                                <p className="text-sm text-zinc-400">USD spend per day · last {selectedPeriod}</p>
                            </CardHeader>
                            <CardContent className="p-6">
                                {aiTrend.length === 0 ? (
                                    <EmptyState message="No AI activity in this period yet." />
                                ) : (
                                    <ResponsiveContainer width="100%" height={260}>
                                        <AreaChart data={aiTrend}>
                                            <defs>
                                                <linearGradient id="aiCostGrad" x1="0" y1="0" x2="0" y2="1">
                                                    <stop offset="0%" stopColor="#d946ef" stopOpacity={0.5} />
                                                    <stop offset="100%" stopColor="#d946ef" stopOpacity={0} />
                                                </linearGradient>
                                            </defs>
                                            <CartesianGrid strokeDasharray="3 3" stroke="#ffffff10" />
                                            <XAxis dataKey="date" stroke="#71717a" fontSize={11}
                                                tickFormatter={(d) => format(new Date(d), 'MMM dd')} />
                                            <YAxis stroke="#71717a" fontSize={11}
                                                tickFormatter={(v) => `$${v}`} />
                                            <Tooltip
                                                contentStyle={{ background: '#18181b', border: '1px solid #ffffff20', borderRadius: '8px' }}
                                                formatter={(v, name) => name === 'costUsd' ? [`$${Number(v).toFixed(4)}`, 'Cost'] : [v as any, name]} />
                                            <Area type="monotone" dataKey="costUsd" stroke="#d946ef" strokeWidth={2}
                                                fill="url(#aiCostGrad)" />
                                        </AreaChart>
                                    </ResponsiveContainer>
                                )}
                            </CardContent>
                        </Card>

                        <Card className="bg-white/[0.02] border-white/10 backdrop-blur-xl">
                            <CardHeader className="border-b border-white/5 pb-4">
                                <h3 className="text-lg font-semibold text-zinc-100">Top Spending Tenants</h3>
                                <p className="text-sm text-zinc-400">By total cost</p>
                            </CardHeader>
                            <CardContent className="p-0">
                                {aiTopTenants.length === 0 ? (
                                    <div className="p-6"><EmptyState message="No tenant AI usage yet." /></div>
                                ) : (
                                    <div className="divide-y divide-white/5">
                                        {aiTopTenants.map((t) => (
                                            <div key={t.companyId} className="px-5 py-3 hover:bg-white/[0.03] transition-colors">
                                                <div className="flex items-start justify-between gap-2 mb-1">
                                                    <div className="min-w-0">
                                                        <p className="text-sm font-medium text-zinc-200 truncate">{t.companyName}</p>
                                                        <p className="text-xs text-zinc-500">{t.subdomain} · {t.plan}</p>
                                                    </div>
                                                    <p className="text-sm font-semibold text-fuchsia-400 whitespace-nowrap">
                                                        ${t.costUsd.toFixed(2)}
                                                    </p>
                                                </div>
                                                <p className="text-xs text-zinc-500">
                                                    {t.totalTokens.toLocaleString()} tokens · {t.requestCount} req
                                                </p>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </CardContent>
                        </Card>
                    </div>

                    {/* By Model Table */}
                    <Card className="bg-white/[0.02] border-white/10 backdrop-blur-xl">
                        <CardHeader className="border-b border-white/5 pb-4">
                            <h3 className="text-lg font-semibold text-zinc-100">Models in Use</h3>
                            <p className="text-sm text-zinc-400">Cost & token breakdown per provider/model</p>
                        </CardHeader>
                        <CardContent className="p-0">
                            {aiModels.length === 0 ? (
                                <div className="p-6"><EmptyState message="No model usage data yet." /></div>
                            ) : (
                                <div className="overflow-x-auto">
                                    <table className="w-full">
                                        <thead>
                                            <tr className="border-b border-white/10">
                                                <th className="text-left py-3 px-6 text-xs font-medium text-zinc-500 uppercase tracking-wider">Provider</th>
                                                <th className="text-left py-3 px-6 text-xs font-medium text-zinc-500 uppercase tracking-wider">Model</th>
                                                <th className="text-right py-3 px-6 text-xs font-medium text-zinc-500 uppercase tracking-wider">Cost</th>
                                                <th className="text-right py-3 px-6 text-xs font-medium text-zinc-500 uppercase tracking-wider">Tokens (in / out)</th>
                                                <th className="text-right py-3 px-6 text-xs font-medium text-zinc-500 uppercase tracking-wider">Requests</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-white/5">
                                            {aiModels.map((m) => (
                                                <tr key={`${m.provider}::${m.model}`} className="hover:bg-white/[0.03] transition-colors">
                                                    <td className="py-3 px-6 text-sm text-zinc-300">{m.provider}</td>
                                                    <td className="py-3 px-6 text-sm font-mono text-zinc-200">{m.model}</td>
                                                    <td className="py-3 px-6 text-sm text-right font-medium text-fuchsia-400">${m.costUsd.toFixed(4)}</td>
                                                    <td className="py-3 px-6 text-sm text-right text-zinc-300 tabular-nums">
                                                        {m.inputTokens.toLocaleString()} / {m.outputTokens.toLocaleString()}
                                                    </td>
                                                    <td className="py-3 px-6 text-sm text-right text-zinc-300 tabular-nums">{m.requestCount.toLocaleString()}</td>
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
