import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { motion, AnimatePresence } from 'framer-motion';
import {
    Pulse as Activity,
    Warning as AlertTriangle,
    Bell,
    Buildings as Building2,
    CaretRight as ChevronRight,
    SquaresFour as LayoutGrid,
    List,
    Plus,
    ArrowsClockwise as RefreshCw,
    MagnifyingGlass as Search,
    Thermometer,
    Gauge,
    TrendUp as TrendingUp,
    Lightning as Zap,
} from '@phosphor-icons/react';
import { Link } from 'react-router-dom';
import { Card, CardContent, StatCard } from '../components/ui/card';
import { Button } from '../components/ui/button';
import { Badge } from '../components/ui/badge';
import { Input } from '../components/ui/input';
import Skeleton, { CardSkeleton } from '../components/ui/Skeleton';
import ErrorState from '../components/ui/ErrorState';
import { useAuthStore } from '../store/authStore';
import { useSensors, useSensorAlerts } from '../hooks/useSensors';
import { facilitiesAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { cn } from '../lib/utils';
import type { Sensor, SensorType, SensorStatus, SensorAlert } from '../types/sensors';

// Sensor type configurations for display
const SENSOR_TYPE_CONFIG: Record<SensorType, { icon: React.ReactNode; color: string; label: string }> = {
    TEMPERATURE: { icon: <Thermometer className="w-4 h-4" />, color: 'text-orange-400', label: 'temperature' },
    PRESSURE: { icon: <Gauge className="w-4 h-4" />, color: 'text-blue-400', label: 'pressure' },
    VIBRATION: { icon: <Activity className="w-4 h-4" />, color: 'text-purple-400', label: 'vibration' },
    VOLTAGE: { icon: <Zap className="w-4 h-4" />, color: 'text-yellow-400', label: 'voltage' },
    CURRENT: { icon: <Zap className="w-4 h-4" />, color: 'text-amber-400', label: 'current' },
    HUMIDITY: { icon: <Activity className="w-4 h-4" />, color: 'text-cyan-400', label: 'humidity' },
    FLOW_RATE: { icon: <Activity className="w-4 h-4" />, color: 'text-indigo-400', label: 'flowRate' },
    RPM: { icon: <Activity className="w-4 h-4" />, color: 'text-pink-400', label: 'rpm' },
    RUNNING_HOURS: { icon: <Activity className="w-4 h-4" />, color: 'text-gray-400', label: 'runningHours' },
    CUSTOM: { icon: <Gauge className="w-4 h-4" />, color: 'text-gray-400', label: 'custom' },
};

const STATUS_CONFIG: Record<SensorStatus, { variant: 'success' | 'warning' | 'danger' | 'default' | 'secondary'; label: string }> = {
    ACTIVE: { variant: 'success', label: 'active' },
    INACTIVE: { variant: 'secondary', label: 'inactive' },
    WARNING: { variant: 'warning', label: 'warning' },
    CRITICAL: { variant: 'danger', label: 'critical' },
    OFFLINE: { variant: 'default', label: 'offline' },
};

export default function SensorDashboard() {
    const { t } = useTranslation();
    const { user } = useAuthStore();
    const isViewer = user?.role === 'VIEWER';

    // Filter states
    const [facilityFilter, setFacilityFilter] = useState<string>('');
    const [typeFilter, setTypeFilter] = useState<string>('');
    const [statusFilter, setStatusFilter] = useState<string>('');
    const [searchQuery, setSearchQuery] = useState('');
    const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
    const [showAlerts, setShowAlerts] = useState(false);

    // Data fetching
    const { data: facilitiesData } = useQuery({
        queryKey: queryKeys.facilities.all(),
        queryFn: async () => {
            const response = await facilitiesAPI.getAll();
            return response.data;
        },
    });

    const {
        data: sensors,
        isLoading: sensorsLoading,
        error: sensorsError,
        refetch: refetchSensors,
    } = useSensors({
        facilityId: facilityFilter || undefined,
        sensorType: (typeFilter as SensorType) || undefined,
        status: (statusFilter as SensorStatus) || undefined,
    });

    const {
        data: alerts,
        refetch: refetchAlerts,
    } = useSensorAlerts(false);

    const facilities: { id: string; name: string }[] = facilitiesData || [];
    const sensorList: Sensor[] = (sensors as Sensor[]) || [];
    const alertList: SensorAlert[] = (alerts as SensorAlert[]) || [];

    // Filter sensors by search
    const filteredSensors = useMemo(() => {
        if (!searchQuery) return sensorList;
        const query = searchQuery.toLowerCase();
        return sensorList.filter(
            (sensor: Sensor) =>
                sensor.name.toLowerCase().includes(query) ||
                sensor.facilityName.toLowerCase().includes(query) ||
                sensor.partName.toLowerCase().includes(query)
        );
    }, [sensorList, searchQuery]);

    // Stats
    const stats = useMemo(() => {
        const total = sensorList.length;
        const active = sensorList.filter((s: Sensor) => s.status === 'ACTIVE').length;
        const warning = sensorList.filter((s: Sensor) => s.status === 'WARNING').length;
        const critical = sensorList.filter((s: Sensor) => s.status === 'CRITICAL').length;
        const offline = sensorList.filter((s: Sensor) => s.status === 'OFFLINE').length;
        return { total, active, warning, critical, offline };
    }, [sensorList]);

    // Refresh all data
    const handleRefresh = () => {
        refetchSensors();
        refetchAlerts();
    };

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div className="flex items-center gap-3">
                    <div className="p-2 bg-gradient-to-br from-[rgb(var(--n-accent))] to-[rgb(var(--n-accent-light))] rounded-xl text-white shadow-lg shadow-[rgb(var(--n-accent))]/20">
                        <Activity className="w-6 h-6" />
                    </div>
                    <div>
                        <h1 className="text-2xl font-bold text-[rgb(var(--n-text-0))]">
                            {t('sensors.dashboardTitle')}
                        </h1>
                        <p className="text-sm text-[rgb(var(--n-muted))]">
                            {t('sensors.dashboardSubtitle')}
                        </p>
                    </div>
                </div>
                <div className="flex items-center gap-2">
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={handleRefresh}
                        leftIcon={<RefreshCw className="w-4 h-4" />}
                    >
                        {t('common.refresh')}
                    </Button>
                    {!isViewer && (
                        <Button
                            variant="default"
                            size="sm"
                            leftIcon={<Plus className="w-4 h-4" />}
                        >
                            {t('sensors.addSensor')}
                        </Button>
                    )}
                </div>
            </div>

            {/* Stats Overview */}
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
                <StatCard
                    title={t('sensors.totalSensors')}
                    value={stats.total}
                    icon={<Activity className="w-5 h-5" />}
                    iconColor="default"
                />
                <StatCard
                    title={t('sensors.activeSensors')}
                    value={stats.active}
                    icon={<TrendingUp className="w-5 h-5" />}
                    iconColor="success"
                />
                <StatCard
                    title={t('sensors.warnings')}
                    value={stats.warning}
                    icon={<AlertTriangle className="w-5 h-5" />}
                    iconColor="warning"
                />
                <StatCard
                    title={t('sensors.critical')}
                    value={stats.critical}
                    icon={<AlertTriangle className="w-5 h-5" />}
                    iconColor="danger"
                />
                <StatCard
                    title={t('sensors.offline')}
                    value={stats.offline}
                    icon={<Activity className="w-5 h-5" />}
                    iconColor="default"
                />
            </div>

            {/* Alerts Panel */}
            {alertList.length > 0 && (
                <motion.div
                    initial={{ opacity: 0, y: -10 }}
                    animate={{ opacity: 1, y: 0 }}
                    className={cn(
                        'rounded-xl border overflow-hidden transition-all',
                        alertList.some((a) => a.type === 'CRITICAL')
                            ? 'border-[rgb(var(--n-crit))]/50 bg-[rgb(var(--n-crit))]/5'
                            : 'border-[rgb(var(--n-warn))]/50 bg-[rgb(var(--n-warn))]/5'
                    )}
                >
                    <button
                        onClick={() => setShowAlerts(!showAlerts)}
                        className="w-full flex items-center justify-between p-4"
                    >
                        <div className="flex items-center gap-3">
                            <div className={cn(
                                'p-2 rounded-lg',
                                alertList.some((a) => a.type === 'CRITICAL')
                                    ? 'bg-[rgb(var(--n-crit))]/10 text-[rgb(var(--n-crit))]'
                                    : 'bg-[rgb(var(--n-warn))]/10 text-[rgb(var(--n-warn))]'
                            )}>
                                <Bell className="w-5 h-5" />
                            </div>
                            <div className="text-left">
                                <h3 className="font-semibold text-[rgb(var(--n-text-0))]">
                                    {alertList.length} {t('sensors.activeAlerts')}
                                </h3>
                                <p className="text-xs text-[rgb(var(--n-muted))]">
                                    {alertList.some((a) => a.type === 'CRITICAL')
                                        ? t('sensors.criticalAlertWarning')
                                        : t('sensors.reviewAlerts')}
                                </p>
                            </div>
                        </div>
                        <ChevronRight className={cn(
                            'w-5 h-5 text-[rgb(var(--n-muted))] transition-transform',
                            showAlerts && 'rotate-90'
                        )} />
                    </button>
                    <AnimatePresence>
                        {showAlerts && (
                            <motion.div
                                initial={{ height: 0 }}
                                animate={{ height: 'auto' }}
                                exit={{ height: 0 }}
                                className="overflow-hidden"
                            >
                                <div className="p-4 pt-0 space-y-2">
                                    {alertList.slice(0, 5).map((alert) => (
                                        <AlertItem key={alert.id} alert={alert} />
                                    ))}
                                    {alertList.length > 5 && (
                                        <p className="text-xs text-[rgb(var(--n-muted))] text-center py-2">
                                            +{alertList.length - 5} {t('sensors.moreAlerts')}
                                        </p>
                                    )}
                                </div>
                            </motion.div>
                        )}
                    </AnimatePresence>
                </motion.div>
            )}

            {/* Filters */}
            <Card variant="elevated" className="p-4">
                <div className="flex flex-wrap items-center gap-3">
                    <div className="flex items-center gap-2 flex-1 min-w-[200px]">
                        <Search className="w-4 h-4 text-[rgb(var(--n-muted))]" />
                        <Input
                            type="text"
                            placeholder={t('sensors.searchPlaceholder')}
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            className="flex-1"
                        />
                    </div>
                    <select
                        value={facilityFilter}
                        onChange={(e) => setFacilityFilter(e.target.value)}
                        className={cn(
                            'h-10 w-40 rounded-lg bg-[rgb(var(--n-panel-alt))] border border-[rgb(var(--n-border))]/50',
                            'px-3 text-sm text-[rgb(var(--n-text-0))]',
                            'focus:outline-none focus:ring-2 focus:ring-[rgb(var(--n-accent))]/20 focus:border-[rgb(var(--n-accent))]/50'
                        )}
                    >
                        <option value="">{t('common.all')} {t('nav.facilities')}</option>
                        {facilities.map((f: { id: string; name: string }) => (
                            <option key={f.id} value={f.id}>
                                {f.name}
                            </option>
                        ))}
                    </select>
                    <select
                        value={typeFilter}
                        onChange={(e) => setTypeFilter(e.target.value)}
                        className={cn(
                            'h-10 w-36 rounded-lg bg-[rgb(var(--n-panel-alt))] border border-[rgb(var(--n-border))]/50',
                            'px-3 text-sm text-[rgb(var(--n-text-0))]',
                            'focus:outline-none focus:ring-2 focus:ring-[rgb(var(--n-accent))]/20 focus:border-[rgb(var(--n-accent))]/50'
                        )}
                    >
                        <option value="">{t('common.all')} {t('common.types')}</option>
                        {Object.entries(SENSOR_TYPE_CONFIG).map(([type, config]) => (
                            <option key={type} value={type}>
                                {t(`sensors.types.${config.label}`)}
                            </option>
                        ))}
                    </select>
                    <select
                        value={statusFilter}
                        onChange={(e) => setStatusFilter(e.target.value)}
                        className={cn(
                            'h-10 w-36 rounded-lg bg-[rgb(var(--n-panel-alt))] border border-[rgb(var(--n-border))]/50',
                            'px-3 text-sm text-[rgb(var(--n-text-0))]',
                            'focus:outline-none focus:ring-2 focus:ring-[rgb(var(--n-accent))]/20 focus:border-[rgb(var(--n-accent))]/50'
                        )}
                    >
                        <option value="">{t('common.all')} {t('common.status')}</option>
                        {Object.entries(STATUS_CONFIG).map(([status, config]) => (
                            <option key={status} value={status}>
                                {t(`sensors.status.${config.label}`)}
                            </option>
                        ))}
                    </select>
                    <div className="flex items-center gap-1 bg-[rgb(var(--n-panel-alt))] rounded-lg p-1">
                        <button
                            onClick={() => setViewMode('grid')}
                            className={cn(
                                'p-2 rounded-md transition-colors',
                                viewMode === 'grid'
                                    ? 'bg-[rgb(var(--n-panel))] text-[rgb(var(--n-accent))]'
                                    : 'text-[rgb(var(--n-muted))] hover:text-[rgb(var(--n-text-0))]'
                            )}
                            title={t('common.gridView')}
                        >
                            <LayoutGrid className="w-4 h-4" />
                        </button>
                        <button
                            onClick={() => setViewMode('list')}
                            className={cn(
                                'p-2 rounded-md transition-colors',
                                viewMode === 'list'
                                    ? 'bg-[rgb(var(--n-panel))] text-[rgb(var(--n-accent))]'
                                    : 'text-[rgb(var(--n-muted))] hover:text-[rgb(var(--n-text-0))]'
                            )}
                            title={t('common.listView')}
                        >
                            <List className="w-4 h-4" />
                        </button>
                    </div>
                </div>
            </Card>

            {/* Sensors List */}
            {sensorsLoading ? (
                viewMode === 'grid' ? (
                    <CardSkeleton count={6} />
                ) : (
                    <Card variant="elevated">
                        <Skeleton variant="card" height="400px" />
                    </Card>
                )
            ) : sensorsError ? (
                <ErrorState
                    message={t('sensors.failedToLoad')}
                    onRetry={refetchSensors}
                />
            ) : filteredSensors.length === 0 ? (
                <Card variant="elevated" className="p-12 text-center">
                    <Activity className="w-12 h-12 mx-auto text-[rgb(var(--n-muted))]/40 mb-3" />
                    <p className="text-[rgb(var(--n-muted))]">
                        {searchQuery || facilityFilter || typeFilter || statusFilter
                            ? t('sensors.noMatchingSensors')
                            : t('sensors.noSensors')}
                    </p>
                    {(searchQuery || facilityFilter || typeFilter || statusFilter) && (
                        <Button
                            variant="outline"
                            size="sm"
                            className="mt-4"
                            onClick={() => {
                                setSearchQuery('');
                                setFacilityFilter('');
                                setTypeFilter('');
                                setStatusFilter('');
                            }}
                        >
                            {t('common.clearFilters')}
                        </Button>
                    )}
                </Card>
            ) : viewMode === 'grid' ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {filteredSensors.map((sensor, idx) => (
                        <SensorCard key={sensor.id} sensor={sensor} index={idx} />
                    ))}
                </div>
            ) : (
                <Card variant="elevated" className="overflow-hidden">
                    <div className="overflow-x-auto">
                        <table className="w-full">
                            <thead>
                                <tr className="border-b border-[rgb(var(--n-border))]/50 bg-[rgb(var(--n-panel-alt))]/50">
                                    <th className="text-left p-4 text-xs font-semibold text-[rgb(var(--n-muted))] uppercase">
                                        {t('sensors.sensor')}
                                    </th>
                                    <th className="text-left p-4 text-xs font-semibold text-[rgb(var(--n-muted))] uppercase">
                                        {t('nav.facilities')}
                                    </th>
                                    <th className="text-left p-4 text-xs font-semibold text-[rgb(var(--n-muted))] uppercase">
                                        {t('common.status')}
                                    </th>
                                    <th className="text-right p-4 text-xs font-semibold text-[rgb(var(--n-muted))] uppercase">
                                        {t('sensors.currentValue')}
                                    </th>
                                    <th className="text-left p-4 text-xs font-semibold text-[rgb(var(--n-muted))] uppercase">
                                        {t('common.lastUpdated')}
                                    </th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-[rgb(var(--n-border))]/30">
                                {filteredSensors.map((sensor) => (
                                    <SensorRow key={sensor.id} sensor={sensor} />
                                ))}
                            </tbody>
                        </table>
                    </div>
                </Card>
            )}
        </div>
    );
}

// Sensor Card Component
function SensorCard({ sensor, index }: { sensor: Sensor; index: number }) {
    const { t } = useTranslation();
    const typeConfig = SENSOR_TYPE_CONFIG[sensor.type];
    const statusConfig = STATUS_CONFIG[sensor.status];

    return (
        <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: index * 0.05, duration: 0.2 }}
        >
            <Link to={`/sensors/${sensor.id}`} className="block">
                <Card
                    variant="interactive"
                    className={cn(
                        'h-full',
                        sensor.status === 'CRITICAL' && 'border-l-4 border-l-[rgb(var(--n-crit))]',
                        sensor.status === 'WARNING' && 'border-l-4 border-l-[rgb(var(--n-warn))]',
                        sensor.status === 'ACTIVE' && 'border-l-4 border-l-[rgb(var(--n-ok))]'
                    )}
                >
                    <CardContent className="p-5">
                        <div className="flex items-start justify-between gap-3 mb-4">
                            <div className="flex items-center gap-3">
                                <div className={cn('p-2 rounded-lg bg-[rgb(var(--n-panel-alt))]', typeConfig.color)}>
                                    {typeConfig.icon}
                                </div>
                                <div>
                                    <h3 className="font-semibold text-[rgb(var(--n-text-0))] truncate">
                                        {sensor.name}
                                    </h3>
                                    <p className="text-xs text-[rgb(var(--n-muted))]">
                                        {sensor.partName}
                                    </p>
                                </div>
                            </div>
                            <Badge variant={statusConfig.variant}>
                                {t(`sensors.status.${statusConfig.label}`)}
                            </Badge>
                        </div>

                        <div className="flex items-center justify-between py-3 border-y border-[rgb(var(--n-border))]/30">
                            <div>
                                <p className="text-2xl font-bold font-mono text-[rgb(var(--n-text-0))]">
                                    {sensor.currentValue?.toFixed(1) ?? '--'}
                                    <span className="text-sm font-normal text-[rgb(var(--n-muted))] ml-1">
                                        {sensor.unit}
                                    </span>
                                </p>
                                <p className="text-xs text-[rgb(var(--n-muted))]">
                                    {t('sensors.currentValue')}
                                </p>
                            </div>
                            <div className="text-right">
                                <p className="text-sm font-medium text-[rgb(var(--n-text-0))]">
                                    {sensor.facilityName}
                                </p>
                                <p className="text-xs text-[rgb(var(--n-muted))]">
                                    {sensor.lastReadingAt
                                        ? new Date(sensor.lastReadingAt).toLocaleString()
                                        : t('common.noData')}
                                </p>
                            </div>
                        </div>

                        <div className="flex items-center justify-between mt-4">
                            <div className="flex items-center gap-1.5">
                                <Building2 className="w-3.5 h-3.5 text-[rgb(var(--n-muted))]" />
                                <span className="text-xs text-[rgb(var(--n-muted))]">
                                    {sensor.thresholds.length} {t('sensors.thresholds')}
                                </span>
                            </div>
                            <ChevronRight className="w-4 h-4 text-[rgb(var(--n-muted))]" />
                        </div>
                    </CardContent>
                </Card>
            </Link>
        </motion.div>
    );
}

// Sensor Row Component
function SensorRow({ sensor }: { sensor: Sensor }) {
    const { t } = useTranslation();
    const typeConfig = SENSOR_TYPE_CONFIG[sensor.type];
    const statusConfig = STATUS_CONFIG[sensor.status];

    return (
        <tr className="hover:bg-[rgb(var(--n-panel-alt))]/50 transition-colors">
            <td className="p-4">
                <div className="flex items-center gap-3">
                    <div className={cn('p-1.5 rounded', typeConfig.color)}>
                        {typeConfig.icon}
                    </div>
                    <div>
                        <p className="font-medium text-[rgb(var(--n-text-0))]">{sensor.name}</p>
                        <p className="text-xs text-[rgb(var(--n-muted))]">{sensor.partName}</p>
                    </div>
                </div>
            </td>
            <td className="p-4 text-sm text-[rgb(var(--n-text-1))]">{sensor.facilityName}</td>
            <td className="p-4">
                <Badge variant={statusConfig.variant}>
                    {t(`sensors.status.${statusConfig.label}`)}
                </Badge>
            </td>
            <td className="p-4 text-right">
                <span className="font-mono font-medium text-[rgb(var(--n-text-0))]">
                    {sensor.currentValue?.toFixed(1) ?? '--'}
                </span>
                <span className="text-xs text-[rgb(var(--n-muted))] ml-1">{sensor.unit}</span>
            </td>
            <td className="p-4 text-sm text-[rgb(var(--n-muted))]">
                {sensor.lastReadingAt
                    ? new Date(sensor.lastReadingAt).toLocaleString()
                    : t('common.noData')}
            </td>
        </tr>
    );
}

// Alert Item Component
function AlertItem({ alert }: { alert: SensorAlert }) {
    const { t } = useTranslation();

    return (
        <div className={cn(
            'flex items-center gap-3 p-3 rounded-lg',
            alert.type === 'CRITICAL'
                ? 'bg-[rgb(var(--n-crit))]/10'
                : 'bg-[rgb(var(--n-warn))]/10'
        )}>
            <AlertTriangle className={cn(
                'w-4 h-4 flex-shrink-0',
                alert.type === 'CRITICAL' ? 'text-[rgb(var(--n-crit))]' : 'text-[rgb(var(--n-warn))]'
            )} />
            <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-[rgb(var(--n-text-0))] truncate">
                    {alert.sensorName} - {alert.message}
                </p>
                <p className="text-xs text-[rgb(var(--n-muted))]">
                    {alert.facilityName} • {t('sensors.value')}: {alert.value.toFixed(1)} {t('sensors.threshold')}: {alert.threshold.toFixed(1)}
                </p>
            </div>
            <span className="text-xs text-[rgb(var(--n-muted))] flex-shrink-0">
                {new Date(alert.timestamp).toLocaleTimeString()}
            </span>
        </div>
    );
}
