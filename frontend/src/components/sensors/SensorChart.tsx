import { useRef, useState, useCallback } from 'react';
import {
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer,
    ReferenceLine,
    Area,
    ComposedChart,
    Brush,
    Line,
} from 'recharts';
import { format, parseISO } from 'date-fns';
import { DownloadSimple as Download, MagnifyingGlassPlus as ZoomIn, MagnifyingGlassMinus as ZoomOut, ArrowCounterClockwise as RotateCcw } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui/button';
import Skeleton from '../ui/Skeleton';
import { cn } from '../../lib/utils';
import type { SensorReading, SensorThreshold } from '../../types/sensors';

interface SensorChartProps {
    readings: SensorReading[];
    thresholds?: SensorThreshold[];
    unit: string;
    showThresholds?: boolean;
    height?: number;
    className?: string;
    multiSensor?: boolean;
    additionalSeries?: { name: string; data: SensorReading[]; color: string }[];
    loading?: boolean;
    error?: Error | null;
    onRetry?: () => void;
}

const COLORS = {
    primary: 'rgb(var(--n-accent))',
    warning: 'rgb(var(--n-warn))',
    critical: 'rgb(var(--n-crit))',
    ok: 'rgb(var(--n-ok))',
    muted: 'rgb(var(--n-muted))',
};

export function SensorChart({
    readings,
    thresholds,
    unit,
    showThresholds = true,
    height = 300,
    className,
    multiSensor = false,
    additionalSeries = [],
    loading,
    error,
    onRetry,
}: SensorChartProps) {
    const { t } = useTranslation();
    const chartRef = useRef<HTMLDivElement>(null);
    const [zoomDomain, setZoomDomain] = useState<[number, number] | null>(null);

    // Prepare chart data
    const prepareData = useCallback((data: SensorReading[]) => {
        return data
            .slice()
            .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime())
            .map((reading) => ({
                timestamp: reading.timestamp,
                value: reading.value,
                time: new Date(reading.timestamp).getTime(),
                formattedTime: format(parseISO(reading.timestamp), 'MMM d, HH:mm'),
            }));
    }, []);

    const chartData = prepareData(readings);

    // Get threshold values
    const warningThreshold = thresholds?.find((t) => t.type === 'WARNING');
    const criticalThreshold = thresholds?.find((t) => t.type === 'CRITICAL');

    // Calculate domain for zoom
    const timeDomain: [number, number] = chartData.length > 0
        ? [chartData[0].time, chartData[chartData.length - 1].time]
        : [0, 0];

    const currentDomain = zoomDomain || timeDomain;

    // Handle export
    const handleExport = () => {
        const csvContent = [
            ['Timestamp', 'Value', 'Unit'].join(','),
            ...readings.map((r) => [
                format(parseISO(r.timestamp), 'yyyy-MM-dd HH:mm:ss'),
                r.value,
                unit,
            ].join(',')),
        ].join('\n');

        const blob = new Blob([csvContent], { type: 'text/csv' });
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `sensor-data-${format(new Date(), 'yyyy-MM-dd')}.csv`;
        a.click();
        window.URL.revokeObjectURL(url);
    };

    // Zoom controls
    const handleZoomIn = () => {
        const range = currentDomain[1] - currentDomain[0];
        const newRange = range * 0.7;
        const center = (currentDomain[0] + currentDomain[1]) / 2;
        setZoomDomain([center - newRange / 2, center + newRange / 2]);
    };

    const handleZoomOut = () => {
        const range = currentDomain[1] - currentDomain[0];
        const newRange = range * 1.4;
        const center = (currentDomain[0] + currentDomain[1]) / 2;
        const newStart = Math.max(timeDomain[0], center - newRange / 2);
        const newEnd = Math.min(timeDomain[1], center + newRange / 2);
        setZoomDomain([newStart, newEnd]);
    };

    const handleReset = () => {
        setZoomDomain(null);
    };

    // Custom tooltip
    const CustomTooltip = ({ active, payload, label }: any) => {
        if (active && payload && payload.length) {
            return (
                <div className="bg-[rgb(var(--n-panel))] border border-[rgb(var(--n-border))]/50 rounded-lg p-3 shadow-lg">
                    <p className="text-xs text-[rgb(var(--n-muted))] mb-1">
                        {format(new Date(label), 'MMM d, yyyy HH:mm')}
                    </p>
                    {payload.map((entry: any, idx: number) => (
                        <p key={idx} className="text-sm font-semibold" style={{ color: entry.color }}>
                            {entry.name}: {entry.value.toFixed(2)} {unit}
                        </p>
                    ))}
                </div>
            );
        }
        return null;
    };

    if (loading) {
        return (
            <div className={cn('space-y-4', className)}>
                <Skeleton variant="card" height={`${height}px`} />
            </div>
        );
    }

    if (error) {
        return (
            <div className={cn('flex flex-col items-center justify-center py-8', className)}>
                <p className="text-sm text-[rgb(var(--n-crit))] mb-2">{t('sensors.chartError')}</p>
                {onRetry && (
                    <Button variant="outline" size="sm" onClick={onRetry}>
                        {t('common.retry')}
                    </Button>
                )}
            </div>
        );
    }

    if (chartData.length === 0) {
        return (
            <div className={cn('flex flex-col items-center justify-center py-8', className)}>
                <p className="text-sm text-[rgb(var(--n-muted))]">{t('sensors.noReadings')}</p>
            </div>
        );
    }

    return (
        <div className={cn('space-y-3', className)} ref={chartRef}>
            {/* Toolbar */}
            <div className="flex items-center justify-between">
                <div className="flex items-center gap-1">
                    <Button
                        variant="ghost"
                        size="icon"
                        onClick={handleZoomIn}
                        title={t('sensors.zoomIn')}
                    >
                        <ZoomIn className="w-4 h-4" />
                    </Button>
                    <Button
                        variant="ghost"
                        size="icon"
                        onClick={handleZoomOut}
                        title={t('sensors.zoomOut')}
                    >
                        <ZoomOut className="w-4 h-4" />
                    </Button>
                    <Button
                        variant="ghost"
                        size="icon"
                        onClick={handleReset}
                        title={t('sensors.resetZoom')}
                    >
                        <RotateCcw className="w-4 h-4" />
                    </Button>
                </div>
                <Button
                    variant="outline"
                    size="sm"
                    onClick={handleExport}
                    leftIcon={<Download className="w-4 h-4" />}
                >
                    {t('common.export')}
                </Button>
            </div>

            {/* Chart */}
            <div style={{ height }}>
                <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={chartData} margin={{ top: 5, right: 20, bottom: 5, left: 0 }}>
                        <CartesianGrid
                            strokeDasharray="3 3"
                            stroke="rgb(var(--n-border))"
                            opacity={0.5}
                        />
                        <XAxis
                            dataKey="time"
                            type="number"
                            domain={currentDomain}
                            tickFormatter={(value) => format(new Date(value), 'MMM d')}
                            stroke="rgb(var(--n-muted))"
                            tick={{ fill: 'rgb(var(--n-muted))', fontSize: 12 }}
                        />
                        <YAxis
                            stroke="rgb(var(--n-muted))"
                            tick={{ fill: 'rgb(var(--n-muted))', fontSize: 12 }}
                            label={{ value: unit, angle: -90, position: 'insideLeft', fill: 'rgb(var(--n-muted))' }}
                        />
                        <Tooltip content={<CustomTooltip />} />

                        {/* Threshold lines */}
                        {showThresholds && warningThreshold?.maxValue !== null && (
                            <ReferenceLine
                                y={warningThreshold!.maxValue!}
                                stroke={COLORS.warning}
                                strokeDasharray="5 5"
                                label={{
                                    value: t('sensors.warningThreshold'),
                                    fill: COLORS.warning,
                                    fontSize: 12,
                                    position: 'right',
                                }}
                            />
                        )}
                        {showThresholds && criticalThreshold?.maxValue !== null && (
                            <ReferenceLine
                                y={criticalThreshold!.maxValue!}
                                stroke={COLORS.critical}
                                strokeDasharray="5 5"
                                label={{
                                    value: t('sensors.criticalThreshold'),
                                    fill: COLORS.critical,
                                    fontSize: 12,
                                    position: 'right',
                                }}
                            />
                        )}
                        {showThresholds && warningThreshold?.minValue !== null && (
                            <ReferenceLine
                                y={warningThreshold!.minValue!}
                                stroke={COLORS.warning}
                                strokeDasharray="5 5"
                                label={{
                                    value: t('sensors.warningThreshold'),
                                    fill: COLORS.warning,
                                    fontSize: 12,
                                    position: 'right',
                                }}
                            />
                        )}
                        {showThresholds && criticalThreshold?.minValue !== null && (
                            <ReferenceLine
                                y={criticalThreshold!.minValue!}
                                stroke={COLORS.critical}
                                strokeDasharray="5 5"
                                label={{
                                    value: t('sensors.criticalThreshold'),
                                    fill: COLORS.critical,
                                    fontSize: 12,
                                    position: 'right',
                                }}
                            />
                        )}

                        {/* Main data line */}
                        <Area
                            type="monotone"
                            dataKey="value"
                            name={t('sensors.reading')}
                            stroke={COLORS.primary}
                            strokeWidth={2}
                            fill={`url(#gradient-${readings[0]?.sensorId || 'main'})`}
                            dot={false}
                            activeDot={{ r: 4, strokeWidth: 0 }}
                        />

                        {/* Additional series for multi-sensor */}
                        {multiSensor && additionalSeries.map((series, idx) => {
                            const seriesData = prepareData(series.data).map((d) => ({
                                ...d,
                                [`value_${idx}`]: d.value,
                            }));
                            return (
                                <Line
                                    key={idx}
                                    type="monotone"
                                    data={seriesData}
                                    dataKey={`value_${idx}`}
                                    name={series.name}
                                    stroke={series.color}
                                    strokeWidth={2}
                                    dot={false}
                                    connectNulls
                                />
                            );
                        })}

                        {/* Gradient definition */}
                        <defs>
                            <linearGradient id={`gradient-${readings[0]?.sensorId || 'main'}`} x1="0" y1="0" x2="0" y2="1">
                                <stop offset="5%" stopColor={COLORS.primary} stopOpacity={0.3} />
                                <stop offset="95%" stopColor={COLORS.primary} stopOpacity={0} />
                            </linearGradient>
                        </defs>

                        {/* Brush for range selection */}
                        <Brush
                            dataKey="formattedTime"
                            height={30}
                            stroke="rgb(var(--n-accent))"
                            fill="rgb(var(--n-panel-alt))"
                            onChange={(range: any) => {
                                if (range) {
                                    setZoomDomain([range.startIndex, range.endIndex]);
                                }
                            }}
                        />
                    </ComposedChart>
                </ResponsiveContainer>
            </div>
        </div>
    );
}
