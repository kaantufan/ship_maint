/**
 * DemoDataSettings — Sector-parametric demo data seed/clear panel for ADMIN users.
 * Lets tenants load a realistic demo dataset (MARITIME or MANUFACTURING) to explore
 * the product, and wipe it out again before going live.
 */
import { type FormEvent, useState } from 'react';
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
import Modal from './Modal';

type DemoSector = 'MARITIME' | 'MANUFACTURING';

export default function DemoDataSettings() {
    const { t } = useTranslation();
    const queryClient = useQueryClient();
    const [sector, setSector] = useState<DemoSector>('MARITIME');
    const [showClearConfirm, setShowClearConfirm] = useState(false);
    const [currentPassword, setCurrentPassword] = useState('');
    const [passwordError, setPasswordError] = useState('');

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

    const closeClearConfirm = () => {
        setShowClearConfirm(false);
        setCurrentPassword('');
        setPasswordError('');
    };

    const clearMutation = useMutation({
        mutationFn: (password: string) => demoAPI.clearDemoData(password),
        onSuccess: () => {
            useFacilityStore.getState().clearCurrentFacility();
            queryClient.invalidateQueries();
            toast.success(t('settings.demo.clearSuccess'));
            closeClearConfirm();
        },
        onError: (error: any) => {
            // Keep the dialog open so a mistyped password can be retried;
            // never keep the password itself around after a failure.
            setCurrentPassword('');
            toast.error(error?.response?.data?.error || t('common.couldNotDelete', 'Could not delete'));
        },
    });

    const handleClearSubmit = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (clearMutation.isPending) return;
        if (!currentPassword) {
            setPasswordError(t('account.currentPasswordRequired'));
            return;
        }
        setPasswordError('');
        clearMutation.mutate(currentPassword);
    };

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

            {/* Clear Confirm Dialog — requires the admin's current password */}
            <Modal
                isOpen={showClearConfirm}
                onClose={() => { if (!clearMutation.isPending) closeClearConfirm(); }}
                title={t('settings.demo.clearConfirmTitle')}
                size="sm"
                descriptionId="demo-clear-description"
            >
                <form onSubmit={handleClearSubmit} noValidate className="space-y-4">
                    <p id="demo-clear-description" className="text-n-text-sub">
                        {t('settings.demo.clearConfirmMessage')}
                    </p>
                    <div className="text-start">
                        <label htmlFor="demo-clear-current-password" className="label">
                            {t('account.currentPassword')}
                        </label>
                        <input
                            id="demo-clear-current-password"
                            type="password"
                            value={currentPassword}
                            onChange={(event) => {
                                setCurrentPassword(event.target.value);
                                setPasswordError('');
                            }}
                            autoComplete="current-password"
                            placeholder={t('account.currentPasswordPlaceholder')}
                            disabled={clearMutation.isPending}
                            aria-invalid={Boolean(passwordError)}
                            aria-describedby={passwordError ? 'demo-clear-password-error' : undefined}
                            className="input"
                        />
                        {passwordError && (
                            <p id="demo-clear-password-error" role="alert" className="text-sm text-n-crit mt-1">
                                {passwordError}
                            </p>
                        )}
                    </div>
                    <div className="flex justify-center gap-3">
                        <button
                            type="button"
                            onClick={closeClearConfirm}
                            disabled={clearMutation.isPending}
                            className="btn-secondary"
                        >
                            {t('common.cancel')}
                        </button>
                        <button
                            type="submit"
                            disabled={clearMutation.isPending}
                            className="min-h-11 px-4 py-2 rounded-lg font-medium text-[rgb(var(--n-on-crit))] transition-colors duration-200 bg-n-crit hover:brightness-90"
                        >
                            {clearMutation.isPending ? (
                                <>
                                    <Loader2 className="w-4 h-4 mr-2 animate-spin inline" />
                                    {t('common.processing')}
                                </>
                            ) : (
                                t('settings.demo.clear')
                            )}
                        </button>
                    </div>
                </form>
            </Modal>
        </div>
    );
}
