import { useState, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { motion, AnimatePresence } from 'framer-motion';
import { formatDistanceToNow, format } from 'date-fns';
import { tr } from 'date-fns/locale';
import {
    X, Buildings as Building2, Briefcase, Calendar,
    ClipboardText as ClipboardList, User, Clock, FileText,
    TrendUp as TrendingUp, Pulse as Activity, DownloadSimple as Download,
    CaretLeft as ChevronLeft, CaretRight as ChevronRight, MagnifyingGlass as Search, ArrowsDownUp as ArrowUpDown
} from '@phosphor-icons/react';
import type { WorkOrder } from '../../../../shared/types';
import toast from 'react-hot-toast';

import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogFooter,
} from '../ui/dialog';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../ui/tabs';
import NumberTicker from './premium/NumberTicker';
import ProgressRing from './premium/ProgressRing';
import SectionHeader from './premium/SectionHeader';
import GoldBadge from './premium/GoldBadge';
import UserAvatar from './premium/UserAvatar';
import { analyticsAPI } from '../../services/adminApi';

interface UserDetailModalProps {
    userId: string;
    isOpen: boolean;
    onClose: () => void;
}

interface CompanyInfo {
    id: string;
    name: string;
    userRole: string;
    enrolledAt: string;
}

interface UserStats {
    totalWorksCreated: number;
    totalWorksAssigned: number;
    completedWorks: number;
    completionRate: number;
    averageResponseTime: number;
    activityScore: number;
}

interface ActivityLog {
    id: string;
    action: string;
    description: string;
    createdAt: string;
    metadata?: Record<string, unknown>;
}

interface ActivityGraphPoint {
    date: string;
    count: number;
}

interface UserDetailsResponse {
    user: {
        id: string;
        name: string;
        email: string;
        role: 'SUPER_ADMIN' | 'ADMIN' | 'MANAGER' | 'TECHNICIAN' | 'VIEWER' | 'REQUESTER';
        status: 'PENDING' | 'APPROVED' | 'REJECTED';
        createdAt: string;
        lastLoginAt: string | null;
    };
    companies: CompanyInfo[];
    stats: UserStats;
    assignedWorks: WorkOrder[];
    createdWorks: WorkOrder[];
    completedWorks: WorkOrder[];
    activityLogs: ActivityLog[];
    activityGraph: ActivityGraphPoint[];
}

const workOrderStatusColors: Record<string, string> = {
    DRAFT: 'bg-zinc-500/20 text-zinc-400 border-zinc-500/30',
    OPEN: 'bg-blue-500/20 text-blue-400 border-blue-500/30',
    IN_PROGRESS: 'bg-amber-500/20 text-amber-400 border-amber-500/30',
    COMPLETED: 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30',
    CANCELLED: 'bg-red-500/20 text-red-400 border-red-500/30',
    OVERDUE: 'bg-rose-500/20 text-rose-400 border-rose-500/30',
};

const priorityColors: Record<string, string> = {
    HIGH: 'bg-red-500/20 text-red-400 border-red-500/30',
    CRITICAL: 'bg-red-600/20 text-red-500 border-red-600/30',
    MEDIUM: 'bg-yellow-500/20 text-yellow-400 border-yellow-500/30',
    LOW: 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30',
};

// Simple Works Table Component
interface WorksTableProps {
    works: WorkOrder[];
    searchQuery: string;
    onSearchChange: (query: string) => void;
}

function WorksTable({ works, searchQuery, onSearchChange }: WorksTableProps) {
    const { t } = useTranslation();
    const [sortField, setSortField] = useState<keyof WorkOrder>('createdAt');
    const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
    const [currentPage, setCurrentPage] = useState(0);
    const pageSize = 5;

    const handleSort = (field: keyof WorkOrder) => {
        if (sortField === field) {
            setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
        } else {
            setSortField(field);
            setSortDirection('asc');
        }
    };

    const filteredWorks = useMemo(() => {
        let filtered = works;
        if (searchQuery) {
            const query = searchQuery.toLowerCase();
            filtered = works.filter(w =>
                w.title.toLowerCase().includes(query) ||
                w.status.toLowerCase().includes(query)
            );
        }

        return [...filtered].sort((a, b) => {
            const aVal = a[sortField];
            const bVal = b[sortField];
            if (aVal === undefined || bVal === undefined) return 0;
            if (aVal < bVal) return sortDirection === 'asc' ? -1 : 1;
            if (aVal > bVal) return sortDirection === 'asc' ? 1 : -1;
            return 0;
        });
    }, [works, searchQuery, sortField, sortDirection]);

    const totalPages = Math.ceil(filteredWorks.length / pageSize);
    const paginatedWorks = filteredWorks.slice(currentPage * pageSize, (currentPage + 1) * pageSize);

    return (
        <div className="space-y-3">
            {/* Search */}
            <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500" />
                <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => {
                        onSearchChange(e.target.value);
                        setCurrentPage(0);
                    }}
                    placeholder={t('workOrders.searchPlaceholder')}
                    className="w-full max-w-sm pl-10 pr-4 py-2 bg-white/5 border border-white/10 rounded-lg text-sm text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500/50 focus:ring-1 focus:ring-amber-500/50 transition-all"
                />
            </div>

            {/* Table */}
            <div className="overflow-hidden rounded-xl border border-white/10 bg-white/5 backdrop-blur-sm">
                <table className="w-full">
                    <thead>
                        <tr className="border-b border-white/10">
                            <th scope="col"
                                className="px-4 py-3 text-left text-xs font-medium text-zinc-400 uppercase tracking-wider cursor-pointer hover:text-amber-400 transition-colors"
                                onClick={() => handleSort('title')}
                            >
                                <div className="flex items-center gap-1">
                                    {t('admin.userDetail.colWorkOrderTitle')}
                                    <ArrowUpDown className="w-3 h-3" />
                                </div>
                            </th>
                            <th scope="col"
                                className="px-4 py-3 text-left text-xs font-medium text-zinc-400 uppercase tracking-wider cursor-pointer hover:text-amber-400 transition-colors"
                                onClick={() => handleSort('status')}
                            >
                                <div className="flex items-center gap-1">
                                    {t('common.status')}
                                    <ArrowUpDown className="w-3 h-3" />
                                </div>
                            </th>
                            <th scope="col"
                                className="px-4 py-3 text-left text-xs font-medium text-zinc-400 uppercase tracking-wider cursor-pointer hover:text-amber-400 transition-colors"
                                onClick={() => handleSort('priority')}
                            >
                                <div className="flex items-center gap-1">
                                    {t('workOrders.priority')}
                                    <ArrowUpDown className="w-3 h-3" />
                                </div>
                            </th>
                            <th scope="col" className="px-4 py-3 text-left text-xs font-medium text-zinc-400 uppercase tracking-wider">{t('common.facility')}</th>
                            <th scope="col"
                                className="px-4 py-3 text-left text-xs font-medium text-zinc-400 uppercase tracking-wider cursor-pointer hover:text-amber-400 transition-colors"
                                onClick={() => handleSort('createdAt')}
                            >
                                <div className="flex items-center gap-1">
                                    {t('workOrders.createdAt')}
                                    <ArrowUpDown className="w-3 h-3" />
                                </div>
                            </th>
                            <th scope="col" className="px-4 py-3 text-left text-xs font-medium text-zinc-400 uppercase tracking-wider">{t('workOrders.dueDate')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {paginatedWorks.map((work, index) => {
                            const status = work.status;
                            const isOverdue = work.dueDate && new Date(work.dueDate) < new Date();
                            const displayStatus = isOverdue && status !== 'COMPLETED' ? 'OVERDUE' : status;

                            return (
                                <motion.tr
                                    key={work.id}
                                    className="border-b border-white/5 hover:bg-white/5 transition-colors"
                                    initial={{ opacity: 0, x: -10 }}
                                    animate={{ opacity: 1, x: 0 }}
                                    transition={{ delay: index * 0.05 }}
                                >
                                    <td className="px-4 py-3">
                                        <div className="font-medium text-zinc-200">{work.title}</div>
                                    </td>
                                    <td className="px-4 py-3">
                                        <span className={`inline-flex px-2 py-1 rounded-full text-xs font-medium border ${workOrderStatusColors[displayStatus] || workOrderStatusColors.DRAFT}`}>
                                            {t(`status.${displayStatus}`)}
                                        </span>
                                    </td>
                                    <td className="px-4 py-3">
                                        <span className={`inline-flex px-2 py-1 rounded-full text-xs font-medium border ${priorityColors[work.priority] || priorityColors.MEDIUM}`}>
                                            {t(`status.${work.priority}`)}
                                        </span>
                                    </td>
                                    <td className="px-4 py-3 text-sm text-zinc-400">
                                        {work.facilityId || '-'}
                                    </td>
                                    <td className="px-4 py-3 text-sm text-zinc-400">
                                        {format(new Date(work.createdAt), 'dd MMM yyyy', { locale: tr })}
                                    </td>
                                    <td className="px-4 py-3 text-sm text-zinc-400">
                                        {work.dueDate
                                            ? format(new Date(work.dueDate), 'dd MMM yyyy', { locale: tr })
                                            : '-'
                                        }
                                    </td>
                                </motion.tr>
                            );
                        })}
                    </tbody>
                </table>

                {/* Empty state */}
                {paginatedWorks.length === 0 && (
                    <div className="py-12 text-center text-zinc-500">
                        {searchQuery ? t('admin.userDetail.noWorksForSearch') : t('admin.userDetail.noWorks')}
                    </div>
                )}
            </div>

            {/* Pagination */}
            {totalPages > 1 && (
                <div className="flex items-center justify-between">
                    <div className="text-sm text-zinc-500">
                        {t('admin.userDetail.paginationShowing', {
                            from: currentPage * pageSize + 1,
                            to: Math.min((currentPage + 1) * pageSize, filteredWorks.length),
                            total: filteredWorks.length,
                        })}
                    </div>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => setCurrentPage(p => Math.max(0, p - 1))}
                            disabled={currentPage === 0}
                            aria-label={t('common.previous')}
                            className="p-3 rounded-lg bg-white/5 border border-white/10 text-zinc-400 hover:bg-white/10 hover:text-zinc-200 disabled:opacity-30 disabled:cursor-not-allowed transition-all"
                        >
                            <ChevronLeft className="w-4 h-4" />
                        </button>
                        <span className="text-sm text-zinc-400 px-2">
                            {t('admin.userDetail.pageOf', { current: currentPage + 1, total: totalPages })}
                        </span>
                        <button
                            type="button"
                            onClick={() => setCurrentPage(p => Math.min(totalPages - 1, p + 1))}
                            disabled={currentPage >= totalPages - 1}
                            aria-label={t('common.next')}
                            className="p-3 rounded-lg bg-white/5 border border-white/10 text-zinc-400 hover:bg-white/10 hover:text-zinc-200 disabled:opacity-30 disabled:cursor-not-allowed transition-all"
                        >
                            <ChevronRight className="w-4 h-4" />
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}

export function UserDetailModal({ userId, isOpen, onClose }: UserDetailModalProps) {
    const { t } = useTranslation();
    const [activeTab, setActiveTab] = useState('assigned');
    const [statusFilter, setStatusFilter] = useState<string>('ALL');
    const [priorityFilter, setPriorityFilter] = useState<string>('ALL');
    const [searchQuery, setSearchQuery] = useState('');

    const { data: userDetails, isLoading } = useQuery<UserDetailsResponse>({
        queryKey: ['admin', 'user', userId, 'details'],
        queryFn: () => analyticsAPI.getUserDetails(userId),
        enabled: isOpen && !!userId,
    });

    const user = userDetails?.user;
    const stats = userDetails?.stats;
    const companies = userDetails?.companies || [];
    const activityGraph = userDetails?.activityGraph || [];
    const activityLogs = userDetails?.activityLogs || [];

    const isOnline = user?.lastLoginAt
        ? new Date().getTime() - new Date(user.lastLoginAt).getTime() < 5 * 60 * 1000
        : false;

    const filteredWorks = useMemo(() => {
        let works: WorkOrder[] = [];
        switch (activeTab) {
            case 'assigned':
                works = userDetails?.assignedWorks || [];
                break;
            case 'completed':
                works = userDetails?.completedWorks || [];
                break;
            case 'all':
                works = [
                    ...(userDetails?.assignedWorks || []),
                    ...(userDetails?.createdWorks || []),
                ];
                break;
        }

        return works.filter((work) => {
            const statusMatch = statusFilter === 'ALL' || work.status === statusFilter;
            const priorityMatch = priorityFilter === 'ALL' || work.priority === priorityFilter;
            return statusMatch && priorityMatch;
        });
    }, [activeTab, userDetails, statusFilter, priorityFilter]);

    const getActivityIcon = (action: string) => {
        switch (action) {
            case 'WORK_ORDER_CREATED':
                return <ClipboardList className="w-4 h-4 text-amber-400" />;
            case 'WORK_ORDER_COMPLETED':
                return <Briefcase className="w-4 h-4 text-emerald-400" />;
            case 'LOGIN':
                return <User className="w-4 h-4 text-blue-400" />;
            case 'MAINTENANCE_RECORD':
                return <FileText className="w-4 h-4 text-purple-400" />;
            default:
                return <Activity className="w-4 h-4 text-zinc-400" />;
        }
    };

    const maxActivityCount = Math.max(...activityGraph.map(d => d.count), 1);

    return (
        <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-4xl w-full max-h-[90vh] overflow-hidden p-0">
                <AnimatePresence mode="wait">
                    {isLoading ? (
                        <motion.div
                            key="loading"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="p-8 space-y-6"
                        >
                            <div className="flex items-center gap-4">
                                <div className="w-16 h-16 rounded-full bg-white/10 animate-pulse" />
                                <div className="space-y-2">
                                    <div className="w-32 h-6 bg-white/10 rounded animate-pulse" />
                                    <div className="w-48 h-4 bg-white/10 rounded animate-pulse" />
                                </div>
                            </div>
                            <div className="grid grid-cols-4 gap-4">
                                {[...Array(4)].map((_, i) => (
                                    <div key={i} className="h-24 bg-white/10 rounded-xl animate-pulse" />
                                ))}
                            </div>
                        </motion.div>
                    ) : user ? (
                        <motion.div
                            key="content"
                            initial={{ opacity: 0, scale: 0.95 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.95 }}
                            transition={{ duration: 0.2 }}
                            className="flex flex-col h-full max-h-[90vh]"
                        >
                            {/* Header */}
                            <DialogHeader className="px-6 pt-6 pb-4 border-b border-white/10">
                                <div className="flex items-start justify-between">
                                    <div className="flex items-center gap-4">
                                        <div className="relative">
                                            <UserAvatar
                                                name={user.name}
                                                email={user.email}
                                                online={isOnline}
                                                size="lg"
                                                showStatus={false}
                                            />
                                            {/* Online indicator ring */}
                                            <div className={`absolute -bottom-1 -right-1 w-5 h-5 rounded-full border-2 border-zinc-900 ${isOnline ? 'bg-emerald-500' : 'bg-zinc-500'}`}>
                                                {isOnline && (
                                                    <span className="absolute inset-0 rounded-full bg-emerald-500 animate-ping opacity-30" />
                                                )}
                                            </div>
                                        </div>
                                        <div>
                                            <h2 className="text-2xl font-bold text-zinc-50">{user.name}</h2>
                                            <p className="text-zinc-400">{user.email}</p>
                                            <div className="flex items-center gap-2 mt-2">
                                                <GoldBadge variant="subtle" size="sm">
                                                    {t(`roles.${user.role}`)}
                                                </GoldBadge>
                                                <span className={`inline-flex px-2 py-0.5 rounded-full text-xs font-medium border ${user.status === 'APPROVED' ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' : 'bg-yellow-500/10 text-yellow-400 border-yellow-500/20'}`}>
                                                    {t(`status.${user.status}`)}
                                                </span>
                                            </div>
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={onClose}
                                        aria-label={t('common.close')}
                                        className="p-3 rounded-lg text-zinc-400 hover:text-zinc-200 hover:bg-white/10 transition-colors"
                                    >
                                        <X size={20} />
                                    </button>
                                </div>
                                {user.lastLoginAt && (
                                    <p className="text-sm text-zinc-500 mt-3 ml-16">
                                        {t('admin.userDetail.lastSeen', {
                                            time: formatDistanceToNow(new Date(user.lastLoginAt), { addSuffix: true, locale: tr }),
                                        })}
                                    </p>
                                )}
                            </DialogHeader>

                            {/* Scrollable Body */}
                            <div className="flex-1 overflow-y-auto p-6 space-y-8">
                                {/* Stats Grid */}
                                <motion.div
                                    className="grid grid-cols-2 md:grid-cols-4 gap-4"
                                    initial={{ opacity: 0, y: 20 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    transition={{ delay: 0.1 }}
                                >
                                    {/* Total Works Created */}
                                    <div className="bg-white/5 rounded-xl p-4 border border-white/10">
                                        <div className="flex items-center gap-2 text-zinc-400 text-sm mb-2">
                                            <ClipboardList className="w-4 h-4" />
                                            {t('admin.userDetail.worksCreated')}
                                        </div>
                                        <NumberTicker
                                            value={stats?.totalWorksCreated || 0}
                                            className="text-2xl font-bold text-zinc-50"
                                        />
                                    </div>

                                    {/* Completion Rate */}
                                    <div className="bg-white/5 rounded-xl p-4 border border-white/10 flex items-center gap-4">
                                        <ProgressRing
                                            value={stats?.completionRate || 0}
                                            size={50}
                                            strokeWidth={4}
                                            color="#f59e0b"
                                        />
                                        <div>
                                            <div className="text-zinc-400 text-sm">{t('admin.userDetail.completionRate')}</div>
                                            <div className="text-lg font-semibold text-zinc-50">
                                                {stats?.completionRate?.toFixed(0) || 0}%
                                            </div>
                                        </div>
                                    </div>

                                    {/* Assigned Works */}
                                    <div className="bg-white/5 rounded-xl p-4 border border-white/10">
                                        <div className="flex items-center gap-2 text-zinc-400 text-sm mb-2">
                                            <Briefcase className="w-4 h-4" />
                                            {t('admin.userDetail.worksAssigned')}
                                        </div>
                                        <NumberTicker
                                            value={stats?.totalWorksAssigned || 0}
                                            className="text-2xl font-bold text-zinc-50"
                                        />
                                    </div>

                                    {/* Activity Score */}
                                    <div className="bg-white/5 rounded-xl p-4 border border-white/10">
                                        <div className="flex items-center gap-2 text-zinc-400 text-sm mb-2">
                                            <TrendingUp className="w-4 h-4" />
                                            {t('admin.userDetail.activityScore')}
                                        </div>
                                        <div className="flex items-center gap-2">
                                            <NumberTicker
                                                value={stats?.activityScore || 0}
                                                className="text-2xl font-bold text-zinc-50"
                                            />
                                            <span className="text-xs text-zinc-500">/100</span>
                                        </div>
                                    </div>
                                </motion.div>

                                {/* Companies Section */}
                                {companies.length > 0 && (
                                    <motion.section
                                        initial={{ opacity: 0, y: 20 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        transition={{ delay: 0.2 }}
                                    >
                                        <SectionHeader
                                            title={t('admin.userDetail.enrolledCompanies')}
                                            showAccent={true}
                                        />
                                        <div className="flex gap-3 overflow-x-auto pb-2">
                                            {companies.map((company, index) => (
                                                <motion.div
                                                    key={company.id}
                                                    initial={{ opacity: 0, x: -10 }}
                                                    animate={{ opacity: 1, x: 0 }}
                                                    transition={{ delay: 0.1 * index }}
                                                    className="flex-shrink-0 bg-white/5 rounded-xl p-4 border border-white/10 min-w-[200px]"
                                                >
                                                    <div className="flex items-center gap-2 mb-2">
                                                        <Building2 className="w-5 h-5 text-amber-400" />
                                                        <span className="font-medium text-zinc-200">{company.name}</span>
                                                    </div>
                                                    <div className="text-sm text-zinc-400 mb-1">
                                                        {t('admin.userDetail.roleLabel')} <span className="text-zinc-300">{company.userRole}</span>
                                                    </div>
                                                    <div className="text-xs text-zinc-500 flex items-center gap-1">
                                                        <Calendar className="w-3 h-3" />
                                                        {format(new Date(company.enrolledAt), 'MMM yyyy', { locale: tr })}
                                                    </div>
                                                </motion.div>
                                            ))}
                                        </div>
                                    </motion.section>
                                )}

                                {/* Works Tabs Section */}
                                <motion.section
                                    initial={{ opacity: 0, y: 20 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    transition={{ delay: 0.3 }}
                                >
                                    <SectionHeader
                                        title={t('nav.workOrders')}
                                        subtitle={t('admin.userDetail.worksSubtitle')}
                                        showAccent={true}
                                    />

                                    <Tabs value={activeTab} onValueChange={(val) => {
                                        setActiveTab(val);
                                        setSearchQuery('');
                                    }}>
                                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-4">
                                            <TabsList>
                                                <TabsTrigger value="assigned">{t('admin.userDetail.tabAssigned')}</TabsTrigger>
                                                <TabsTrigger value="completed">{t('workOrders.completed')}</TabsTrigger>
                                                <TabsTrigger value="all">{t('admin.userDetail.tabAll')}</TabsTrigger>
                                            </TabsList>

                                            {/* Filters */}
                                            <div className="flex gap-2">
                                                <select
                                                    value={statusFilter}
                                                    onChange={(e) => setStatusFilter(e.target.value)}
                                                    className="px-3 py-1.5 bg-white/5 border border-white/10 rounded-lg text-sm text-zinc-300 focus:outline-none focus:border-amber-500/50"
                                                >
                                                    <option value="ALL">{t('workOrders.allStatuses')}</option>
                                                    <option value="OPEN">{t('workOrders.open')}</option>
                                                    <option value="IN_PROGRESS">{t('workOrders.inProgress')}</option>
                                                    <option value="COMPLETED">{t('workOrders.completed')}</option>
                                                    <option value="CANCELLED">{t('workOrders.cancelled')}</option>
                                                </select>
                                                <select
                                                    value={priorityFilter}
                                                    onChange={(e) => setPriorityFilter(e.target.value)}
                                                    className="px-3 py-1.5 bg-white/5 border border-white/10 rounded-lg text-sm text-zinc-300 focus:outline-none focus:border-amber-500/50"
                                                >
                                                    <option value="ALL">{t('workOrders.allPriorities')}</option>
                                                    <option value="HIGH">{t('workOrders.high')}</option>
                                                    <option value="MEDIUM">{t('workOrders.medium')}</option>
                                                    <option value="LOW">{t('workOrders.low')}</option>
                                                </select>
                                            </div>
                                        </div>

                                        <TabsContent value="assigned" className="mt-0">
                                            <WorksTable
                                                works={filteredWorks}
                                                searchQuery={searchQuery}
                                                onSearchChange={setSearchQuery}
                                            />
                                        </TabsContent>
                                        <TabsContent value="completed" className="mt-0">
                                            <WorksTable
                                                works={filteredWorks}
                                                searchQuery={searchQuery}
                                                onSearchChange={setSearchQuery}
                                            />
                                        </TabsContent>
                                        <TabsContent value="all" className="mt-0">
                                            <WorksTable
                                                works={filteredWorks}
                                                searchQuery={searchQuery}
                                                onSearchChange={setSearchQuery}
                                            />
                                        </TabsContent>
                                    </Tabs>
                                </motion.section>

                                {/* Activity Graph Section */}
                                <motion.section
                                    initial={{ opacity: 0, y: 20 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    transition={{ delay: 0.4 }}
                                >
                                    <SectionHeader
                                        title={t('admin.userDetail.activity30d')}
                                        subtitle={t('admin.userDetail.activity30dSubtitle')}
                                        showAccent={true}
                                    />
                                    <div className="bg-white/5 rounded-xl p-4 border border-white/10">
                                        <div className="flex items-end gap-1 h-32">
                                            {activityGraph.map((day, index) => {
                                                const height = (day.count / maxActivityCount) * 100;
                                                const isHighActivity = day.count > maxActivityCount * 0.7;
                                                const isMediumActivity = day.count > maxActivityCount * 0.3 && !isHighActivity;

                                                return (
                                                    <motion.div
                                                        key={day.date}
                                                        initial={{ height: 0 }}
                                                        animate={{ height: `${Math.max(height, 5)}%` }}
                                                        transition={{ delay: index * 0.02, duration: 0.3 }}
                                                        className={`flex-1 rounded-t-sm min-w-[4px] ${
                                                            isHighActivity
                                                                ? 'bg-amber-500'
                                                                : isMediumActivity
                                                                    ? 'bg-amber-500/60'
                                                                    : 'bg-amber-500/30'
                                                        } hover:bg-amber-400 transition-colors cursor-pointer group relative`}
                                                        title={`${format(new Date(day.date), 'dd MMM', { locale: tr })}: ${t('admin.userDetail.activityCount', { count: day.count })}`}
                                                    >
                                                        {/* Tooltip */}
                                                        <div className="absolute -top-8 left-1/2 -translate-x-1/2 px-2 py-1 bg-zinc-900 border border-white/10 rounded text-xs text-zinc-300 opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap pointer-events-none z-10">
                                                            {day.count}
                                                        </div>
                                                    </motion.div>
                                                );
                                            })}
                                        </div>
                                        <div className="flex justify-between mt-2 text-xs text-zinc-500">
                                            <span>{format(new Date(activityGraph[0]?.date || new Date()), 'dd MMM', { locale: tr })}</span>
                                            <span>{format(new Date(activityGraph[activityGraph.length - 1]?.date || new Date()), 'dd MMM', { locale: tr })}</span>
                                        </div>
                                    </div>
                                </motion.section>

                                {/* Recent Activity Section */}
                                <motion.section
                                    initial={{ opacity: 0, y: 20 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    transition={{ delay: 0.5 }}
                                    className="pb-4"
                                >
                                    <SectionHeader
                                        title={t('dashboard.recentActivity')}
                                        subtitle={t('admin.userDetail.recentActivitySubtitle')}
                                        showAccent={true}
                                    />
                                    <div className="space-y-2 max-h-64 overflow-y-auto">
                                        {activityLogs.slice(0, 20).map((log, index) => (
                                            <motion.div
                                                key={log.id}
                                                initial={{ opacity: 0, x: -10 }}
                                                animate={{ opacity: 1, x: 0 }}
                                                transition={{ delay: index * 0.05 }}
                                                className="flex items-start gap-3 p-3 bg-white/5 rounded-lg border border-white/5 hover:bg-white/10 transition-colors"
                                            >
                                                <div className="p-2 rounded-lg bg-white/5">
                                                    {getActivityIcon(log.action)}
                                                </div>
                                                <div className="flex-1 min-w-0">
                                                    <p className="text-sm text-zinc-200">{log.description}</p>
                                                    <p className="text-xs text-zinc-500 flex items-center gap-1 mt-1">
                                                        <Clock className="w-3 h-3" />
                                                        {formatDistanceToNow(new Date(log.createdAt), { addSuffix: true, locale: tr })}
                                                    </p>
                                                </div>
                                            </motion.div>
                                        ))}
                                        {activityLogs.length === 0 && (
                                            <div className="text-center py-8 text-zinc-500">
                                                {t('admin.userDetail.noActivity')}
                                            </div>
                                        )}
                                    </div>
                                </motion.section>
                            </div>

                            {/* Footer */}
                            <DialogFooter className="border-t border-white/10 px-6 py-4">
                                <button
                                    onClick={onClose}
                                    className="px-4 py-2 bg-white/10 hover:bg-white/20 text-zinc-200 rounded-lg transition-colors"
                                >
                                    {t('common.close')}
                                </button>
                                <button
                                    className="px-4 py-2 bg-amber-500 hover:bg-amber-600 text-zinc-950 font-medium rounded-lg transition-colors flex items-center gap-2"
                                    onClick={() => {
                                        toast.success(t('admin.userDetail.exportSuccess'));
                                    }}
                                >
                                    <Download className="w-4 h-4" />
                                    {t('admin.userDetail.exportData')}
                                </button>
                            </DialogFooter>
                        </motion.div>
                    ) : null}
                </AnimatePresence>
            </DialogContent>
        </Dialog>
    );
}

export default UserDetailModal;
