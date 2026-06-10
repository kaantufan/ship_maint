import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { motion, AnimatePresence } from 'framer-motion';
import { ChatCircle as MessageCircle, X, Sparkle, ChatText as MessageSquarePlus } from '@phosphor-icons/react';
import { OPEN_CHAT_EVENT } from './chat/ChatLauncher';
import { OPEN_FEEDBACK_EVENT } from './FeedbackWidget';
import { useChatStore } from '../store/chatStore';

/**
 * AssistantDock (v7.4 A9) — single FAB replacing the two identical stacked
 * FABs (AI chat + feedback). Click opens a 2-option speed dial; the panels
 * themselves still live in ChatLauncher / FeedbackWidget (hideTrigger mode)
 * and are opened via window events.
 */
export default function AssistantDock() {
    const { t } = useTranslation();
    const [dialOpen, setDialOpen] = useState(false);
    const dockRef = useRef<HTMLDivElement>(null);
    const chatOpen = useChatStore((s) => s.isChatOpen);

    useEffect(() => {
        if (!dialOpen) return;
        const onClickOutside = (e: MouseEvent) => {
            if (dockRef.current && !dockRef.current.contains(e.target as Node)) setDialOpen(false);
        };
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setDialOpen(false);
        };
        document.addEventListener('mousedown', onClickOutside);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onClickOutside);
            document.removeEventListener('keydown', onKey);
        };
    }, [dialOpen]);

    const openChat = () => {
        setDialOpen(false);
        window.dispatchEvent(new Event(OPEN_CHAT_EVENT));
    };
    const openFeedback = () => {
        setDialOpen(false);
        window.dispatchEvent(new Event(OPEN_FEEDBACK_EVENT));
    };

    // While the chat panel is open its own close control takes over; hide the dock.
    if (chatOpen) return null;

    return (
        <div ref={dockRef} className="fixed z-50 bottom-20 sm:bottom-6 right-4 sm:right-6 flex flex-col items-end gap-2.5">
            <AnimatePresence>
                {dialOpen && (
                    <motion.div
                        initial={{ opacity: 0, y: 8, scale: 0.95 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 8, scale: 0.95 }}
                        transition={{ duration: 0.15 }}
                        className="flex flex-col items-end gap-2"
                    >
                        <button
                            onClick={openChat}
                            className="flex items-center gap-2.5 pl-4 pr-3 py-2.5 rounded-full bg-n-panel border border-n-border shadow-lg hover:bg-n-panel-alt transition-colors"
                        >
                            <span className="text-sm font-medium text-n-text">{t('assistant.aiAssistant', 'AI Assistant')}</span>
                            <span className="w-8 h-8 rounded-full flex items-center justify-center" style={{ background: 'rgb(var(--n-accent))' }}>
                                <Sparkle size={16} className="text-white" weight="fill" />
                            </span>
                        </button>
                        <button
                            onClick={openFeedback}
                            className="flex items-center gap-2.5 pl-4 pr-3 py-2.5 rounded-full bg-n-panel border border-n-border shadow-lg hover:bg-n-panel-alt transition-colors"
                        >
                            <span className="text-sm font-medium text-n-text">{t('assistant.feedback', 'Send Feedback')}</span>
                            <span className="w-8 h-8 rounded-full flex items-center justify-center bg-n-panel-alt">
                                <MessageSquarePlus size={16} className="text-n-accent" />
                            </span>
                        </button>
                    </motion.div>
                )}
            </AnimatePresence>

            <button
                type="button"
                onClick={() => setDialOpen((p) => !p)}
                aria-label={t('assistant.dockLabel', 'Assistant')}
                aria-expanded={dialOpen}
                className="w-12 h-12 sm:w-14 sm:h-14 rounded-full btn-accent shadow-lg shadow-n-accent/25 flex items-center justify-center hover:scale-105 active:scale-95 transition-transform"
            >
                {dialOpen ? <X className="w-5 h-5 sm:w-6 sm:h-6" /> : <MessageCircle className="w-5 h-5 sm:w-6 sm:h-6" />}
            </button>
        </div>
    );
}
