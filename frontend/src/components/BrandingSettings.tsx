/**
 * BrandingSettings — Tenant identity configuration panel.
 * Allows ADMIN / SUPER_ADMIN users to customize identity branding:
 * logos, app title, favicon, login background, support contact.
 * (Color customization frozen in V7.6 — its CSS vars had zero consumers.)
 */
import { useState, useCallback, useRef, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useBranding, useBrandingMutations } from '../hooks/useBranding';
import { DEFAULT_BRANDING } from '../store/brandingStore';
import NerythLogo from './NerythLogo';
import {
    Palette,
    UploadSimple as Upload,
    Image,
    Trash,
    CircleNotch as Loader2,
    ArrowCounterClockwise as RotateCcw,
    Eye,
    FloppyDisk as Save,
    CheckCircle as CheckCircle2,
    TextT as Type,
    EnvelopeSimple as Mail,
    ArrowSquareOut as ExternalLink,
} from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import ConfirmDialog from './ConfirmDialog';

function FileUploader({
    label,
    description,
    currentUrl,
    onUpload,
    onDelete,
    isUploading,
    accept = 'image/png,image/jpeg,image/svg+xml,image/webp',
    maxSizeMB = 5,
}: {
    label: string;
    description: string;
    currentUrl: string | null;
    onUpload: (file: File) => void;
    onDelete?: () => void;
    isUploading: boolean;
    accept?: string;
    maxSizeMB?: number;
}) {
    const { t } = useTranslation();
    const inputRef = useRef<HTMLInputElement>(null);
    const [dragOver, setDragOver] = useState(false);

    const handleFile = useCallback((file: File) => {
        if (file.size > maxSizeMB * 1024 * 1024) {
            toast.error(t('settings_branding_fileTooLarge', { size: maxSizeMB }));
            return;
        }
        onUpload(file);
    }, [onUpload, maxSizeMB, t]);

    const handleDrop = useCallback((e: React.DragEvent) => {
        e.preventDefault();
        setDragOver(false);
        const file = e.dataTransfer.files[0];
        if (file) handleFile(file);
    }, [handleFile]);

    return (
        <div className="space-y-2">
            <label className="text-sm font-medium text-n-text-sub">{label}</label>
            <p className="text-xs text-n-muted">{description}</p>

            {currentUrl && (
                <div className="flex items-center gap-3 p-3 bg-n-panel-alt rounded-lg border border-n-border">
                    <img
                        src={currentUrl}
                        alt={label}
                        className="w-16 h-16 object-contain rounded-lg border border-n-border bg-n-panel"
                    />
                    <div className="flex-1 min-w-0">
                        <p className="text-sm text-n-text-sub flex items-center gap-1.5">
                            <CheckCircle2 size={14} className="text-n-ok" />
                            {t('settings_branding_uploaded')}
                        </p>
                    </div>
                    {onDelete && (
                        <button
                            type="button"
                            onClick={onDelete}
                            className="p-2 text-n-crit hover:text-n-crit hover:bg-n-crit/10 rounded-lg transition-all"
                            title={t('common.delete')}
                            aria-label={`${t('common.delete')} ${label}`}
                        >
                            <Trash size={16} />
                        </button>
                    )}
                </div>
            )}

            <div
                onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                onDragLeave={() => setDragOver(false)}
                onDrop={handleDrop}
                onClick={() => inputRef.current?.click()}
                onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        inputRef.current?.click();
                    }
                }}
                role="button"
                tabIndex={0}
                aria-label={`${label}: ${t('settings_branding_dropzone')}`}
                className={`
                    relative flex flex-col items-center justify-center p-6 rounded-lg border-2 border-dashed cursor-pointer transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-n-accent
                    ${dragOver
                        ? 'border-n-accent bg-n-accent/10'
                        : 'border-n-border hover:border-n-accent/50 hover:bg-n-panel-alt'
                    }
                `}
            >
                {isUploading ? (
                    <Loader2 size={24} className="animate-spin text-n-accent" weight="fill" />
                ) : (
                    <>
                        <Upload size={20} className="text-n-muted mb-2" />
                        <p className="text-sm text-n-muted">
                            {t('settings_branding_dropzone')}
                        </p>
                        <p className="text-xs text-n-muted mt-1">{t('settings_branding_fileHint', { size: maxSizeMB })}</p>
                    </>
                )}
                <input
                    ref={inputRef}
                    type="file"
                    accept={accept}
                    onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleFile(file);
                        e.target.value = '';
                    }}
                    className="hidden"
                />
            </div>
        </div>
    );
}

function BrandPreview({
    primaryColor,
    accentColor,
    appTitle,
    logoUrl,
}: {
    primaryColor: string;
    accentColor: string;
    appTitle: string;
    logoUrl: string | null;
}) {
    const { t } = useTranslation();
    return (
        <div className="space-y-2">
            <div className="flex items-center gap-2 text-sm font-medium text-n-text-sub">
                <Eye size={14} />
                {t('settings_branding_livePreview')}
            </div>
            <div className="rounded-lg overflow-hidden border border-n-border shadow-panel">
                {/* Top bar preview */}
                <div
                    className="h-14 flex items-center px-4 gap-3"
                    style={{ backgroundColor: '#09090b' }}
                >
                    <div
                        className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0"
                        style={{ backgroundColor: primaryColor }}
                    >
                        {logoUrl ? (
                            <img src={logoUrl} alt="Logo" className="w-5 h-5 object-contain" />
                        ) : (
                            <NerythLogo size={18} className="text-white" />
                        )}
                    </div>
                    <span className="text-sm font-semibold text-white">{appTitle}</span>
                </div>
                {/* Content preview */}
                <div className="p-4 bg-n-panel-alt space-y-3">
                    <div className="flex gap-2">
                        <div className="h-2 rounded-full w-20" style={{ backgroundColor: primaryColor }} />
                        <div className="h-2 rounded-full w-16" style={{ backgroundColor: accentColor }} />
                    </div>
                    <div className="flex gap-2">
                        <div
                            className="text-xs text-white px-3 py-1.5 rounded-lg font-medium"
                            style={{ backgroundColor: primaryColor }}
                        >
                            {t('settings_branding_primaryButton')}
                        </div>
                        <div
                            className="text-xs text-white px-3 py-1.5 rounded-lg font-medium"
                            style={{ backgroundColor: accentColor }}
                        >
                            {t('settings_branding_accentButton')}
                        </div>
                    </div>
                    <div className="flex gap-2 items-center">
                        <div className="w-3 h-3 rounded-full" style={{ backgroundColor: primaryColor }} />
                        <div className="h-1.5 bg-n-panel-alt rounded-full flex-1 border border-n-border" />
                    </div>
                    <div className="flex gap-2 items-center">
                        <div className="w-3 h-3 rounded-full" style={{ backgroundColor: accentColor }} />
                        <div className="h-1.5 bg-n-panel-alt rounded-full w-3/5 border border-n-border" />
                    </div>
                </div>
            </div>
        </div>
    );
}

export default function BrandingSettings() {
    const { t } = useTranslation();
    const { branding, isLoading } = useBranding();
    const {
        updateBranding,
        uploadLogo,
        uploadFavicon,
        uploadLoginBg,
        deleteLogo,
        resetAll,
    } = useBrandingMutations();

    const [localTitle, setLocalTitle] = useState(branding.appTitle);
    const [localSupportEmail, setLocalSupportEmail] = useState(branding.supportEmail || '');
    const [localSupportUrl, setLocalSupportUrl] = useState(branding.supportUrl || '');
    const [showResetConfirm, setShowResetConfirm] = useState(false);

    // Sync when branding loads
    useEffect(() => {
        setLocalTitle(branding.appTitle);
        setLocalSupportEmail(branding.supportEmail || '');
        setLocalSupportUrl(branding.supportUrl || '');
    }, [branding]);

    const hasChanges =
        localTitle !== branding.appTitle ||
        localSupportEmail !== (branding.supportEmail || '') ||
        localSupportUrl !== (branding.supportUrl || '');

    const allValid = localTitle.trim().length > 0;

    const handleSave = () => {
        if (!allValid) return;
        updateBranding.mutate(
            {
                appTitle: localTitle.trim(),
                supportEmail: localSupportEmail.trim() || null,
                supportUrl: localSupportUrl.trim() || null,
            },
            {
                onSuccess: () => toast.success(t('settings_branding_saved')),
                onError: () => toast.error(t('common.couldNotSave')),
            }
        );
    };

    const handleReset = () => {
        resetAll.mutate(undefined, {
            onSuccess: () => {
                toast.success(t('settings_branding_resetDone'));
                setShowResetConfirm(false);
            },
            onError: () => toast.error(t('common.couldNotUpdate')),
        });
    };

    if (isLoading) {
        return (
            <div className="flex items-center justify-center py-20">
                <Loader2 className="animate-spin text-n-accent" size={24} weight="fill" />
            </div>
        );
    }

    return (
        <div className="space-y-8">
            {/* Header */}
            <div className="flex items-center justify-between">
                <div>
                    <h3 className="text-lg font-semibold text-n-text flex items-center gap-2">
                        <Palette size={18} className="text-n-accent" />{t('settings.brandingTitle')}</h3>
                    <p className="text-sm text-n-muted mt-0.5">
                        {t('settings.brandingSubtitle')}
                    </p>
                </div>
                <div className="flex items-center gap-2">
                    <button
                        onClick={() => setShowResetConfirm(true)}
                        className="btn-secondary text-sm gap-1.5"
                        disabled={resetAll.isPending}
                    >
                        <RotateCcw size={14} />
                        {t('settings.reset')}
                    </button>
                    <button
                        onClick={handleSave}
                        disabled={!hasChanges || !allValid || updateBranding.isPending}
                        className="btn-primary text-sm gap-1.5"
                    >
                        {updateBranding.isPending ? (
                            <Loader2 size={14} className="animate-spin" weight="fill" />
                        ) : (
                            <Save size={14} />
                        )}
                        {t('common.save')}
                    </button>
                </div>
            </div>

            <div className="grid lg:grid-cols-3 gap-8">
                {/* Left column — Settings */}
                <div className="lg:col-span-2 space-y-8">
                    {/* App Title & Contact */}
                    <div className="card p-6 space-y-4">
                        <h4 className="text-sm font-semibold text-n-text flex items-center gap-2">
                            <Type size={16} className="text-n-accent" />
                            {t('settings_branding_appInfo')}
                        </h4>

                        <div>
                            <label className="text-sm font-medium text-n-text-sub">{t('settings_branding_appName')}</label>
                            <input
                                type="text"
                                value={localTitle}
                                onChange={(e) => setLocalTitle(e.target.value)}
                                className="input mt-1.5"
                                placeholder="Neryth"
                                maxLength={50}
                            />
                        </div>

                        <div className="grid sm:grid-cols-2 gap-4">
                            <div>
                                <label className="text-sm font-medium text-n-text-sub flex items-center gap-1.5">
                                    <Mail size={14} /> {t('settings_branding_supportEmail')}
                                </label>
                                <input
                                    type="email"
                                    value={localSupportEmail}
                                    onChange={(e) => setLocalSupportEmail(e.target.value)}
                                    className="input mt-1.5"
                                    placeholder={t('settings_branding_supportEmailPlaceholder')}
                                />
                            </div>
                            <div>
                                <label className="text-sm font-medium text-n-text-sub flex items-center gap-1.5">
                                    <ExternalLink size={14} /> {t('settings_branding_supportUrl')}
                                </label>
                                <input
                                    type="url"
                                    value={localSupportUrl}
                                    onChange={(e) => setLocalSupportUrl(e.target.value)}
                                    className="input mt-1.5"
                                    placeholder={t('settings_branding_supportUrlPlaceholder')}
                                />
                            </div>
                        </div>
                    </div>

                    {/* Logo & Assets */}
                    <div className="card p-6 space-y-6">
                        <h4 className="text-sm font-semibold text-n-text flex items-center gap-2">
                            <Image size={16} className="text-n-accent" />
                            {t('settings_branding_logoImages')}
                        </h4>

                        <div className="grid sm:grid-cols-2 gap-6">
                            <FileUploader
                                label={t('settings_branding_logoLabel')}
                                description={t('settings_branding_logoDesc')}
                                currentUrl={branding.logoUrl}
                                onUpload={(file) =>
                                    uploadLogo.mutate(file, {
                                        onSuccess: () => toast.success(t('settings_branding_logoUploaded')),
                                        onError: () => toast.error(t('settings_branding_uploadFailed')),
                                    })
                                }
                                onDelete={() =>
                                    deleteLogo.mutate(undefined, {
                                        onSuccess: () => toast.success(t('common.deleted')),
                                        onError: () => toast.error(t('common.couldNotDelete')),
                                    })
                                }
                                isUploading={uploadLogo.isPending}
                            />

                            <FileUploader
                                label={t('settings_branding_faviconLabel')}
                                description={t('settings_branding_faviconDesc')}
                                currentUrl={branding.faviconUrl}
                                onUpload={(file) =>
                                    uploadFavicon.mutate(file, {
                                        onSuccess: () => toast.success(t('settings_branding_faviconUploaded')),
                                        onError: () => toast.error(t('settings_branding_uploadFailed')),
                                    })
                                }
                                isUploading={uploadFavicon.isPending}
                            />
                        </div>

                        <FileUploader
                            label={t('settings_branding_loginBg')}
                            description={t('settings_branding_loginBgDesc')}
                            currentUrl={branding.loginBgImage}
                            onUpload={(file) =>
                                uploadLoginBg.mutate(file, {
                                    onSuccess: () => toast.success(t('settings_branding_backgroundUploaded')),
                                    onError: () => toast.error(t('settings_branding_uploadFailed')),
                                })
                            }
                            isUploading={uploadLoginBg.isPending}
                        />
                    </div>
                </div>

                {/* Right column — Live Preview */}
                <div className="space-y-6">
                    <div className="sticky top-24">
                        <BrandPreview
                            primaryColor={DEFAULT_BRANDING.primaryColor}
                            accentColor={DEFAULT_BRANDING.accentColor}
                            appTitle={localTitle || DEFAULT_BRANDING.appTitle}
                            logoUrl={branding.logoUrl}
                        />
                    </div>
                </div>
            </div>

            {/* Reset Confirm Dialog */}
            <ConfirmDialog
                isOpen={showResetConfirm}
                onClose={() => setShowResetConfirm(false)}
                onConfirm={handleReset}
                title={t('settings.resetBranding')}
                message={t('settings_branding_resetConfirmMsg')}
                confirmText={t('settings.reset')}
                variant="danger"
                isLoading={resetAll.isPending}
            />
        </div>
    );
}
