import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { formatDistanceToNow } from 'date-fns';
import { DeviceMobile, Trash } from '@phosphor-icons/react';
import { adminSecurityAPI, type AdminTrustedDeviceRecord } from '../../services/adminApi';
import { getDateLocale } from '../../lib/dateLocale';
import { Button } from '../ui/button';

interface Props {
    devices: AdminTrustedDeviceRecord[];
    onRevoked: () => Promise<void> | void;
}

function relativeTime(value: string) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : formatDistanceToNow(date, { addSuffix: true, locale: getDateLocale() });
}

export default function AdminTrustedDevices({ devices, onRevoked }: Props) {
    const { t } = useTranslation();
    const revoke = useMutation({
        mutationFn: (id: string) => adminSecurityAPI.revokeTrustedDevice(id),
        onSuccess: async () => onRevoked(),
    });
    return (
        <section className="card overflow-hidden">
            <div className="border-b border-n-border px-5 py-4">
                <h2 className="text-sm font-semibold text-n-text">{t('admin.security.trustedDevices.title')}</h2>
                <p className="mt-1 text-xs text-n-muted">{t('admin.security.trustedDevices.description')}</p>
            </div>
            {!devices.length ? <p className="px-5 py-6 text-sm text-n-muted">{t('admin.security.trustedDevices.empty')}</p> : (
                <div className="divide-y divide-n-border">
                    {devices.map((device) => (
                        <div key={device.id} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
                            <div className="flex items-start gap-3">
                                <DeviceMobile size={20} className="mt-0.5 text-n-accent" aria-hidden="true" />
                                <div>
                                    <p className="text-sm font-semibold text-n-text">{device.userAgent || t('admin.security.trustedDevices.unknown')}</p>
                                    <p className="mt-1 text-xs text-n-muted">{t('admin.security.trustedDevices.lastUsed', { time: relativeTime(device.lastUsedAt) })}</p>
                                    <p className="mt-1 text-xs text-n-muted">{t('admin.security.trustedDevices.expires', { time: relativeTime(device.expiresAt) })}</p>
                                </div>
                            </div>
                            <Button variant="ghost" className="text-n-crit" loading={revoke.isPending && revoke.variables === device.id} onClick={() => revoke.mutate(device.id)} leftIcon={<Trash size={16} aria-hidden="true" />}>
                                {t('admin.security.trustedDevices.revoke')}
                            </Button>
                        </div>
                    ))}
                </div>
            )}
        </section>
    );
}
