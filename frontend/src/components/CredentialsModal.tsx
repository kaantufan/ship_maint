import { useState } from 'react';
import { motion } from 'framer-motion';
import { Copy, CheckCircle as CheckCircle2, Warning as AlertTriangle } from '@phosphor-icons/react';
import { useTranslation, Trans } from 'react-i18next';
import Modal from './Modal';
import { lowerCase } from '../lib/format';

interface CredentialsModalProps {
    isOpen: boolean;
    onClose: () => void;
    credentials: {
        name: string;
        username: string;
        password: string;
        email: string;
    } | null;
}

export default function CredentialsModal({ isOpen, onClose, credentials }: CredentialsModalProps) {
    const { t } = useTranslation();
    const [copiedField, setCopiedField] = useState<string | null>(null);

    if (!credentials) return null;

    const copyToClipboard = async (text: string, field: string) => {
        try {
            await navigator.clipboard.writeText(text);
            setCopiedField(field);
            setTimeout(() => setCopiedField(null), 2000);
        } catch {
            // Fallback for older browsers
            const textarea = document.createElement('textarea');
            textarea.value = text;
            document.body.appendChild(textarea);
            textarea.select();
            document.execCommand('copy');
            document.body.removeChild(textarea);
            setCopiedField(field);
            setTimeout(() => setCopiedField(null), 2000);
        }
    };

    const copyAll = () => {
        const text = `Username: ${credentials.username}\nPassword: ${credentials.password}`;
        copyToClipboard(text, 'all');
    };

    return (
        <Modal isOpen={isOpen} onClose={onClose} title={t('personnel.credentials.title')} size="md">
            <div className="space-y-5">
                {/* Success header */}
                <div className="flex items-center gap-3 p-4 rounded-lg" style={{ background: 'rgba(34, 197, 94, 0.08)', border: '1px solid rgba(34, 197, 94, 0.15)' }}>
                    <CheckCircle2 className="w-5 h-5 text-n-ok flex-shrink-0" />
                    <p className="text-sm text-n-text">
                        <Trans i18nKey="personnel.credentials.added" values={{ name: credentials.name }} components={{ strong: <strong /> }} />
                    </p>
                </div>

                {/* Credentials */}
                <div className="space-y-3">
                    <CredentialField
                        label={t('personnel.credentials.username')}
                        value={credentials.username}
                        onCopy={() => copyToClipboard(credentials.username, 'username')}
                        copied={copiedField === 'username'}
                    />
                    <CredentialField
                        label={t('auth.password')}
                        value={credentials.password}
                        onCopy={() => copyToClipboard(credentials.password, 'password')}
                        copied={copiedField === 'password'}
                    />
                </div>

                {/* Warning */}
                <motion.div
                    className="flex items-start gap-3 p-4 rounded-lg"
                    style={{ background: 'rgba(245, 158, 11, 0.08)', border: '1px solid rgba(245, 158, 11, 0.15)' }}
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.2 }}
                >
                    <AlertTriangle className="w-5 h-5 text-n-warn flex-shrink-0 mt-0.5" />
                    <div>
                        <p className="text-sm font-semibold text-n-warn">{t('personnel.credentials.warnTitle')}</p>
                        <p className="text-xs text-n-muted mt-1">
                            {t('personnel.credentials.warnBody', { email: credentials.email })}
                        </p>
                    </div>
                </motion.div>

                {/* Actions */}
                <div className="flex justify-end gap-3 pt-2">
                    <button onClick={copyAll} className="btn-secondary text-sm">
                        <Copy className="w-3.5 h-3.5 mr-1.5" />
                        {copiedField === 'all' ? t('common.copied') : t('personnel.credentials.copyAll')}
                    </button>
                    <button onClick={onClose} className="btn-primary text-sm">
                        {t('common.done')}
                    </button>
                </div>
            </div>
        </Modal>
    );
}

function CredentialField({
    label,
    value,
    onCopy,
    copied,
}: {
    label: string;
    value: string;
    onCopy: () => void;
    copied: boolean;
}) {
    const { t } = useTranslation();
    return (
        <div className="flex items-center justify-between p-3 rounded-lg" style={{ background: 'rgb(var(--n-panel-alt))', border: '1px solid var(--n-stroke-soft)' }}>
            <div>
                <p className="text-[10px] uppercase tracking-wider font-semibold text-n-muted">{label}</p>
                <p className="text-sm font-mono font-semibold text-n-text mt-0.5">{value}</p>
            </div>
            <button
                onClick={onCopy}
                className="p-2 rounded-lg text-n-muted hover:text-n-accent-light hover:bg-n-accent/10 transition-colors duration-200"
                title={t('common.copyField', { field: lowerCase(label) })}
            >
                {copied ? (
                    <CheckCircle2 className="w-4 h-4 text-n-ok" />
                ) : (
                    <Copy className="w-4 h-4" />
                )}
            </button>
        </div>
    );
}
