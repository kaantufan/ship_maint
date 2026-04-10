import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { motion, AnimatePresence } from 'framer-motion';
import {
    Play,
    Square,
    Pulse as Activity,
    TrendDown as TrendingDown,
    Warning as AlertTriangle,
    Lightning as Zap,
    ArrowsClockwise as RefreshCw,
    FloppyDisk as Save,
} from '@phosphor-icons/react';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Switch } from '../ui/switch';
import { Slider } from '../ui/slider';
import { Card, CardHeader, CardContent } from '../ui/card';
import { Label } from '../ui/input';
import { cn } from '../../lib/utils';
import type { SensorSimulationConfig, SensorSimulatorStatus } from '../../types/sensors';

interface SensorSimulatorProps {
    sensorId: string;
    status: SensorSimulatorStatus | null;
    config: SensorSimulationConfig | null;
    onStart: (config: SensorSimulationConfig) => void;
    onStop: () => void;
    onUpdateConfig: (config: Partial<SensorSimulationConfig>) => void;
    loading?: boolean;
    className?: string;
}

type ScenarioType = 'NORMAL' | 'DEGRADATION' | 'FAILURE' | 'SPIKE';

interface ScenarioConfig {
    type: ScenarioType;
    name: string;
    icon: React.ReactNode;
    description: string;
    color: string;
    defaultVariance: number;
    defaultInterval: number;
}

const SCENARIOS: ScenarioConfig[] = [
    {
        type: 'NORMAL',
        name: 'normalOperation',
        icon: <Activity className="w-5 h-5" />,
        description: 'normalOperationDesc',
        color: 'rgb(var(--n-ok))',
        defaultVariance: 5,
        defaultInterval: 5000,
    },
    {
        type: 'DEGRADATION',
        name: 'gradualDegradation',
        icon: <TrendingDown className="w-5 h-5" />,
        description: 'gradualDegradationDesc',
        color: 'rgb(var(--n-warn))',
        defaultVariance: 10,
        defaultInterval: 3000,
    },
    {
        type: 'FAILURE',
        name: 'imminentFailure',
        icon: <AlertTriangle className="w-5 h-5" />,
        description: 'imminentFailureDesc',
        color: 'rgb(var(--n-crit))',
        defaultVariance: 20,
        defaultInterval: 1000,
    },
    {
        type: 'SPIKE',
        name: 'randomSpikes',
        icon: <Zap className="w-5 h-5" />,
        description: 'randomSpikesDesc',
        color: 'rgb(var(--n-accent))',
        defaultVariance: 50,
        defaultInterval: 2000,
    },
];

export function SensorSimulator({
    sensorId,
    status,
    config,
    onStart,
    onStop,
    onUpdateConfig,
    loading,
    className,
}: SensorSimulatorProps) {
    const { t } = useTranslation();
    const [selectedScenario, setSelectedScenario] = useState<ScenarioType>('NORMAL');
    const [interval, setInterval] = useState(5000);
    const [variance, setVariance] = useState(5);
    const [autoStart, setAutoStart] = useState(false);
    const [showConfig, setShowConfig] = useState(false);

    // Update local state when config changes
    useEffect(() => {
        if (config) {
            setSelectedScenario(config.scenario);
            setInterval(config.interval);
            setVariance(config.variance);
        }
    }, [config]);

    const handleScenarioChange = (scenarioType: ScenarioType) => {
        const scenario = SCENARIOS.find((s) => s.type === scenarioType);
        if (scenario) {
            setSelectedScenario(scenarioType);
            setVariance(scenario.defaultVariance);
            setInterval(scenario.defaultInterval);
        }
    };

    const handleStart = () => {
        onStart({
            sensorId,
            scenario: selectedScenario,
            interval,
            variance,
            active: true,
        });
    };

    const handleStop = () => {
        onStop();
    };

    const handleUpdateConfig = () => {
        onUpdateConfig({
            scenario: selectedScenario,
            interval,
            variance,
        });
    };

    const formatDuration = (seconds: number): string => {
        const mins = Math.floor(seconds / 60);
        const secs = seconds % 60;
        return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    };

    const currentScenario = SCENARIOS.find((s) => s.type === selectedScenario);

    return (
        <Card variant="elevated" className={cn('max-w-lg', className)}>
            <CardHeader
                title={t('sensors.simulator')}
                description={t('sensors.simulatorDesc')}
                icon={<RefreshCw className={cn('w-5 h-5', status?.running && 'animate-spin')} />}
                action={
                    status?.running ? (
                        <Badge variant="success" dot>
                            {t('sensors.running')}
                        </Badge>
                    ) : (
                        <Badge variant="secondary">
                            {t('sensors.stopped')}
                        </Badge>
                    )
                }
            />
            <CardContent className="space-y-4">
                {/* Status Display */}
                {status && (
                    <div className={cn(
                        'p-4 rounded-xl border-2 transition-all',
                        status.running
                            ? 'border-[rgb(var(--n-accent))] bg-[rgb(var(--n-accent))]/5'
                            : 'border-[rgb(var(--n-border))]/30 bg-[rgb(var(--n-panel-alt))]/30'
                    )}>
                        <div className="grid grid-cols-3 gap-4 text-center">
                            <div>
                                <p className="text-2xl font-bold font-mono text-[rgb(var(--n-text-0))]">
                                    {formatDuration(status.elapsedTime)}
                                </p>
                                <p className="text-xs text-[rgb(var(--n-muted))]">{t('sensors.elapsedTime')}</p>
                            </div>
                            <div>
                                <p className="text-2xl font-bold font-mono text-[rgb(var(--n-accent))]">
                                    {status.readingsGenerated}
                                </p>
                                <p className="text-xs text-[rgb(var(--n-muted))]">{t('sensors.readings')}</p>
                            </div>
                            <div>
                                <p className="text-2xl font-bold text-[rgb(var(--n-text-0))]">
                                    {(interval / 1000).toFixed(1)}s
                                </p>
                                <p className="text-xs text-[rgb(var(--n-muted))]">{t('sensors.interval')}</p>
                            </div>
                        </div>
                    </div>
                )}

                {/* Scenario Selection */}
                <div className="space-y-3">
                    <h4 className="text-sm font-semibold text-[rgb(var(--n-text-0))]">
                        {t('sensors.selectScenario')}
                    </h4>
                    <div className="grid grid-cols-2 gap-2">
                        {SCENARIOS.map((scenario) => (
                            <button
                                key={scenario.type}
                                onClick={() => handleScenarioChange(scenario.type)}
                                disabled={status?.running}
                                className={cn(
                                    'flex flex-col items-center p-3 rounded-lg border-2 transition-all',
                                    selectedScenario === scenario.type
                                        ? 'border-[rgb(var(--n-accent))] bg-[rgb(var(--n-accent))]/10'
                                        : 'border-[rgb(var(--n-border))]/30 hover:border-[rgb(var(--n-accent))]/30',
                                    status?.running && 'opacity-50 cursor-not-allowed'
                                )}
                            >
                                <span style={{ color: scenario.color }}>{scenario.icon}</span>
                                <span className="text-xs font-medium text-[rgb(var(--n-text-0))] mt-1">
                                    {t(`sensors.scenarios.${scenario.name}`)}
                                </span>
                            </button>
                        ))}
                    </div>
                    {currentScenario && (
                        <p className="text-xs text-[rgb(var(--n-muted))]">
                            {t(`sensors.scenarios.${currentScenario.description}`)}
                        </p>
                    )}
                </div>

                {/* Configuration Toggle */}
                <div className="flex items-center justify-between">
                    <span className="text-sm text-[rgb(var(--n-text-1))]">{t('sensors.advancedConfig')}</span>
                    <Switch checked={showConfig} onCheckedChange={setShowConfig} />
                </div>

                {/* Advanced Configuration */}
                <AnimatePresence>
                    {showConfig && (
                        <motion.div
                            initial={{ opacity: 0, height: 0 }}
                            animate={{ opacity: 1, height: 'auto' }}
                            exit={{ opacity: 0, height: 0 }}
                            className="space-y-4 p-4 rounded-lg bg-[rgb(var(--n-panel-alt))]/30"
                        >
                            {/* Interval Slider */}
                            <div className="space-y-2">
                                <div className="flex items-center justify-between">
                                    <Label className="text-xs">{t('sensors.readingInterval')}</Label>
                                    <span className="text-xs font-medium text-[rgb(var(--n-accent))]">
                                        {(interval / 1000).toFixed(1)}s
                                    </span>
                                </div>
                                <Slider
                                    value={interval}
                                    onChange={(v) => setInterval(typeof v === 'number' ? v : v[0])}
                                    min={500}
                                    max={30000}
                                    step={500}
                                    disabled={status?.running}
                                />
                            </div>

                            {/* Variance Slider */}
                            <div className="space-y-2">
                                <div className="flex items-center justify-between">
                                    <Label className="text-xs">{t('sensors.dataVariance')}</Label>
                                    <span className="text-xs font-medium text-[rgb(var(--n-accent))]">
                                        {variance}%
                                    </span>
                                </div>
                                <Slider
                                    value={variance}
                                    onChange={(v) => setVariance(typeof v === 'number' ? v : v[0])}
                                    min={0}
                                    max={100}
                                    step={5}
                                    disabled={status?.running}
                                />
                            </div>

                            {/* Auto-start */}
                            <div className="flex items-center justify-between">
                                <span className="text-xs text-[rgb(var(--n-text-1))]">{t('sensors.autoStart')}</span>
                                <Switch
                                    checked={autoStart}
                                    onCheckedChange={setAutoStart}
                                    disabled={status?.running}
                                />
                            </div>

                            {status?.running && (
                                <Button
                                    variant="outline"
                                    size="sm"
                                    fullWidth
                                    onClick={handleUpdateConfig}
                                    leftIcon={<Save className="w-4 h-4" />}
                                >
                                    {t('sensors.applyChanges')}
                                </Button>
                            )}
                        </motion.div>
                    )}
                </AnimatePresence>

                {/* Control Buttons */}
                <div className="flex gap-2 pt-2">
                    {status?.running ? (
                        <Button
                            variant="destructive"
                            fullWidth
                            onClick={handleStop}
                            leftIcon={<Square className="w-4 h-4" />}
                        >
                            {t('sensors.stopSimulation')}
                        </Button>
                    ) : (
                        <Button
                            variant="default"
                            fullWidth
                            onClick={handleStart}
                            loading={loading}
                            leftIcon={<Play className="w-4 h-4" />}
                        >
                            {t('sensors.startSimulation')}
                        </Button>
                    )}
                </div>
            </CardContent>
        </Card>
    );
}
