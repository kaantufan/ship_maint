/**
 * BrandingSettings — White-label branding configuration panel.
 * Allows ADMIN / SUPER_ADMIN users to customize company branding:
 * colors, logos, app title, and login background.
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
    WarningCircle as AlertCircle,
    TextT as Type,
    EnvelopeSimple as Mail,
    ArrowSquareOut as ExternalLink,
} from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import ConfirmDialog from './ConfirmDialog';

const HEX_REGEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function ColorInput({
    label,
    value,
    onChange,
    defaultValue,
}: {
    label: string;
    value: string;
    onChange: (hex: string) => void;
    defaultValue: string;
}) {
    const [inputValue, setInputValue] = useState(value);
    const isValid = HEX_REGEX.test(inputValue);

    useEffect(() => {
        setInputValue(value);
    }, [value]);

    const handleChange = (val: string) => {
        setInputValue(val);
        if (HEX_REGEX.test(val)) {
            onChange(val);
        }
    };

    return (
        <div className="space-y-1.5">
            <label className="text-sm font-medium text-n-text-sub">{label}</label>
            <div className="flex items-center gap-2">
                <div className="relative">
                    <input
                        type="color"
                        value={isValid ? inputValue : defaultValue}
                        onChange={(e) => handleChange(e.target.value)}
                        className="w-10 h-10 rounded-lg cursor-pointer border border-n-border bg-transparent"
                    />
                </div>
                <input
                    type="text"
                    value={inputValue}
                    onChange={(e) => handleChange(e.target.value)}
                    className={`input flex-1 font-mono text-sm uppercase ${!isValid ? 'ring-2 ring-n-crit' : ''}`}
                    placeholder="#1B2A4A"
                    maxLength={7}
                />
                {inputValue !== defaultValue && (
                    <button
                        onClick={() => handleChange(defaultValue)}
                        className="p-2 text-n-muted hover:text-n-text-sub transition-colors duration-200"
                        title="Reset to default"
                    >
                        <RotateCcw size={14} />
                    </button>
                )}
            </div>
            {!isValid && inputValue.length > 0 && (
                <p className="text-xs text-n-crit flex items-center gap-1">
                    <AlertCircle size={12} /> Enter a valid hex color code
                </p>
            )}
        </div>
    );
}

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
    const inputRef = useRef<HTMLInputElement>(null);
    const [dragOver, setDragOver] = useState(false);

    const handleFile = useCallback((file: File) => {
        if (file.size > maxSizeMB * 1024 * 1024) {
            toast.error(`File size must be less than ${maxSizeMB}MB`);
            return;
        }
        onUpload(file);
    }, [onUpload, maxSizeMB]);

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
                            Uploaded
                        </p>
                    </div>
                    {onDelete && (
                        <button
                            onClick={onDelete}
                            className="p-2 text-n-crit hover:text-n-crit hover:bg-n-crit/10 rounded-lg transition-all"
                            title="Sil"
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
                className={`
                    relative flex flex-col items-center justify-center p-6 rounded-lg border-2 border-dashed cursor-pointer transition-all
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
                            Drag the file or <span className="text-n-accent font-medium">select</span>
                        </p>
                        <p className="text-xs text-n-muted mt-1">PNG, SVG, JPEG · Maks {maxSizeMB}MB</p>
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
    return (
        <div className="space-y-2">
            <div className="flex items-center gap-2 text-sm font-medium text-n-text-sub">
                <Eye size={14} />
                Live Preview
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
                            Primary Button
                        </div>
                        <div
                            className="text-xs text-white px-3 py-1.5 rounded-lg font-medium"
                            style={{ backgroundColor: accentColor }}
                        >
                            Accent Button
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

    const [localPrimary, setLocalPrimary] = useState(branding.primaryColor);
    const [localSecondary, setLocalSecondary] = useState(branding.secondaryColor);
    const [localAccent, setLocalAccent] = useState(branding.accentColor);
    const [localTitle, setLocalTitle] = useState(branding.appTitle);
    const [localSupportEmail, setLocalSupportEmail] = useState(branding.supportEmail || '');
    const [localSupportUrl, setLocalSupportUrl] = useState(branding.supportUrl || '');
    const [showResetConfirm, setShowResetConfirm] = useState(false);

    // Sync when branding loads
    useEffect(() => {
        setLocalPrimary(branding.primaryColor);
        setLocalSecondary(branding.secondaryColor);
        setLocalAccent(branding.accentColor);
        setLocalTitle(branding.appTitle);
        setLocalSupportEmail(branding.supportEmail || '');
        setLocalSupportUrl(branding.supportUrl || '');
    }, [branding]);

    const hasChanges =
        localPrimary !== branding.primaryColor ||
        localSecondary !== branding.secondaryColor ||
        localAccent !== branding.accentColor ||
        localTitle !== branding.appTitle ||
        localSupportEmail !== (branding.supportEmail || '') ||
        localSupportUrl !== (branding.supportUrl || '');

    const allValid =
        HEX_REGEX.test(localPrimary) &&
        HEX_REGEX.test(localSecondary) &&
        HEX_REGEX.test(localAccent) &&
        localTitle.trim().length > 0;

    const handleSave = () => {
        if (!allValid) return;
        updateBranding.mutate(
            {
                primaryColor: localPrimary,
                secondaryColor: localSecondary,
                accentColor: localAccent,
                appTitle: localTitle.trim(),
                supportEmail: localSupportEmail.trim() || null,
                supportUrl: localSupportUrl.trim() || null,
            },
            {
                onSuccess: () => toast.success('Branding settings saved'),
                onError: () => toast.error('Could not save'),
            }
        );
    };

    const handleReset = () => {
        resetAll.mutate(undefined, {
            onSuccess: () => {
                toast.success('Reset to default settings');
                setShowResetConfirm(false);
            },
            onError: () => toast.error('Could not reset'),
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
                        Customize the application appearance
                    </p>
                </div>
                <div className="flex items-center gap-2">
                    <button
                        onClick={() => setShowResetConfirm(true)}
                        className="btn-secondary text-sm gap-1.5"
                        disabled={resetAll.isPending}
                    >
                        <RotateCcw size={14} />
                        Reset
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
                        Save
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
                            Application Info
                        </h4>

                        <div>
                            <label className="text-sm font-medium text-n-text-sub">Application Name</label>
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
                                    <Mail size={14} /> Support Email
                                </label>
                                <input
                                    type="email"
                                    value={localSupportEmail}
                                    onChange={(e) => setLocalSupportEmail(e.target.value)}
                                    className="input mt-1.5"
                                    placeholder="destek@sirket.com"
                                />
                            </div>
                            <div>
                                <label className="text-sm font-medium text-n-text-sub flex items-center gap-1.5">
                                    <ExternalLink size={14} /> Destek URL
                                </label>
                                <input
                                    type="url"
                                    value={localSupportUrl}
                                    onChange={(e) => setLocalSupportUrl(e.target.value)}
                                    className="input mt-1.5"
                                    placeholder="https://destek.sirket.com"
                                />
                            </div>
                        </div>
                    </div>

                    {/* Color Palette */}
                    <div className="card p-6 space-y-5">
                        <h4 className="text-sm font-semibold text-n-text flex items-center gap-2">
                            <Palette size={16} className="text-n-accent" />
                            Color Palette
                        </h4>

                        <div className="grid sm:grid-cols-3 gap-4">
                            <ColorInput
                                label="Primary Color"
                                value={localPrimary}
                                onChange={setLocalPrimary}
                                defaultValue={DEFAULT_BRANDING.primaryColor}
                            />
                            <ColorInput
                                label="Secondary Color"
                                value={localSecondary}
                                onChange={setLocalSecondary}
                                defaultValue={DEFAULT_BRANDING.secondaryColor}
                            />
                            <ColorInput
                                label="Accent Color"
                                value={localAccent}
                                onChange={setLocalAccent}
                                defaultValue={DEFAULT_BRANDING.accentColor}
                            />
                        </div>
                    </div>

                    {/* Logo & Assets */}
                    <div className="card p-6 space-y-6">
                        <h4 className="text-sm font-semibold text-n-text flex items-center gap-2">
                            <Image size={16} className="text-n-accent" />
                            Logo & Images
                        </h4>

                        <div className="grid sm:grid-cols-2 gap-6">
                            <FileUploader
                                label="Logo"
                                description="Will be displayed in sidebar and emails. Recommended: 200x200px"
                                currentUrl={branding.logoUrl}
                                onUpload={(file) =>
                                    uploadLogo.mutate(file, {
                                        onSuccess: () => toast.success('Logo uploaded'),
                                        onError: () => toast.error('Logo upload failed'),
                                    })
                                }
                                onDelete={() =>
                                    deleteLogo.mutate(undefined, {
                                        onSuccess: () => toast.success('Logo deleted'),
                                        onError: () => toast.error('Logo delete failed'),
                                    })
                                }
                                isUploading={uploadLogo.isPending}
                            />

                            <FileUploader
                                label="Favicon"
                                description="Will be displayed in browser tab. Recommended: 32x32px"
                                currentUrl={branding.faviconUrl}
                                onUpload={(file) =>
                                    uploadFavicon.mutate(file, {
                                        onSuccess: () => toast.success('Favicon uploaded'),
                                        onError: () => toast.error('Favicon upload failed'),
                                    })
                                }
                                isUploading={uploadFavicon.isPending}
                            />
                        </div>

                        <FileUploader
                            label="Login Page Background"
                            description="Will be displayed on the left panel of the login page. Recommended: 1920x1080px"
                            currentUrl={branding.loginBgImage}
                            onUpload={(file) =>
                                uploadLoginBg.mutate(file, {
                                    onSuccess: () => toast.success('Background uploaded'),
                                    onError: () => toast.error('Background upload failed'),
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
                            primaryColor={HEX_REGEX.test(localPrimary) ? localPrimary : DEFAULT_BRANDING.primaryColor}
                            accentColor={HEX_REGEX.test(localAccent) ? localAccent : DEFAULT_BRANDING.accentColor}
                            appTitle={localTitle || DEFAULT_BRANDING.appTitle}
                            logoUrl={branding.logoUrl}
                        />

                        {/* Color palette preview */}
                        <div className="mt-4 card p-4">
                            <p className="text-xs font-medium text-n-muted mb-3">Color Palette</p>
                            <div className="space-y-2">
                                <div>
                                    <p className="text-[10px] text-n-muted mb-1">Primary Color</p>
                                    <div className="flex gap-0.5 rounded-lg overflow-hidden">
                                        {[90, 75, 60, 45, 38, 30, 22, 14].map((_l, i) => {
                                            const pc = HEX_REGEX.test(localPrimary) ? localPrimary : DEFAULT_BRANDING.primaryColor;
                                            return (
                                                <div
                                                    key={i}
                                                    className="h-6 flex-1"
                                                    style={{ backgroundColor: pc, opacity: 0.2 + (i * 0.1) }}
                                                />
                                            );
                                        })}
                                    </div>
                                </div>
                                <div>
                                    <p className="text-[10px] text-n-muted mb-1">Accent Color</p>
                                    <div className="flex gap-0.5 rounded-lg overflow-hidden">
                                        {[90, 75, 60, 45, 38, 30, 22, 14].map((_l, i) => {
                                            const ac = HEX_REGEX.test(localAccent) ? localAccent : DEFAULT_BRANDING.accentColor;
                                            return (
                                                <div
                                                    key={i}
                                                    className="h-6 flex-1"
                                                    style={{ backgroundColor: ac, opacity: 0.2 + (i * 0.1) }}
                                                />
                                            );
                                        })}
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            {/* Reset Confirm Dialog */}
            <ConfirmDialog
                isOpen={showResetConfirm}
                onClose={() => setShowResetConfirm(false)}
                onConfirm={handleReset}
                title={t('settings.resetBranding')}
                message="All branding settings (colors, logo, favicon, background) will be reset to defaults. This action cannot be undone."
                confirmText="Reset"
                variant="danger"
                isLoading={resetAll.isPending}
            />
        </div>
    );
}
