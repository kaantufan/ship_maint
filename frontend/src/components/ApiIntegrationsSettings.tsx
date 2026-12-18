/**
 * ApiIntegrationsSettings — API Keys & Webhooks management panel.
 * Only visible to ADMIN / SUPER_ADMIN users on enterprise/pro plans.
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiKeysAPI, webhooksAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import {
    Key,
    WebhooksLogo as Webhook,
    Plus,
    Trash,
    CircleNotch as Loader2,
    Copy,
    Check,
    Warning as AlertTriangle,
    PaperPlaneRight as Send,
    ToggleLeft,
    ToggleRight,
    Shield,
    Clock,
    Lightning as Zap,
} from '@phosphor-icons/react';
import toast from 'react-hot-toast';
import Modal from './Modal';
import ConfirmDialog from './ConfirmDialog';
import { formatDate } from '../lib/format';
import { isModuleHidden } from '../config/capabilityRegistry';

// ─── Available permissions ────────────────────────────────────────
const PERMISSION_GROUPS = [
    {
        label: 'Facilities', perms: [
            { key: 'read:facilities', label: 'Read' },
            { key: 'write:facilities', label: 'Write' },
        ]
    },
    {
        label: 'Systems', perms: [
            { key: 'read:systems', label: 'Read' },
            { key: 'write:systems', label: 'Write' },
        ]
    },
    {
        label: 'Parts', perms: [
            { key: 'read:parts', label: 'Read' },
            { key: 'write:parts', label: 'Write' },
        ]
    },
    {
        label: 'Maintenance', perms: [
            { key: 'read:maintenance', label: 'Read' },
            { key: 'write:maintenance', label: 'Write' },
        ]
    },
    {
        label: 'Work Orders', perms: [
            { key: 'read:work-orders', label: 'Read' },
            { key: 'write:work-orders', label: 'Write' },
        ]
    },
    {
        label: 'Inventory', perms: [
            { key: 'read:inventory', label: 'Read' },
            { key: 'write:inventory', label: 'Write' },
        ]
    },
    {
        label: 'Other', perms: [
            { key: 'read:fleet', label: 'Fleet Read' },
        ]
    },
];

const ALL_PERMISSIONS = PERMISSION_GROUPS.flatMap(g => g.perms.map(p => p.key));

// ─── Webhook events ───────────────────────────────────────────────
const WEBHOOK_EVENT_GROUPS = [
    {
        label: 'Maintenance',
        events: ['maintenance.created', 'maintenance.updated', 'maintenance.completed', 'maintenance.overdue'],
    },
    {
        label: 'Work Orders',
        events: ['work-order.created', 'work-order.assigned', 'work-order.completed'],
    },
    {
        label: 'Inventory',
        events: ['inventory.low-stock', 'inventory.movement'],
    },
];

// ─── Section toggle ───────────────────────────────────────────────
type Section = 'api-keys' | 'webhooks';

export default function ApiIntegrationsSettings() {
    const { t } = useTranslation();
    const [section, setSection] = useState<Section>('api-keys');

    return (
        <div className="space-y-6">
            {/* Header */}
            <div>
                <h3 className="text-lg font-semibold text-n-text flex items-center gap-2">
                    <Zap size={18} className="text-n-accent" />{t('settings.apiTitle')}</h3>
                <p className="text-sm text-n-muted mt-0.5">{t(isModuleHidden('webhooks') ? 'settings.apiKeysOnlySubtitle' : 'settings.apiSubtitle')}</p>
            </div>

            {/* Section toggle */}
            {!isModuleHidden('webhooks') && <div className="flex gap-1 bg-n-panel-alt rounded-lg p-1 border border-n-border">
                <button
                    onClick={() => setSection('api-keys')}
                    className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all flex-1 justify-center ${
                        section === 'api-keys'
                            ? 'bg-n-panel text-n-text shadow-sm ring-1 ring-n-border'
                            : 'text-n-muted hover:text-n-text-sub'
                    }`}
                >
                    <Key size={16} />
                    {t('settings.api.keysTab')}
                </button>
                <button
                    onClick={() => setSection('webhooks')}
                    className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all flex-1 justify-center ${
                        section === 'webhooks'
                            ? 'bg-n-panel text-n-text shadow-sm ring-1 ring-n-border'
                            : 'text-n-muted hover:text-n-text-sub'
                    }`}
                >
                    <Webhook size={16} />
                    {t('settings.webhooks')}
                </button>
            </div>}

            {section === 'api-keys' && <ApiKeysSection />}
            {section === 'webhooks' && <WebhooksSection />}
        </div>
    );
}

// ═══════════════════════════════════════════════════════════════════
// API Keys Section
// ═══════════════════════════════════════════════════════════════════
function ApiKeysSection() {
    const { t } = useTranslation();
    const queryClient = useQueryClient();
    const [showCreate, setShowCreate] = useState(false);
    const [newKey, setNewKey] = useState<string | null>(null);
    const [revokeId, setRevokeId] = useState<string | null>(null);
    const [copiedKeyId, setCopiedKeyId] = useState<string | null>(null);

    const { data: keys, isLoading } = useQuery({
        queryKey: queryKeys.integrations.apiKeys(),
        queryFn: apiKeysAPI.list,
    });

    const revokeMutation = useMutation({
        mutationFn: (id: string) => apiKeysAPI.revoke(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.integrations.apiKeys() });
            toast.success(t('settings.api.revokedToast'));
            setRevokeId(null);
        },
        onError: () => toast.error(t('settings.api.couldNotRevoke')),
    });

    const copyToClipboard = async (text: string, id?: string) => {
        await navigator.clipboard.writeText(text);
        toast.success(t('common.copied'));
        if (id) {
            setCopiedKeyId(id);
            setTimeout(() => setCopiedKeyId(null), 2000);
        }
    };

    if (isLoading) {
        return (
            <div className="flex items-center justify-center py-16">
                <Loader2 className="animate-spin text-n-accent" size={24} weight="fill" />
            </div>
        );
    }

    return (
        <div className="space-y-4">
            <div className="flex items-center justify-between">
                <p className="text-sm text-n-muted">
                    {t('settings.api.keyCount', { count: keys?.length || 0 })}
                </p>
                <button
                    onClick={() => setShowCreate(true)}
                    className="btn-primary text-sm gap-1.5"
                >
                    <Plus size={14} />{t('settings.newKey')}</button>
            </div>

            {/* Key newly created — show once */}
            {newKey && (
                <div className="card p-4 border-2 border-n-warn bg-n-warn/10 space-y-3">
                    <div className="flex items-start gap-2">
                        <AlertTriangle size={18} className="text-n-warn mt-0.5 flex-shrink-0" />
                        <div>
                            <p className="text-sm font-semibold text-n-text">
                                {t('settings.api.keyCreatedTitle')}
                            </p>
                            <p className="text-xs text-n-warn mt-0.5">
                                {t('settings.api.keyCreatedWarn')}
                            </p>
                        </div>
                    </div>
                    <div className="flex items-center gap-2">
                        <code className="flex-1 text-xs font-mono bg-n-panel px-3 py-2 rounded-lg border border-n-warn text-n-text select-all break-all">
                            {newKey}
                        </code>
                        <button
                            type="button"
                            onClick={() => copyToClipboard(newKey)}
                            aria-label={t('common.copy')}
                            className="p-3 text-n-warn hover:bg-n-warn/10 rounded-lg transition-colors duration-200"
                        >
                            <Copy size={16} />
                        </button>
                    </div>
                    <button
                        onClick={() => setNewKey(null)}
                        className="text-xs text-n-warn hover:text-n-warn/80 font-medium"
                    >
                        {t('settings.api.gotItClose')}
                    </button>
                </div>
            )}

            {/* Keys list */}
            {keys && keys.length > 0 ? (
                <div className="space-y-2">
                    {keys.map((key: any) => (
                        <div
                            key={key.id}
                            className={`card p-4 ${!key.isActive ? 'opacity-50' : ''}`}
                        >
                            <div className="flex items-center justify-between">
                                <div className="flex items-center gap-3 min-w-0">
                                    <div className={`p-2 rounded-lg ${key.isActive ? 'bg-n-accent/10' : 'bg-n-panel-alt'}`}>
                                        <Key size={16} className={key.isActive ? 'text-n-accent' : 'text-n-muted'} />
                                    </div>
                                    <div className="min-w-0">
                                        <p className="text-sm font-medium text-n-text">{key.name}</p>
                                        <div className="flex items-center gap-2 mt-0.5">
                                            <code className="text-xs font-mono text-n-muted">{key.prefix}•••</code>
                                            <button
                                                type="button"
                                                onClick={() => copyToClipboard(key.prefix, key.id)}
                                                aria-label={`${t('common.copy')}: ${key.name}`}
                                                className="p-3 -m-2.5 text-n-muted hover:text-n-accent transition-colors duration-200"
                                            >
                                                {copiedKeyId === key.id ? <Check size={12} /> : <Copy size={12} />}
                                            </button>
                                        </div>
                                    </div>
                                </div>
                                <div className="flex items-center gap-2">
                                    {!key.isActive && (
                                        <span className="badge badge-red text-xs">{t('settings.api.revoked')}</span>
                                    )}
                                    {key.expiresAt && new Date(key.expiresAt) < new Date() && (
                                        <span className="badge badge-red text-xs">{t('certificates.expired')}</span>
                                    )}
                                    <span className="text-xs text-n-muted">
                                        {key.lastUsedAt
                                            ? t('settings.api.lastUsed', { date: formatDate(key.lastUsedAt) })
                                            : t('settings.api.neverUsed')}
                                    </span>
                                    {key.isActive && (
                                        <button
                                            onClick={() => setRevokeId(key.id)}
                                            className="p-1.5 text-n-crit hover:text-n-crit hover:bg-n-crit/10 rounded-lg transition-all"
                                            title={t('settings.api.revoke')}
                                        >
                                            <Trash size={14} />
                                        </button>
                                    )}
                                </div>
                            </div>

                            {/* Permissions tags */}
                            <div className="flex flex-wrap gap-1 mt-3">
                                {((key.permissions || []) as string[]).slice(0, 6).map((perm: string) => (
                                    <span key={perm} className="px-2 py-0.5 text-[11px] font-bold bg-n-panel-alt text-n-muted rounded-md">
                                        {perm}
                                    </span>
                                ))}
                                {(key.permissions?.length || 0) > 6 && (
                                    <span className="px-2 py-0.5 text-[10px] font-medium text-n-muted">
                                        {t('common.plusMore', { count: key.permissions.length - 6 })}
                                    </span>
                                )}
                            </div>
                        </div>
                    ))}
                </div>
            ) : (
                <div className="card p-8 text-center">
                    <Key size={32} className="mx-auto text-n-muted mb-3" />
                    <p className="text-sm text-n-muted">{t('settings.noApiKeysYet')}</p>
                    <p className="text-xs text-n-muted mt-1">{t('settings.createApiKeyHint')}</p>
                </div>
            )}

            {/* Create modal */}
            {showCreate && (
                <CreateApiKeyModal
                    onClose={() => setShowCreate(false)}
                    onCreated={(key) => {
                        setNewKey(key);
                        setShowCreate(false);
                        queryClient.invalidateQueries({ queryKey: queryKeys.integrations.apiKeys() });
                    }}
                />
            )}

            {/* Revoke confirm */}
            <ConfirmDialog
                isOpen={!!revokeId}
                onClose={() => setRevokeId(null)}
                onConfirm={() => revokeId && revokeMutation.mutate(revokeId)}
                title={t('settings.api.revokeTitle')}
                message={t('settings.api.revokeMessage')}
                confirmText={t('settings.api.revoke')}
                variant="danger"
                isLoading={revokeMutation.isPending}
            />
        </div>
    );
}

// ─── Create API Key Modal ─────────────────────────────────────────
function CreateApiKeyModal({
    onClose,
    onCreated,
}: {
    onClose: () => void;
    onCreated: (key: string) => void;
}) {
    const { t } = useTranslation();
    const [name, setName] = useState('');
    const [selectedPerms, setSelectedPerms] = useState<string[]>([...ALL_PERMISSIONS]);
    const [rateLimit, setRateLimit] = useState(1000);
    const [isCreating, setIsCreating] = useState(false);

    const togglePerm = (perm: string) => {
        setSelectedPerms(prev =>
            prev.includes(perm) ? prev.filter(p => p !== perm) : [...prev, perm]
        );
    };

    const selectAll = () => setSelectedPerms([...ALL_PERMISSIONS]);
    const deselectAll = () => setSelectedPerms([]);

    const handleCreate = async () => {
        if (!name.trim()) {
            toast.error(t('settings.api.keyNameRequired'));
            return;
        }
        setIsCreating(true);
        try {
            const result = await apiKeysAPI.create({
                name: name.trim(),
                permissions: selectedPerms,
                rateLimit,
            });
            onCreated(result.data.key);
            toast.success(t('settings.api.keyCreated'));
        } catch {
            toast.error(t('common.couldNotCreate'));
        } finally {
            setIsCreating(false);
        }
    };

    return (
        <Modal isOpen onClose={onClose} title={t('settings.api.newKeyTitle')} size="lg">
            <div className="space-y-5">
                {/* Name */}
                <div>
                    <label className="label">{t('settings.api.keyName')}</label>
                    <input
                        type="text"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        className="input"
                        placeholder={t('settings.api.keyNamePlaceholder') as string}
                        maxLength={100}
                        autoFocus
                    />
                </div>

                {/* Rate limit */}
                <div>
                    <label className="label flex items-center gap-1.5">
                        <Clock size={14} />
                        {t('settings.api.rateLimit')}
                    </label>
                    <input
                        type="number"
                        value={rateLimit}
                        onChange={(e) => setRateLimit(Math.max(1, Number(e.target.value)))}
                        className="input w-40"
                        min={1}
                        max={10000}
                    />
                </div>

                {/* Permissions */}
                <div>
                    <div className="flex items-center justify-between mb-2">
                        <label className="label flex items-center gap-1.5 mb-0">
                            <Shield size={14} />
                            {t('common.permissions')}
                        </label>
                        <div className="flex items-center gap-2 text-xs">
                            <button onClick={selectAll} className="text-n-accent hover:text-n-accent-light font-medium">
                                {t('common.selectAll')}
                            </button>
                            <span className="text-n-muted/40">|</span>
                            <button onClick={deselectAll} className="text-n-muted hover:text-n-text-sub font-medium">
                                Clear
                            </button>
                        </div>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                        {PERMISSION_GROUPS.map(group => (
                            <div key={group.label} className="space-y-1.5">
                                <p className="text-xs font-semibold text-n-muted">{group.label}</p>
                                {group.perms.map(perm => (
                                    <label key={perm.key} className="flex items-center gap-2 cursor-pointer">
                                        <input
                                            type="checkbox"
                                            checked={selectedPerms.includes(perm.key)}
                                            onChange={() => togglePerm(perm.key)}
                                            className="rounded border-n-border text-n-accent focus:ring-n-accent"
                                        />
                                        <span className="text-xs text-n-text-sub">{perm.label}</span>
                                    </label>
                                ))}
                            </div>
                        ))}
                    </div>
                </div>

                {/* Actions */}
                <div className="flex justify-end gap-2 pt-2">
                    <button onClick={onClose} className="btn-secondary text-sm">{t('common.cancel')}</button>
                    <button
                        onClick={handleCreate}
                        disabled={isCreating || !name.trim() || selectedPerms.length === 0}
                        className="btn-primary text-sm gap-1.5"
                    >
                        {isCreating ? <Loader2 size={14} className="animate-spin" weight="fill" /> : <Key size={14} />}
                        {t('common.create')}
                    </button>
                </div>
            </div>
        </Modal>
    );
}

// ═══════════════════════════════════════════════════════════════════
// Webhooks Section
// ═══════════════════════════════════════════════════════════════════
function WebhooksSection() {
    const { t } = useTranslation();
    const queryClient = useQueryClient();
    const [showCreate, setShowCreate] = useState(false);
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const [newSecret, setNewSecret] = useState<string | null>(null);
    const [testingId, setTestingId] = useState<string | null>(null);

    const { data: webhookData, isLoading } = useQuery({
        queryKey: queryKeys.integrations.webhooks(),
        queryFn: webhooksAPI.list,
    });

    const subscriptions = webhookData?.data || [];

    const deleteMutation = useMutation({
        mutationFn: (id: string) => webhooksAPI.delete(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.integrations.webhooks() });
            toast.success('Webhook deleted');
            setDeleteId(null);
        },
        onError: () => toast.error('Could not delete'),
    });

    const toggleMutation = useMutation({
        mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
            webhooksAPI.update(id, { isActive }),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: queryKeys.integrations.webhooks() });
        },
    });

    const handleTest = async (id: string) => {
        setTestingId(id);
        try {
            const result = await webhooksAPI.test(id);
            if (result.success && result.data?.statusCode && result.data.statusCode < 300) {
                toast.success(t('settings.webhook.testOk', { code: result.data.statusCode, ms: result.data.duration }));
            } else {
                toast.error(t('settings.webhook.testFail', { error: result.data?.error || `HTTP ${result.data?.statusCode}` }));
            }
        } catch {
            toast.error('Could not send test');
        } finally {
            setTestingId(null);
        }
    };

    if (isLoading) {
        return (
            <div className="flex items-center justify-center py-16">
                <Loader2 className="animate-spin text-n-accent" size={24} weight="fill" />
            </div>
        );
    }

    return (
        <div className="space-y-4">
            <div className="flex items-center justify-between">
                <p className="text-sm text-n-muted">
                    {t('settings.webhook.subCount', { count: subscriptions.length })}
                </p>
                <button
                    onClick={() => setShowCreate(true)}
                    className="btn-primary text-sm gap-1.5"
                >
                    <Plus size={14} />
                    {t('settings.webhook.newTitle')}
                </button>
            </div>

            {/* Secret display after creation */}
            {newSecret && (
                <div className="card p-4 border-2 border-n-warn bg-n-warn/10 space-y-3">
                    <div className="flex items-start gap-2">
                        <AlertTriangle size={18} className="text-n-warn mt-0.5 flex-shrink-0" />
                        <div>
                            <p className="text-sm font-semibold text-n-text">
                                {t('settings.webhook.secretTitle')}
                            </p>
                            <p className="text-xs text-n-warn mt-0.5">
                                {t('settings.webhook.secretWarn')}
                            </p>
                        </div>
                    </div>
                    <div className="flex items-center gap-2">
                        <code className="flex-1 text-xs font-mono bg-n-panel px-3 py-2 rounded-lg border border-n-warn text-n-text select-all break-all">
                            {newSecret}
                        </code>
                        <button
                            type="button"
                            onClick={async () => {
                                await navigator.clipboard.writeText(newSecret);
                                toast.success(t('common.copied'));
                            }}
                            aria-label={t('common.copy')}
                            className="p-3 text-n-warn hover:bg-n-warn/10 rounded-lg transition-colors duration-200"
                        >
                            <Copy size={16} />
                        </button>
                    </div>
                    <button
                        onClick={() => setNewSecret(null)}
                        className="text-xs text-n-warn hover:text-n-warn/80 font-medium"
                    >
                        {t('settings.api.gotItClose')}
                    </button>
                </div>
            )}

            {/* Subscriptions list */}
            {subscriptions.length > 0 ? (
                <div className="space-y-2">
                    {subscriptions.map((sub: any) => (
                        <div
                            key={sub.id}
                            className={`card p-4 ${!sub.isActive ? 'opacity-60' : ''}`}
                        >
                            <div className="flex items-center justify-between">
                                <div className="flex items-center gap-3 min-w-0">
                                    <div className={`p-2 rounded-lg ${sub.isActive ? 'bg-n-accent/10' : 'bg-n-crit/10'}`}>
                                        <Webhook size={16} className={sub.isActive ? 'text-n-accent' : 'text-n-crit'} />
                                    </div>
                                    <div className="min-w-0">
                                        <p className="text-sm font-mono text-n-text-sub truncate">{sub.url}</p>
                                        <div className="flex items-center gap-2 mt-0.5">
                                            {!sub.isActive && (
                                                <span className="badge badge-red text-[10px]">{t('settings.webhook.disabled')}</span>
                                            )}
                                            {sub.failCount > 0 && (
                                                <span className="text-[10px] text-n-warn flex items-center gap-0.5">
                                                    <AlertTriangle size={10} />
                                                    {t('settings.webhook.errorCount', { count: sub.failCount })}
                                                </span>
                                            )}
                                            {sub.lastError && (
                                                <span className="text-[10px] text-n-crit truncate max-w-48">
                                                    {sub.lastError}
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                </div>
                                <div className="flex items-center gap-1">
                                    {/* Toggle active */}
                                    <button
                                        onClick={() => toggleMutation.mutate({ id: sub.id, isActive: !sub.isActive })}
                                        className="p-1.5 text-n-muted hover:text-n-text-sub transition-colors duration-200"
                                        title={sub.isActive ? t('common.disable') : t('common.enable')}
                                    >
                                        {sub.isActive ? <ToggleRight size={18} className="text-n-accent" /> : <ToggleLeft size={18} />}
                                    </button>
                                    {/* Test */}
                                    <button
                                        onClick={() => handleTest(sub.id)}
                                        disabled={testingId === sub.id}
                                        className="p-1.5 text-n-muted hover:text-n-accent hover:bg-n-accent/10 rounded-lg transition-all"
                                        title={t('settings.webhook.sendTest') as string}
                                    >
                                        {testingId === sub.id ? <Loader2 size={14} className="animate-spin" weight="fill" /> : <Send size={14} />}
                                    </button>
                                    {/* Delete */}
                                    <button
                                        onClick={() => setDeleteId(sub.id)}
                                        className="p-1.5 text-n-crit hover:text-n-crit hover:bg-n-crit/10 rounded-lg transition-all"
                                        title={t('common.delete') as string}
                                    >
                                        <Trash size={14} />
                                    </button>
                                </div>
                            </div>

                            {/* Events tags */}
                            <div className="flex flex-wrap gap-1 mt-3">
                                {((sub.events || []) as string[]).map((event: string) => (
                                    <span key={event} className="px-2 py-0.5 text-[11px] font-bold bg-n-panel-alt text-n-muted rounded-md">
                                        {event}
                                    </span>
                                ))}
                            </div>
                        </div>
                    ))}
                </div>
            ) : (
                <div className="card p-8 text-center">
                    <Webhook size={32} className="mx-auto text-n-muted mb-3" />
                    <p className="text-sm text-n-muted">{t('settings.webhook.empty')}</p>
                    <p className="text-xs text-n-muted mt-1">{t('settings.webhook.emptyHint')}</p>
                </div>
            )}

            {/* Create modal */}
            {showCreate && (
                <CreateWebhookModal
                    onClose={() => setShowCreate(false)}
                    onCreated={(secret) => {
                        setNewSecret(secret);
                        setShowCreate(false);
                        queryClient.invalidateQueries({ queryKey: queryKeys.integrations.webhooks() });
                    }}
                />
            )}

            {/* Delete confirm */}
            <ConfirmDialog
                isOpen={!!deleteId}
                onClose={() => setDeleteId(null)}
                onConfirm={() => deleteId && deleteMutation.mutate(deleteId)}
                title={t('settings.webhook.deleteTitle')}
                message={t('settings.webhook.deleteMessage')}
                confirmText={t('common.delete')}
                variant="danger"
                isLoading={deleteMutation.isPending}
            />
        </div>
    );
}

// ─── Create Webhook Modal ─────────────────────────────────────────
function CreateWebhookModal({
    onClose,
    onCreated,
}: {
    onClose: () => void;
    onCreated: (secret: string) => void;
}) {
    const { t } = useTranslation();
    const [url, setUrl] = useState('');
    const [selectedEvents, setSelectedEvents] = useState<string[]>([]);
    const [isCreating, setIsCreating] = useState(false);

    const toggleEvent = (event: string) => {
        setSelectedEvents(prev =>
            prev.includes(event) ? prev.filter(e => e !== event) : [...prev, event]
        );
    };

    const toggleGroup = (events: string[]) => {
        const allSelected = events.every(e => selectedEvents.includes(e));
        if (allSelected) {
            setSelectedEvents(prev => prev.filter(e => !events.includes(e)));
        } else {
            setSelectedEvents(prev => [...new Set([...prev, ...events])]);
        }
    };

    const handleCreate = async () => {
        if (!url.trim()) {
            toast.error('URL is required');
            return;
        }
        if (selectedEvents.length === 0) {
            toast.error('Select at least one event');
            return;
        }
        setIsCreating(true);
        try {
            const result = await webhooksAPI.create({
                url: url.trim(),
                events: selectedEvents,
                skipVerification: false,
            });
            onCreated(result.data.secret);
            toast.success('Webhook created');
        } catch {
            toast.error('Could not create');
        } finally {
            setIsCreating(false);
        }
    };

    return (
        <Modal isOpen onClose={onClose} title={t('settings.webhook.newTitle')} size="lg">
            <div className="space-y-5">
                {/* URL */}
                <div>
                    <label className="label">{t('settings.webhook.urlLabel')}</label>
                    <input
                        type="url"
                        value={url}
                        onChange={(e) => setUrl(e.target.value)}
                        className="input font-mono text-sm"
                        placeholder="https://your-system.com/webhook"
                        autoFocus
                    />
                    <p className="text-xs text-n-muted mt-1">
                        {t('settings.webhook.urlHint')}
                    </p>
                </div>

                {/* Events */}
                <div>
                    <label className="label mb-2">{t('settings.webhook.events')}</label>
                    <div className="space-y-4">
                        {WEBHOOK_EVENT_GROUPS.map(group => (
                            <div key={group.label}>
                                <label className="flex items-center gap-2 cursor-pointer mb-1.5">
                                    <input
                                        type="checkbox"
                                        checked={group.events.every(e => selectedEvents.includes(e))}
                                        onChange={() => toggleGroup(group.events)}
                                        className="rounded border-n-border text-n-accent focus:ring-n-accent"
                                    />
                                    <span className="text-xs font-semibold text-n-text-sub">{group.label}</span>
                                </label>
                                <div className="grid grid-cols-2 gap-1 ml-6">
                                    {group.events.map(event => (
                                        <label key={event} className="flex items-center gap-2 cursor-pointer">
                                            <input
                                                type="checkbox"
                                                checked={selectedEvents.includes(event)}
                                                onChange={() => toggleEvent(event)}
                                                className="rounded border-n-border text-n-accent focus:ring-n-accent"
                                            />
                                            <span className="text-xs text-n-muted font-mono">{event}</span>
                                        </label>
                                    ))}
                                </div>
                            </div>
                        ))}
                    </div>
                </div>

                {/* Actions */}
                <div className="flex justify-end gap-2 pt-2">
                    <button onClick={onClose} className="btn-secondary text-sm">{t('common.cancel')}</button>
                    <button
                        onClick={handleCreate}
                        disabled={isCreating || !url.trim() || selectedEvents.length === 0}
                        className="btn-primary text-sm gap-1.5"
                    >
                        {isCreating ? <Loader2 size={14} className="animate-spin" weight="fill" /> : <Webhook size={14} />}
                        {t('common.create')}
                    </button>
                </div>
            </div>
        </Modal>
    );
}
