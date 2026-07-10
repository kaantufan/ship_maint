/**
 * DemoDataSettings — Sector-parametric demo data seed/clear panel for ADMIN users.
 * Lets tenants load a realistic demo dataset (MARITIME or MANUFACTURING) to explore
 * the product, and wipe it out again before going live.
 */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { demoAPI } from '../services/api/demo';
import { useFacilityStore } from '../store/facilityStore';
import {
    Database,
    CircleNotch as Loader2,
    Trash,
    UploadSimple as Upload,
} from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import ConfirmDialog from './ConfirmDialog';

type DemoSector = 'MARITIME' | 'MANUFACTURING';

export default function DemoDataSettings() {
    const { t } = useTranslation();
    const queryClient = useQueryClient();
    const [sector, setSector] = useState<DemoSector>('MARITIME');
    const [showClearConfirm, setShowClearConfirm] = useState(false);

    const seedMutation = useMutation({
        mutationFn: (s: DemoSector) => demoAPI.seedDemoData(s),
        onSuccess: () => {
            toast.success(t('settings.demo.loadSuccess'));
            queryClient.invalidateQueries();
        },
        onError: (error: any) => {
            toast.error(error?.response?.data?.error || t('common.couldNotAdd', 'Could not add'));
        },
    });

    const clearMutation = useMutation({
        mutationFn: () => demoAPI.clearDemoData(),
        onSuccess: () => {
            useFacilityStore.getState().clearCurrentFacility();
            queryClient.invalidateQueries();
            toast.success(t('settings.demo.clearSuccess'));
            setShowClearConfirm(false);
        },
        onError: (error: any) => {
            toast.error(error?.response?.data?.error || t('common.couldNotDelete', 'Could not delete'));
        },
    });

    return (
        <div className="space-y-8">
            {/* Header */}
            <div>
                <h3 className="text-lg font-semibold text-n-text flex items-center gap-2">
                    <Database size={18} className="text-n-accent" />
                    {t('settings.demoData')}
                </h3>
            </div>

            <div className="card p-6 space-y-6">
                <div>
                    <label className="text-sm font-medium text-n-text-sub">
                        {t('settings.demo.sectorLabel')}
                    </label>
                    <select
                        value={sector}
                        onChange={(e) => setSector(e.target.value as DemoSector)}
                        className="input mt-1.5"
                        disabled={seedMutation.isPending}
                    >
                        <option value="MARITIME">{t('settings.demo.sectorMaritime')}</option>
                        <option value="MANUFACTURING">{t('settings.demo.sectorManufacturing')}</option>
                    </select>
                </div>

                <div className="flex flex-col sm:flex-row gap-3">
                    <button
                        onClick={() => seedMutation.mutate(sector)}
                        disabled={seedMutation.isPending}
                        className="btn-primary text-sm gap-1.5"
                    >
                        {seedMutation.isPending ? (
                            <Loader2 size={14} className="animate-spin" weight="fill" />
                        ) : (
                            <Upload size={14} />
                        )}
                        {t('settings.demo.load')}
                    </button>

                    <button
                        onClick={() => setShowClearConfirm(true)}
                        disabled={clearMutation.isPending}
                        className="btn-secondary text-sm gap-1.5 text-n-crit"
                    >
                        {clearMutation.isPending ? (
                            <Loader2 size={14} className="animate-spin" weight="fill" />
                        ) : (
                            <Trash size={14} />
                        )}
                        {t('settings.demo.clear')}
                    </button>
                </div>
            </div>

            {/* Clear Confirm Dialog */}
            <ConfirmDialog
                isOpen={showClearConfirm}
                onClose={() => setShowClearConfirm(false)}
                onConfirm={() => clearMutation.mutate()}
                title={t('settings.demo.clearConfirmTitle')}
                message={t('settings.demo.clearConfirmMessage')}
                confirmText={t('settings.demo.clear')}
                isDestructive
                isLoading={clearMutation.isPending}
            />
        </div>
    );
}
