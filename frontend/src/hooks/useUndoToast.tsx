import { toast } from 'react-hot-toast';
import { useCallback } from 'react';

interface UndoOptions {
    message: string;
    onUndo: () => Promise<void> | void;
    onConfirm?: () => Promise<void> | void;
    duration?: number;
}

export function useUndoToast() {
    const showUndo = useCallback(({ message, onUndo, onConfirm, duration = 5000 }: UndoOptions) => {
        const undoableToast = toast.custom((t) => {
            const visibleClass = t.visible ? 'animate-enter' : 'animate-leave';
            return (
                <div className={`${visibleClass} max-w-md w-full bg-n-panel shadow-xl rounded-xl pointer-events-auto flex items-center p-4 border border-n-border`}>
                    <div className="flex-1">
                        <p className="text-sm text-n-text">{message}</p>
                        <p className="text-xs text-n-muted mt-1">Undo available for {Math.ceil(duration / 1000)}s</p>
                    </div>
                    <button
                        onClick={() => {
                            toast.dismiss(t.id);
                            const result = onUndo();
                            if (result instanceof Promise) {
                                result.catch(console.error);
                            }
                        }}
                        className="ml-4 px-3 py-1.5 text-sm font-medium text-n-accent bg-n-accent/10 rounded-lg hover:bg-n-accent/20 transition-colors"
                    >
                        Undo
                    </button>
                </div>
            );
        }, {
            duration,
            position: 'bottom-center',
        });

        if (onConfirm) {
            setTimeout(() => {
                const result = onConfirm();
                if (result instanceof Promise) {
                    result.catch(console.error);
                }
            }, duration);
        }

        return undoableToast;
    }, []);

    return { showUndo };
}
