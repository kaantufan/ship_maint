/**
 * ApiIntegrationsSettings — API Keys & Webhooks management panel.
 * Only visible to SYSTEM_ADMIN users on enterprise/pro plans.
 */
import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiKeysAPI, webhooksAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import {
    Key,
    Webhook,
    Plus,
    Trash2,
    Loader2,
    Copy,
    Check,
    AlertTriangle,
    Send,
    ToggleLeft,
    ToggleRight,
    Shield,
    Clock,
    Zap,
} from 'lucide-react';
import toast from 'react-hot-toast';
import Modal from './Modal';
import ConfirmDialog from './ConfirmDialog';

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
        label: 'Certificates', perms: [
            { key: 'read:certificates', label: 'Read' },
            { key: 'write:certificates', label: 'Write' },
        ]
    },
    {
        label: 'Surveys', perms: [
            { key: 'read:surveys', label: 'Read' },
            { key: 'write:surveys', label: 'Write' },
        ]
    },
    {
        label: 'Other', perms: [
            { key: 'read:compliance', label: 'Compliance Read' },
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
    {
        label: 'Certificates',
        events: ['certificate.created', 'certificate.expiring', 'certificate.expired', 'certificate.renewed'],
    },
    {
        label: 'Surveys',
        events: ['survey.scheduled', 'survey.due-soon', 'survey.completed', 'survey.overdue'],
    },
];

// ─── Section toggle ───────────────────────────────────────────────
type Section = 'api-keys' | 'webhooks';

export default function ApiIntegrationsSettings() {
    const [section, setSection] = useState<Section>('api-keys');

    return (
        <div className="space-y-6">
            {/* Header */}
            <div>
                <h3 className="text-lg font-semibold text-n-text flex items-center gap-2">
                    <Zap size={18} className="text-n-accent" />
                    API & Integrations
                </h3>
                <p className="text-sm text-n-muted mt-0.5">
                    Manage API keys and webhook subscriptions
                </p>
            </div>

            {/* Section toggle */}
            <div className="flex gap-1 bg-n-panel-alt rounded-lg p-1 border border-n-border">
                <button
                    onClick={() => setSection('api-keys')}
                    className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all flex-1 justify-center ${
                        section === 'api-keys'
                            ? 'bg-n-panel text-n-text shadow-sm ring-1 ring-n-border'
                            : 'text-n-muted hover:text-n-text-sub'
                    }`}
                >
                    <Key size={16} />
                    API Keys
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
                    Webhooks
                </button>
            </div>

            {section === 'api-keys' && <ApiKeysSection />}
            {section === 'webhooks' && <WebhooksSection />}
        </div>
    );
}

// ═══════════════════════════════════════════════════════════════════
// API Keys Section
// ═══════════════════════════════════════════════════════════════════
function ApiKeysSection() {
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
            toast.success('API key revoked');
            setRevokeId(null);
        },
        onError: () => toast.error('Could not revoke'),
    });

    const copyToClipboard = async (text: string, id?: string) => {
        await navigator.clipboard.writeText(text);
        toast.success('Copied');
        if (id) {
            setCopiedKeyId(id);
            setTimeout(() => setCopiedKeyId(null), 2000);
        }
    };

    if (isLoading) {
        return (
            <div className="flex items-center justify-center py-16">
                <Loader2 className="animate-spin text-n-accent" size={24} />
            </div>
        );
    }

    return (
        <div className="space-y-4">
            <div className="flex items-center justify-between">
                <p className="text-sm text-n-muted">
                    {keys?.length || 0} key(s)
                </p>
                <button
                    onClick={() => setShowCreate(true)}
                    className="btn-primary text-sm gap-1.5"
                >
                    <Plus size={14} />
                    New Key
                </button>
            </div>

            {/* Key newly created — show once */}
            {newKey && (
                <div className="card p-4 border-2 border-n-warn bg-n-warn/10 space-y-3">
                    <div className="flex items-start gap-2">
                        <AlertTriangle size={18} className="text-n-warn mt-0.5 flex-shrink-0" />
                        <div>
                            <p className="text-sm font-semibold text-n-text">
                                Your API Key Has Been Created
                            </p>
                            <p className="text-xs text-n-warn mt-0.5">
                                This key will not be shown again. Store it in a safe place.
                            </p>
                        </div>
                    </div>
                    <div className="flex items-center gap-2">
                        <code className="flex-1 text-xs font-mono bg-n-panel px-3 py-2 rounded-lg border border-n-warn text-n-text select-all break-all">
                            {newKey}
                        </code>
                        <button
                            onClick={() => copyToClipboard(newKey)}
                            className="p-2 text-n-warn hover:bg-n-warn/10 rounded-lg transition-colors duration-200"
                        >
                            <Copy size={16} />
                        </button>
                    </div>
                    <button
                        onClick={() => setNewKey(null)}
                        className="text-xs text-n-warn hover:text-n-warn/80 font-medium"
                    >
                        Got it, close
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
                                                onClick={() => copyToClipboard(key.prefix, key.id)}
                                                className="p-0.5 text-n-muted hover:text-n-accent transition-colors duration-200"
                                            >
                                                {copiedKeyId === key.id ? <Check size={12} /> : <Copy size={12} />}
                                            </button>
                                        </div>
                                    </div>
                                </div>
                                <div className="flex items-center gap-2">
                                    {!key.isActive && (
                                        <span className="badge badge-red text-xs">Revoked</span>
                                    )}
                                    {key.expiresAt && new Date(key.expiresAt) < new Date() && (
                                        <span className="badge badge-red text-xs">Expired</span>
                                    )}
                                    <span className="text-xs text-n-muted">
                                        {key.lastUsedAt
                                            ? `Last: ${new Date(key.lastUsedAt).toLocaleDateString('en-US')}`
                                            : 'Never used'}
                                    </span>
                                    {key.isActive && (
                                        <button
                                            onClick={() => setRevokeId(key.id)}
                                            className="p-1.5 text-n-crit hover:text-n-crit hover:bg-n-crit/10 rounded-lg transition-all"
                                            title="Revoke"
                                        >
                                            <Trash2 size={14} />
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
                                        +{key.permissions.length - 6} more
                                    </span>
                                )}
                            </div>
                        </div>
                    ))}
                </div>
            ) : (
                <div className="card p-8 text-center">
                    <Key size={32} className="mx-auto text-n-muted mb-3" />
                    <p className="text-sm text-n-muted">No API keys yet</p>
                    <p className="text-xs text-n-muted mt-1">Create an API key for ERP or external system integrations</p>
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
                title="Revoke API Key"
                message="This API key will be revoked and can no longer be used. This action cannot be undone."
                confirmText="Revoke"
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
            toast.error('Key name is required');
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
            toast.success('API key created');
        } catch {
            toast.error('Could not create');
        } finally {
            setIsCreating(false);
        }
    };

    return (
        <Modal isOpen onClose={onClose} title="New API Key" size="lg">
            <div className="space-y-5">
                {/* Name */}
                <div>
                    <label className="label">Key Name</label>
                    <input
                        type="text"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        className="input"
                        placeholder="ERP Integration, BI Dashboard..."
                        maxLength={100}
                        autoFocus
                    />
                </div>

                {/* Rate limit */}
                <div>
                    <label className="label flex items-center gap-1.5">
                        <Clock size={14} />
                        Hourly Request Limit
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
                            Permissions
                        </label>
                        <div className="flex items-center gap-2 text-xs">
                            <button onClick={selectAll} className="text-n-accent hover:text-n-accent-light font-medium">
                                Select All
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
                    <button onClick={onClose} className="btn-secondary text-sm">Cancel</button>
                    <button
                        onClick={handleCreate}
                        disabled={isCreating || !name.trim() || selectedPerms.length === 0}
                        className="btn-primary text-sm gap-1.5"
                    >
                        {isCreating ? <Loader2 size={14} className="animate-spin" /> : <Key size={14} />}
                        Create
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
                toast.success(`Test successful (${result.data.statusCode}) — ${result.data.duration}ms`);
            } else {
                toast.error(`Test failed: ${result.data?.error || `HTTP ${result.data?.statusCode}`}`);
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
                <Loader2 className="animate-spin text-n-accent" size={24} />
            </div>
        );
    }

    return (
        <div className="space-y-4">
            <div className="flex items-center justify-between">
                <p className="text-sm text-n-muted">
                    {subscriptions.length} subscription(s)
                </p>
                <button
                    onClick={() => setShowCreate(true)}
                    className="btn-primary text-sm gap-1.5"
                >
                    <Plus size={14} />
                    New Webhook
                </button>
            </div>

            {/* Secret display after creation */}
            {newSecret && (
                <div className="card p-4 border-2 border-n-warn bg-n-warn/10 space-y-3">
                    <div className="flex items-start gap-2">
                        <AlertTriangle size={18} className="text-n-warn mt-0.5 flex-shrink-0" />
                        <div>
                            <p className="text-sm font-semibold text-n-text">
                                Webhook Secret Created
                            </p>
                            <p className="text-xs text-n-warn mt-0.5">
                                This secret will be used for HMAC verification. Store it in a safe place.
                            </p>
                        </div>
                    </div>
                    <div className="flex items-center gap-2">
                        <code className="flex-1 text-xs font-mono bg-n-panel px-3 py-2 rounded-lg border border-n-warn text-n-text select-all break-all">
                            {newSecret}
                        </code>
                        <button
                            onClick={async () => {
                                await navigator.clipboard.writeText(newSecret);
                                toast.success('Copied');
                            }}
                            className="p-2 text-n-warn hover:bg-n-warn/10 rounded-lg transition-colors duration-200"
                        >
                            <Copy size={16} />
                        </button>
                    </div>
                    <button
                        onClick={() => setNewSecret(null)}
                        className="text-xs text-n-warn hover:text-n-warn/80 font-medium"
                    >
                        Got it, close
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
                                                <span className="badge badge-red text-[10px]">Disabled</span>
                                            )}
                                            {sub.failCount > 0 && (
                                                <span className="text-[10px] text-n-warn flex items-center gap-0.5">
                                                    <AlertTriangle size={10} />
                                                    {sub.failCount} error(s)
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
                                        title={sub.isActive ? 'Disable' : 'Enable'}
                                    >
                                        {sub.isActive ? <ToggleRight size={18} className="text-n-accent" /> : <ToggleLeft size={18} />}
                                    </button>
                                    {/* Test */}
                                    <button
                                        onClick={() => handleTest(sub.id)}
                                        disabled={testingId === sub.id}
                                        className="p-1.5 text-n-muted hover:text-n-accent hover:bg-n-accent/10 rounded-lg transition-all"
                                        title="Send Test"
                                    >
                                        {testingId === sub.id ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                                    </button>
                                    {/* Delete */}
                                    <button
                                        onClick={() => setDeleteId(sub.id)}
                                        className="p-1.5 text-n-crit hover:text-n-crit hover:bg-n-crit/10 rounded-lg transition-all"
                                        title="Delete"
                                    >
                                        <Trash2 size={14} />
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
                    <p className="text-sm text-n-muted">No webhook subscriptions yet</p>
                    <p className="text-xs text-n-muted mt-1">Notify external systems about maintenance, work order, and inventory events</p>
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
                title="Delete Webhook"
                message="This webhook subscription will be permanently deleted. This action cannot be undone."
                confirmText="Delete"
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
        <Modal isOpen onClose={onClose} title="New Webhook" size="lg">
            <div className="space-y-5">
                {/* URL */}
                <div>
                    <label className="label">Webhook URL</label>
                    <input
                        type="url"
                        value={url}
                        onChange={(e) => setUrl(e.target.value)}
                        className="input font-mono text-sm"
                        placeholder="https://your-system.com/webhook"
                        autoFocus
                    />
                    <p className="text-xs text-n-muted mt-1">
                        HMAC-SHA256 signed POST requests will be sent to this URL
                    </p>
                </div>

                {/* Events */}
                <div>
                    <label className="label mb-2">Events</label>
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
                    <button onClick={onClose} className="btn-secondary text-sm">Cancel</button>
                    <button
                        onClick={handleCreate}
                        disabled={isCreating || !url.trim() || selectedEvents.length === 0}
                        className="btn-primary text-sm gap-1.5"
                    >
                        {isCreating ? <Loader2 size={14} className="animate-spin" /> : <Webhook size={14} />}
                        Create
                    </button>
                </div>
            </div>
        </Modal>
    );
}
