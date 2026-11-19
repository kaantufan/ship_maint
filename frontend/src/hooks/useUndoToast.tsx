import toast from 'react-hot-toast';
import i18next from 'i18next';
import { useCallback } from 'react';

interface UndoOptions {
    message: string;
    onUndo: () => Promise<void> | void;
    onConfirm?: () => Promise<void> | void;
    duration?: number;
}

export function useUndoToast() {
    const showUndo = useCallback(({ message, onUndo, onConfirm, duration = 5000 }: UndoOptions) => {
        let undone = false;
        const undoableToast = toast.custom((t) => {
            const visibleClass = t.visible ? 'animate-enter' : 'animate-leave';
            return (
                <div className={`${visibleClass} max-w-md w-full bg-n-panel shadow-xl rounded-xl pointer-events-auto flex items-center p-4 border border-n-border`}>
                    <div className="flex-1">
                        <p className="text-sm text-n-text">{message}</p>
                        <p className="text-xs text-n-muted mt-1">{i18next.t('undo.availableFor', { seconds: Math.ceil(duration / 1000) })}</p>
                    </div>
                    <button
                        onClick={() => {
                            undone = true;
                            clearTimeout(timer);
                            toast.dismiss(t.id);
                            const result = onUndo();
                            if (result instanceof Promise) {
                                result.catch(console.error);
                            }
                        }}
                        className="ms-4 px-3 py-1.5 text-sm font-medium text-n-accent bg-n-accent/10 rounded-lg hover:bg-n-accent/20 transition-colors"
                    >
                        {i18next.t('undo.undo')}
                    </button>
                </div>
            );
        }, {
            // The toast stays until our own timer fires, so hover-pause or the leave animation can never leave Undo clickable after onConfirm ran.
            duration: Infinity,
            position: 'bottom-center',
        });

        const timer = setTimeout(() => {
            if (undone) return;
            toast.dismiss(undoableToast);
            const result = onConfirm?.();
            if (result instanceof Promise) {
                result.catch(console.error);
            }
        }, duration);

        return undoableToast;
    }, []);

    return { showUndo };
}
