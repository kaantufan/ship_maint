import { useState, useCallback, useEffect } from 'react';
import { ChatCircle as MessageCircle, X } from '@phosphor-icons/react';
import { motion, AnimatePresence } from 'framer-motion';
import ChatPanel from './ChatPanel';
import { useChatStore } from '../../store/chatStore';
import { useTranslation } from 'react-i18next';
import { useAICapabilities } from '../../hooks/useAICapabilities';

type ChatbotType = 'HELP' | 'MANUAL' | 'MAINTENANCE';

/** v7.4 A9: AssistantDock opens the chat via this event; own FAB can be hidden. */
export const OPEN_CHAT_EVENT = 'neryth:open-chat';

export default function ChatLauncher({ hideTrigger = false }: { hideTrigger?: boolean }) {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const [chatbotType, setChatbotType] = useState<ChatbotType>('HELP');
  const [hasInteracted, setHasInteracted] = useState(false);
  const setChatOpen = useChatStore((s) => s.setChatOpen);
  const { groundedChatEnabled } = useAICapabilities();

  useEffect(() => {
    if (!groundedChatEnabled) setChatbotType('HELP');
  }, [groundedChatEnabled]);

  const handleToggle = () => {
    const next = !isOpen;
    setIsOpen(next);
    setChatOpen(next);
    if (!hasInteracted) setHasInteracted(true);
  };

  useEffect(() => {
    const open = () => {
      setIsOpen(true);
      setChatOpen(true);
      setHasInteracted(true);
    };
    window.addEventListener(OPEN_CHAT_EVENT, open);
    return () => window.removeEventListener(OPEN_CHAT_EVENT, open);
  }, [setChatOpen]);

  const handleClose = useCallback(() => {
    setIsOpen(false);
    setChatOpen(false);
  }, [setChatOpen]);

  return (
    <>
      {/* Chat Panel */}
      <ChatPanel
        isOpen={isOpen}
        onClose={handleClose}
        chatbotType={chatbotType}
        onChangeChatbotType={setChatbotType}
        showTypeSelector
        groundedChatEnabled={groundedChatEnabled}
      />

      {/* Floating Action Button */}
      {!hideTrigger && (
      <AnimatePresence mode="wait">
        <motion.button
          key={isOpen ? 'close' : 'open'}
          initial={{ scale: 0.8, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          exit={{ scale: 0.8, opacity: 0 }}
          transition={{ duration: 0.15 }}
          type="button"
          onClick={handleToggle}
          className="fixed z-50 bottom-20 sm:bottom-6 right-4 sm:right-6
            w-12 h-12 sm:w-14 sm:h-14 rounded-full
            btn-accent shadow-lg
            flex items-center justify-center
            active:translate-y-px transition-transform"
          aria-label={isOpen ? t('chat.closeChatAria') : t('chat.openChatAria')}
        >
          {isOpen ? (
            <X className="w-5 h-5 sm:w-6 sm:h-6" />
          ) : (
            <MessageCircle className="w-5 h-5 sm:w-6 sm:h-6" />
          )}

          {/* Unread indicator — shown when panel is closed and user has interacted */}
          {!isOpen && hasInteracted && (
            <span className="absolute -top-0.5 -right-0.5 w-3 h-3 bg-red-500 rounded-full border-2 border-n-panel" />
          )}
        </motion.button>
      </AnimatePresence>
      )}
    </>
  );
}
