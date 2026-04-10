// ============================================
// Ultra Premium Admin Dashboard - Usage Examples
// Storybook-style component demonstrations
// ============================================

import {
    Users,
    Wrench,
    CheckCircle,
    Clock,
    Buildings as Building2,
    ArrowRight,
} from '@phosphor-icons/react';
import { ColumnDef } from '@tanstack/react-table';

// Premium UI Components
import {
    MetricCard,
    NumberTicker,
    SparklineChart,
    ProgressRing,
    ActivityPulse,
    StatTrend,
    GoldBadge,
    SectionHeader,
    DataTablePro,
    UserAvatar,
} from './index';

// Chart Components
import {
    UserActivityChart,
    WorkTrendChart,
    StatusDistributionChart,
    CompanyUsersChart,
} from '../charts/index';

// ============================================
// EXAMPLE 1: Metric Cards Grid
// ============================================
function MetricCardsExample() {
    const sparklineData = [42, 45, 48, 52, 49, 55, 58];

    return (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <MetricCard
                title="Total Users"
                value={2847}
                trend={12.5}
                icon={Users}
                sparklineData={sparklineData}
            />
            <MetricCard
                title="Active Works"
                value={156}
                trend={-3.2}
                icon={Wrench}
                sparklineData={[20, 22, 18, 25, 28, 30, 32]}
            />
            <MetricCard
                title="Completed"
                value={1243}
                trend={8.7}
                icon={CheckCircle}
                sparklineData={[100, 105, 110, 108, 115, 120, 125]}
            />
            <MetricCard
                title="Pending"
                value={23}
                trend={-15.0}
                icon={Clock}
                sparklineData={[30, 28, 25, 26, 24, 23, 23]}
            />
        </div>
    );
}

// ============================================
// EXAMPLE 2: Section Header with Action
// ============================================
function SectionHeaderExample() {
    return (
        <SectionHeader
            title="User Management"
            subtitle="Manage users across all companies"
            action={
                <button className="px-4 py-2 bg-amber-500/10 hover:bg-amber-500/20 text-amber-400 rounded-lg text-sm font-medium transition-all">
                    Add User
                </button>
            }
        />
    );
}

// ============================================
// EXAMPLE 3: Data Table with TanStack
// ============================================
interface UserRow {
    id: string;
    name: string;
    email: string;
    company: string;
    role: string;
    status: 'active' | 'inactive' | 'pending';
    lastActive: Date;
}

function DataTableExample() {
    const columns: ColumnDef<UserRow>[] = [
        {
            accessorKey: 'name',
            header: 'User',
            cell: ({ row }) => (
                <UserAvatar
                    name={row.original.name}
                    email={row.original.email}
                    online={row.original.status === 'active'}
                    size="sm"
                />
            ),
        },
        {
            accessorKey: 'company',
            header: 'Company',
            cell: ({ row }) => <span className="text-zinc-400">{row.original.company}</span>,
        },
        {
            accessorKey: 'role',
            header: 'Role',
            cell: ({ row }) => <GoldBadge variant="subtle" size="sm">{row.original.role}</GoldBadge>,
        },
        {
            accessorKey: 'status',
            header: 'Status',
            cell: ({ row }) => {
                const statusColors = {
                    active: 'text-emerald-400',
                    inactive: 'text-rose-400',
                    pending: 'text-amber-400',
                };
                return (
                    <div className="flex items-center gap-2">
                        <ActivityPulse active={row.original.status === 'active'} size="sm" />
                        <span className={statusColors[row.original.status]}>
                            {row.original.status}
                        </span>
                    </div>
                );
            },
        },
    ];

    const data: UserRow[] = [
        {
            id: '1',
            name: 'Ahmet Yılmaz',
            email: 'ahmet@company.com',
            company: 'NavyTech A.Ş.',
            role: 'Admin',
            status: 'active',
            lastActive: new Date(),
        },
        {
            id: '2',
            name: 'Mehmet Kaya',
            email: 'mehmet@shipyard.com',
            company: 'İstanbul Shipyard',
            role: 'Manager',
            status: 'active',
            lastActive: new Date(Date.now() - 1000 * 60 * 5),
        },
        {
            id: '3',
            name: 'Ayşe Demir',
            email: 'ayse@marine.com',
            company: 'Marine Services',
            role: 'User',
            status: 'inactive',
            lastActive: new Date(Date.now() - 1000 * 60 * 60 * 24),
        },
    ];

    return (
        <DataTablePro
            data={data}
            columns={columns}
            searchPlaceholder="Search users..."
            onRowClick={(row: UserRow) => console.log('Clicked:', row)}
        />
    );
}

// ============================================
// EXAMPLE 4: Charts Dashboard
// ============================================
function ChartsDashboardExample() {
    // Mock data for UserActivityChart
    const userActivityData = [
        { date: 'Mon', dau: 320, mau: 1200 },
        { date: 'Tue', dau: 340, mau: 1250 },
        { date: 'Wed', dau: 380, mau: 1300 },
        { date: 'Thu', dau: 360, mau: 1280 },
        { date: 'Fri', dau: 420, mau: 1350 },
        { date: 'Sat', dau: 280, mau: 1100 },
        { date: 'Sun', dau: 250, mau: 1050 },
    ];

    // Mock data for WorkTrendChart
    const workTrendData = [
        { date: 'Mon', created: 12, completed: 8, completionRate: 75 },
        { date: 'Tue', created: 15, completed: 10, completionRate: 70 },
        { date: 'Wed', created: 18, completed: 14, completionRate: 85 },
        { date: 'Thu', created: 14, completed: 12, completionRate: 90 },
        { date: 'Fri', created: 20, completed: 16, completionRate: 82 },
        { date: 'Sat', created: 8, completed: 6, completionRate: 80 },
        { date: 'Sun', created: 5, completed: 4, completionRate: 85 },
    ];

    // Mock data for StatusDistributionChart
    const statusData = [
        { name: 'Pending', value: 23, color: '#f59e0b' },
        { name: 'In Progress', value: 45, color: '#3b82f6' },
        { name: 'Completed', value: 124, color: '#10b981' },
        { name: 'Cancelled', value: 8, color: '#ef4444' },
    ];

    // Mock data for CompanyUsersChart
    const companyData = [
        { company: 'NavyTech A.Ş.', users: 45 },
        { company: 'İstanbul Shipyard', users: 38 },
        { company: 'Marine Services', users: 32 },
        { company: 'Bosphorus Lines', users: 28 },
        { company: 'Admiral Fleet', users: 24 },
        { company: 'Sea Masters', users: 20 },
        { company: 'Ocean Trade', users: 18 },
        { company: 'Port Authority', users: 15 },
    ];

    return (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <UserActivityChart data={userActivityData} />
            <WorkTrendChart data={workTrendData} />
            <StatusDistributionChart data={statusData} total={200} />
            <CompanyUsersChart data={companyData} />
        </div>
    );
}

// ============================================
// EXAMPLE 5: Individual Components Showcase
// ============================================
function ComponentsShowcase() {
    return (
        <div className="space-y-8 p-6">
            {/* Number Ticker */}
            <div className="space-y-2">
                <h4 className="text-sm text-zinc-500">Number Ticker</h4>
                <div className="text-4xl font-bold">
                    <NumberTicker value={98765} prefix="$" suffix=".00" decimals={2} />
                </div>
            </div>

            {/* Progress Rings */}
            <div className="space-y-2">
                <h4 className="text-sm text-zinc-500">Progress Rings</h4>
                <div className="flex gap-4">
                    <ProgressRing value={75} size={80} strokeWidth={6} />
                    <ProgressRing value={45} size={60} strokeWidth={4} color="#10b981" />
                    <ProgressRing value={92} size={100} strokeWidth={8} color="#3b82f6" />
                </div>
            </div>

            {/* Sparkline */}
            <div className="space-y-2">
                <h4 className="text-sm text-zinc-500">Sparkline</h4>
                <div className="w-40 h-10">
                    <SparklineChart data={[30, 45, 35, 50, 48, 60, 55, 70]} />
                </div>
            </div>

            {/* Gold Badges */}
            <div className="space-y-2">
                <h4 className="text-sm text-zinc-500">Gold Badges</h4>
                <div className="flex gap-2 flex-wrap">
                    <GoldBadge variant="solid">Pro</GoldBadge>
                    <GoldBadge variant="outline">Premium</GoldBadge>
                    <GoldBadge variant="subtle">Enterprise</GoldBadge>
                    <GoldBadge size="sm">New</GoldBadge>
                </div>
            </div>

            {/* Stat Trends */}
            <div className="space-y-2">
                <h4 className="text-sm text-zinc-500">Stat Trends</h4>
                <div className="flex gap-2">
                    <StatTrend value={12.5} />
                    <StatTrend value={-5.2} />
                    <StatTrend value={0} />
                </div>
            </div>

            {/* Activity Pulses */}
            <div className="space-y-2">
                <h4 className="text-sm text-zinc-500">Activity Pulses</h4>
                <div className="flex items-center gap-4">
                    <ActivityPulse active size="sm" />
                    <ActivityPulse active={false} size="md" />
                    <ActivityPulse active size="lg" />
                </div>
            </div>

            {/* User Avatars */}
            <div className="space-y-2">
                <h4 className="text-sm text-zinc-500">User Avatars</h4>
                <div className="flex flex-col gap-3">
                    <UserAvatar name="Ahmet Yılmaz" email="ahmet@company.com" online />
                    <UserAvatar name="Mehmet Kaya" lastSeen={new Date(Date.now() - 1000 * 60 * 30)} size="sm" />
                    <UserAvatar name="Ayşe Demir" size="lg" />
                </div>
            </div>
        </div>
    );
}

// ============================================
// EXAMPLE 6: Full Admin Dashboard Layout
// ============================================
function FullDashboardExample() {
    return (
        <div className="min-h-screen bg-[#0a0a0f] p-6 space-y-6">
            {/* Header */}
            <div className="flex items-center justify-between">
                <div>
                    <h1 className="text-2xl font-bold text-zinc-100">Admin Dashboard</h1>
                    <p className="text-zinc-500">Real-time system overview</p>
                </div>
                <div className="flex items-center gap-3">
                    <GoldBadge variant="outline">
                        <Building2 className="w-3 h-3 mr-1" />
                        Enterprise
                    </GoldBadge>
                    <div className="flex items-center gap-2">
                        <ActivityPulse active />
                        <span className="text-sm text-zinc-400">System Online</span>
                    </div>
                </div>
            </div>

            {/* Metrics Row */}
            <MetricCardsExample />

            {/* Charts Section */}
            <SectionHeader
                title="Analytics"
                subtitle="Key performance metrics"
            />
            <ChartsDashboardExample />

            {/* Users Table Section */}
            <SectionHeader
                title="Recent Users"
                subtitle="Latest user activity"
                action={
                    <button className="text-sm text-amber-500 hover:text-amber-400 flex items-center gap-1 transition-colors">
                        View All
                        <ArrowRight className="w-4 h-4" />
                    </button>
                }
            />
            <DataTableExample />
        </div>
    );
}

export {
    MetricCardsExample,
    SectionHeaderExample,
    DataTableExample,
    ChartsDashboardExample,
    ComponentsShowcase,
    FullDashboardExample,
};

// Default export for easy importing
export default FullDashboardExample;
