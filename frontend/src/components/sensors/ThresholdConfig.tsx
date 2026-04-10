import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import {
    Bell,
    FloppyDisk as Save,
    Warning as AlertTriangle,
    WarningCircle as AlertCircle,
    Plus,
} from '@phosphor-icons/react';
import { Button } from '../ui/button';
import { Input, Label } from '../ui/input';
import { Switch } from '../ui/switch';
import { Card, CardHeader, CardContent } from '../ui/card';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogFooter,
} from '../ui/dialog';
import { cn } from '../../lib/utils';
import type { SensorThreshold, ThresholdType } from '../../types/sensors';

interface ThresholdConfigProps {
    sensorId: string;
    thresholds: SensorThreshold[];
    unit: string;
    onSave: (thresholds: SensorThreshold[]) => void;
    onLoadProfile?: (profileId: string) => void;
    onSaveProfile?: (name: string, thresholds: SensorThreshold[]) => void;
    savedProfiles?: { id: string; name: string }[];
    loading?: boolean;
    className?: string;
}

interface ThresholdEditorProps {
    type: ThresholdType;
    threshold: SensorThreshold | undefined;
    unit: string;
    onChange: (threshold: Partial<SensorThreshold>) => void;
    color: string;
}

function ThresholdEditor({ type, threshold, unit, onChange, color }: ThresholdEditorProps) {
    const { t } = useTranslation();
    const [minValue, setMinValue] = useState<number | null>(threshold?.minValue ?? null);
    const [maxValue, setMaxValue] = useState<number | null>(threshold?.maxValue ?? null);
    const [enabled, setEnabled] = useState(threshold?.enabled ?? true);

    useEffect(() => {
        setMinValue(threshold?.minValue ?? null);
        setMaxValue(threshold?.maxValue ?? null);
        setEnabled(threshold?.enabled ?? true);
    }, [threshold]);

    const handleMinChange = (value: number | null) => {
        setMinValue(value);
        onChange({ type, minValue: value, maxValue, enabled });
    };

    const handleMaxChange = (value: number | null) => {
        setMaxValue(value);
        onChange({ type, minValue, maxValue: value, enabled });
    };

    const handleToggle = (checked: boolean) => {
        setEnabled(checked);
        onChange({ type, minValue, maxValue, enabled: checked });
    };

    const Icon = type === 'WARNING' ? AlertTriangle : AlertCircle;

    return (
        <div className="space-y-4 p-4 rounded-lg border" style={{ borderColor: `${color}30` }}>
            <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                    <div className="p-1.5 rounded-md" style={{ backgroundColor: `${color}20` }}>
                        <Icon className="w-4 h-4" style={{ color }} />
                    </div>
                    <div>
                        <h4 className="text-sm font-semibold text-[rgb(var(--n-text-0))]">
                            {type === 'WARNING' ? t('sensors.warningThreshold') : t('sensors.criticalThreshold')}
                        </h4>
                        <p className="text-xs text-[rgb(var(--n-muted))]">
                            {t(type === 'WARNING' ? 'sensors.warningDesc' : 'sensors.criticalDesc')}
                        </p>
                    </div>
                </div>
                <Switch checked={enabled} onCheckedChange={handleToggle} />
            </div>

            {enabled && (
                <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    className="space-y-3"
                >
                    <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1.5">
                            <Label className="text-xs">{t('sensors.minValue')}</Label>
                            <Input
                                type="number"
                                step="any"
                                value={minValue ?? ''}
                                onChange={(e) => handleMinChange(e.target.value ? parseFloat(e.target.value) : null)}
                                placeholder={t('sensors.noLimit')}
                            />
                        </div>
                        <div className="space-y-1.5">
                            <Label className="text-xs">{t('sensors.maxValue')}</Label>
                            <Input
                                type="number"
                                step="any"
                                value={maxValue ?? ''}
                                onChange={(e) => handleMaxChange(e.target.value ? parseFloat(e.target.value) : null)}
                                placeholder={t('sensors.noLimit')}
                            />
                        </div>
                    </div>

                    {/* Visual Threshold Bar */}
                    <div className="relative h-8 bg-[rgb(var(--n-panel-alt))] rounded-lg overflow-hidden">
                        {minValue !== null && (
                            <div
                                className="absolute top-0 bottom-0 left-0"
                                style={{
                                    width: '30%',
                                    background: `linear-gradient(90deg, ${color}40 0%, ${color}20 100%)`,
                                }}
                            >
                                <span className="absolute bottom-0 left-1 text-[9px] font-medium" style={{ color }}>
                                    {minValue}
                                </span>
                            </div>
                        )}
                        <div className="absolute inset-0 flex items-center justify-center">
                            <span className="text-xs text-[rgb(var(--n-muted))]">{unit}</span>
                        </div>
                        {maxValue !== null && (
                            <div
                                className="absolute top-0 bottom-0 right-0"
                                style={{
                                    width: '30%',
                                    background: `linear-gradient(90deg, ${color}20 0%, ${color}40 100%)`,
                                }}
                            >
                                <span className="absolute bottom-0 right-1 text-[9px] font-medium" style={{ color }}>
                                    {maxValue}
                                </span>
                            </div>
                        )}
                    </div>
                </motion.div>
            )}
        </div>
    );
}

export function ThresholdConfig({
    sensorId,
    thresholds: initialThresholds,
    unit,
    onSave,
    onLoadProfile,
    onSaveProfile,
    savedProfiles = [],
    loading,
    className,
}: ThresholdConfigProps) {
    const { t } = useTranslation();
    const [thresholds, setThresholds] = useState<SensorThreshold[]>(initialThresholds);
    const [notificationPrefs, setNotificationPrefs] = useState({
        email: true,
        push: true,
        sms: false,
    });
    const [saveProfileDialogOpen, setSaveProfileDialogOpen] = useState(false);
    const [profileName, setProfileName] = useState('');

    useEffect(() => {
        setThresholds(initialThresholds);
    }, [initialThresholds]);

    const handleThresholdChange = (type: ThresholdType, updates: Partial<SensorThreshold>) => {
        setThresholds((prev) => {
            const existing = prev.find((t) => t.type === type);
            if (existing) {
                return prev.map((t) => (t.type === type ? { ...t, ...updates } : t));
            }
            return [...prev, { id: '', sensorId, type, minValue: null, maxValue: null, enabled: true, ...updates } as SensorThreshold];
        });
    };

    const handleSave = () => {
        onSave(thresholds);
    };

    const handleSaveProfile = () => {
        if (profileName.trim() && onSaveProfile) {
            onSaveProfile(profileName.trim(), thresholds);
            setProfileName('');
            setSaveProfileDialogOpen(false);
        }
    };

    const warningThreshold = thresholds.find((t) => t.type === 'WARNING');
    const criticalThreshold = thresholds.find((t) => t.type === 'CRITICAL');

    return (
        <Card variant="elevated" className={cn('max-w-2xl', className)}>
            <CardHeader
                title={t('sensors.thresholdConfig')}
                description={t('sensors.thresholdConfigDesc')}
                icon={<Bell className="w-5 h-5" />}
            />
            <CardContent className="space-y-6">
                {/* Threshold Editors */}
                <div className="space-y-4">
                    <ThresholdEditor
                        type="WARNING"
                        threshold={warningThreshold}
                        unit={unit}
                        onChange={(updates) => handleThresholdChange('WARNING', updates)}
                        color="rgb(var(--n-warn))"
                    />
                    <ThresholdEditor
                        type="CRITICAL"
                        threshold={criticalThreshold}
                        unit={unit}
                        onChange={(updates) => handleThresholdChange('CRITICAL', updates)}
                        color="rgb(var(--n-crit))"
                    />
                </div>

                {/* Notification Preferences */}
                <div className="space-y-3 p-4 rounded-lg bg-[rgb(var(--n-panel-alt))]/30">
                    <h4 className="text-sm font-semibold text-[rgb(var(--n-text-0))]">
                        {t('sensors.notifications')}
                    </h4>
                    <div className="space-y-2">
                        {[
                            { key: 'email', label: t('sensors.emailNotifications') },
                            { key: 'push', label: t('sensors.pushNotifications') },
                            { key: 'sms', label: t('sensors.smsNotifications') },
                        ].map(({ key, label }) => (
                            <div key={key} className="flex items-center justify-between">
                                <span className="text-sm text-[rgb(var(--n-text-1))]">{label}</span>
                                <Switch
                                    checked={notificationPrefs[key as keyof typeof notificationPrefs]}
                                    onCheckedChange={(checked) =>
                                        setNotificationPrefs((prev) => ({ ...prev, [key]: checked }))
                                    }
                                />
                            </div>
                        ))}
                    </div>
                </div>

                {/* Saved Profiles */}
                {savedProfiles.length > 0 && onLoadProfile && (
                    <div className="space-y-3">
                        <h4 className="text-sm font-semibold text-[rgb(var(--n-text-0))]">
                            {t('sensors.savedProfiles')}
                        </h4>
                        <div className="flex flex-wrap gap-2">
                            {savedProfiles.map((profile) => (
                                <button
                                    key={profile.id}
                                    onClick={() => onLoadProfile(profile.id)}
                                    className="px-3 py-1.5 text-xs font-medium rounded-lg border border-[rgb(var(--n-border))]/50 hover:border-[rgb(var(--n-accent))]/50 hover:bg-[rgb(var(--n-accent))]/5 transition-colors"
                                >
                                    {profile.name}
                                </button>
                            ))}
                        </div>
                    </div>
                )}

                {/* Actions */}
                <div className="flex items-center justify-between pt-4 border-t border-[rgb(var(--n-border))]/30">
                    <div className="flex items-center gap-2">
                        {onSaveProfile && (
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => setSaveProfileDialogOpen(true)}
                                leftIcon={<Plus className="w-4 h-4" />}
                            >
                                {t('sensors.saveProfile')}
                            </Button>
                        )}
                    </div>
                    <Button
                        variant="default"
                        onClick={handleSave}
                        loading={loading}
                        leftIcon={<Save className="w-4 h-4" />}
                    >
                        {t('common.save')}
                    </Button>
                </div>
            </CardContent>

            {/* Save Profile Dialog */}
            <Dialog open={saveProfileDialogOpen} onOpenChange={setSaveProfileDialogOpen}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{t('sensors.saveAsProfile')}</DialogTitle>
                    </DialogHeader>
                    <div className="py-4">
                        <Label>{t('sensors.profileName')}</Label>
                        <Input
                            value={profileName}
                            onChange={(e) => setProfileName(e.target.value)}
                            placeholder={t('sensors.profileNamePlaceholder')}
                        />
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setSaveProfileDialogOpen(false)}>
                            {t('common.cancel')}
                        </Button>
                        <Button onClick={handleSaveProfile} disabled={!profileName.trim()}>
                            {t('common.save')}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </Card>
    );
}
