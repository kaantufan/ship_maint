import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { devicesAPI } from '../services/api';
import {
    Desktop as Monitor,
    DeviceMobile as Smartphone,
    DeviceTablet as Tablet,
    Trash as Trash2,
    CircleNotch as Loader2,
    Shield,
    MapPin,
    Clock
} from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import ConfirmDialog from '../components/ConfirmDialog';
import i18n from 'i18next';

interface DeviceSession {
    id: string;
    deviceName: string;
    deviceType: string;
    browser: string | null;
    os: string | null;
    ipAddress: string;
    lastIpAddress: string;
    lastActiveAt: string;
    createdAt: string;
    isCurrent: boolean;
}

const deviceIcon = (type: string) => {
    switch (type) {
        case 'mobile': return Smartphone;
        case 'tablet': return Tablet;
        default: return Monitor;
    }
};

function timeAgo(dateStr: string, t: (key: string, options?: Record<string, unknown>) => string): string {
    const diff = Date.now() - new Date(dateStr).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return t('workOrders_comments_justNow');
    if (mins < 60) return t('common_time_minutesAgo', { count: mins });
    const hours = Math.floor(mins / 60);
    if (hours < 24) return t('workOrders_comments_hoursAgo', { count: hours });
    const days = Math.floor(hours / 24);
    if (days < 30) return t('workOrders_comments_daysAgo', { count: days });
    return new Date(dateStr).toLocaleDateString(i18n.language, { month: 'short', day: 'numeric' });
}

export default function DeviceManagement() {
    const { t } = useTranslation();
    const queryClient = useQueryClient();
    const [removeId, setRemoveId] = useState<string | null>(null);

    const { data, isLoading } = useQuery({
        queryKey: ['devices'],
        queryFn: () => devicesAPI.list()
    });

    const removeMutation = useMutation({
        mutationFn: (id: string) => devicesAPI.forceRemove(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['devices'] });
            toast.success(t('devices.removed'));
            setRemoveId(null);
        },
        onError: (err: any) => toast.error(err.response?.data?.error || t('devices.removeFailed'))
    });

    const devices: DeviceSession[] = data?.data || [];

    return (
        <div className="space-y-6">
            <div>
                <div className="flex items-center gap-2">
                    <h1 className="page-title">{t('devices.title')}</h1>
                </div>
                <p className="page-subtitle">{t('devices.subtitle')}</p>
            </div>

            {/* Info card */}
            <div className="bg-n-panel-alt border border-n-border rounded-lg p-4 flex items-start gap-3">
                <Shield size={18} className="text-n-muted mt-0.5 flex-shrink-0" />
                <div>
                    <p className="text-sm font-medium text-n-text-sub">{t('devices.sessionSecurity')}</p>
                    <p className="text-xs text-n-muted mt-0.5">
                        {t('devices.sessionSecurityDesc')}
                    </p>
                </div>
            </div>

            {/* Device list */}
            {isLoading ? (
                <div className="flex items-center justify-center py-16">
                    <Loader2 className="w-6 h-6 animate-spin text-n-muted" />
                </div>
            ) : devices.length === 0 ? (
                <div className="card flex flex-col items-center py-16">
                    <div className="p-4 rounded-lg bg-n-panel-alt mb-4">
                        <Monitor size={32} className="text-n-muted/40" />
                    </div>
                    <p className="text-base font-semibold text-n-text">{t('devices.noDevices')}</p>
                    <p className="text-sm text-n-muted mt-1">{t('devices.emptyHint')}</p>
                </div>
            ) : (
                <div className="space-y-3">
                    {devices.map((device) => {
                        const Icon = deviceIcon(device.deviceType);
                        return (
                            <div key={device.id} className={`card flex items-center gap-4 ${device.isCurrent ? 'ring-2 ring-n-accent/30' : ''}`}>
                                <div className={`w-11 h-11 rounded-lg flex items-center justify-center ${device.isCurrent ? 'bg-n-panel-alt' : 'bg-n-panel-alt'}`}>
                                    <Icon size={20} className={device.isCurrent ? 'text-n-accent' : 'text-n-muted'} />
                                </div>

                                <div className="flex-1 min-w-0">
                                    <div className="flex items-center gap-2">
                                        <h3 className="font-medium text-n-text text-sm truncate">
                                            {device.deviceName}
                                        </h3>
                                        {device.isCurrent && (
                                            <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-n-panel-alt text-n-muted rounded">
                                                {t('devices.currentDevice')}
                                            </span>
                                        )}
                                    </div>
                                    <div className="flex items-center gap-3 mt-1 text-xs text-n-muted">
                                        <span className="flex items-center gap-1">
                                            <MapPin size={12} /> {device.lastIpAddress || device.ipAddress}
                                        </span>
                                        <span className="flex items-center gap-1">
                                            <Clock size={12} /> {timeAgo(device.lastActiveAt, t)}
                                        </span>
                                    </div>
                                </div>

                                {!device.isCurrent && (
                                    <button
                                        onClick={() => setRemoveId(device.id)}
                                        className="p-2 text-n-muted hover:text-n-crit transition-colors duration-200"
                                        title={t('devices.removeDevice')}
                                    >
                                        <Trash2 size={16} />
                                    </button>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}

            <ConfirmDialog
                isOpen={!!removeId}
                onClose={() => setRemoveId(null)}
                onConfirm={() => removeId && removeMutation.mutate(removeId)}
                title={t('devices.revokeSession')}
                message={t('devices.revokeConfirm')}
                confirmText={t('common.delete')}
                isDestructive
            />
        </div>
    );
}
