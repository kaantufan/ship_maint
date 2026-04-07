import React from 'react';
import clsx from 'clsx';
import { X, CheckCircle, AlertTriangle, Info, XCircle } from 'lucide-react';
import { useToastStore, type ToastType } from '@/stores/toastStore';

const toastStyles: Record<ToastType, { icon: React.FC<{ className?: string }>; iconColor: string }> = {
  success: { icon: CheckCircle,    iconColor: 'text-n-ok' },
  error:   { icon: XCircle,        iconColor: 'text-n-crit' },
  info:    { icon: Info,           iconColor: 'text-n-accent' },
  warning: { icon: AlertTriangle,  iconColor: 'text-n-warn' },
};

export const Toast: React.FC = () => {
  const toasts = useToastStore((s) => s.toasts);
  const removeToast = useToastStore((s) => s.removeToast);

  if (toasts.length === 0) return null;

  return (
    <div className="fixed bottom-4 right-4 z-[9999] flex flex-col gap-2 pointer-events-none">
      {toasts.map((toast) => {
        const style = toastStyles[toast.type];
        const Icon = style.icon;

        return (
          <div
            key={toast.id}
            className={clsx(
              'pointer-events-auto flex items-center gap-3 rounded-xl px-4 py-3',
              'bg-n-panel border border-n-border/30 shadow-elevated animate-slide-up',
            )}
          >
            <Icon className={clsx('w-5 h-5 shrink-0', style.iconColor)} />
            <p className="text-sm text-n-text flex-1">{toast.message}</p>
            <button
              onClick={() => removeToast(toast.id)}
              className="shrink-0 text-n-muted hover:text-n-text transition-colors"
              aria-label="Dismiss"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
