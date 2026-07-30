import { useTranslation } from 'react-i18next';
import { useState, useRef, useEffect, type FormEvent } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  X,
  Minus,
  PaperPlaneRight as Send,
  Question as HelpCircle,
  BookOpenText as BookOpen,
  Wrench,
  CaretDown as ChevronDown,
  CaretUp as ChevronUp,
} from '@phosphor-icons/react';
import { useAIChat, type ChatSourceCitation } from '../../hooks/useAIChat';

type ChatbotType = 'HELP' | 'MANUAL' | 'MAINTENANCE';

interface ChatPanelProps {
  isOpen: boolean;
  onClose: () => void;
  chatbotType: ChatbotType;
  onChangeChatbotType?: (type: ChatbotType) => void;
  showTypeSelector?: boolean;
  groundedChatEnabled?: boolean;
}

// CHATBOT_META resolved inside component for i18n

function ConfidenceBadge({ confidence }: { confidence?: number }) {
  const { t } = useTranslation();
  if (confidence == null) return null;
  const color =
    confidence > 0.8
      ? 'bg-n-ok'
      : confidence >= 0.6
        ? 'bg-n-warn'
        : 'bg-n-crit';
  return (
    <span
      className={`inline-block w-2 h-2 rounded-full ${color} ml-2`}
      title={t('chat.confidenceTooltip', { percent: Math.round(confidence * 100) })}
    />
  );
}

function SourcesSection({
  sources,
}: {
  sources?: ChatSourceCitation[];
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (!sources || sources.length === 0) return null;

  const boundedSnippet = (content: string) => (
    content.length <= 240 ? content : `${content.slice(0, 239).trimEnd()}…`
  );

  return (
    <div className="mt-1">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="text-xs text-n-muted hover:text-n-text-sub flex items-center gap-1"
      >
        {t('chat.sources')} ({sources.length})
        {open ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
      </button>
      {open && (
        <div className="mt-1 space-y-1">
          {sources.map((s, i) => (
            <div
              key={`${s.sourceDocument ?? 'document'}:${s.pageStart ?? s.pageNumber ?? 'source'}:${i}`}
              className="text-xs bg-n-panel border border-n-border rounded p-2 text-n-text-sub"
            >
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 mb-1">
                <span className="font-medium text-n-text">
                  {s.sourceDocument || t('chat.citationDocument')}
                </span>
                {s.pageStart != null && s.pageEnd != null ? (
                  <span className="text-n-muted">
                    {s.pageStart === s.pageEnd
                      ? t('chat.citationPage', { page: s.pageStart })
                      : t('chat.citationPageRange', {
                          start: s.pageStart,
                          end: s.pageEnd,
                        })}
                  </span>
                ) : s.pageNumber != null ? (
                  <span className="text-n-muted">
                    {t('chat.citationPage', { page: s.pageNumber })}
                  </span>
                ) : null}
                <span className="text-n-muted">
                  [{Math.round(Math.max(0, Math.min(1, s.similarity)) * 100)}%]
                </span>
              </div>
              <p className="break-words">{boundedSnippet(s.content)}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function TypingIndicator() {
  return (
    <div className="flex items-center gap-1 px-4 py-2">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="w-2 h-2 bg-n-muted rounded-full animate-pulse"
          style={{ animationDelay: `${i * 150}ms` }}
        />
      ))}
    </div>
  );
}

export default function ChatPanel({
  isOpen,
  onClose,
  chatbotType,
  onChangeChatbotType,
  showTypeSelector = false,
  groundedChatEnabled = false,
}: ChatPanelProps) {
  const { t } = useTranslation();
  const CHATBOT_META: Record<ChatbotType, { label: string; tab: string; icon: React.ComponentType<{ className?: string }> }> = {
    HELP: { label: t('chat.helpAssistant'), tab: t('chat.tabHelp'), icon: HelpCircle },
    MANUAL: { label: t('chat.manualAssistant'), tab: t('chat.tabManual'), icon: BookOpen },
    MAINTENANCE: { label: t('chat.maintenanceAssistant'), tab: t('chat.tabMaintenance'), icon: Wrench },
  };
  const effectiveChatbotType = groundedChatEnabled ? chatbotType : 'HELP';
  const availableChatbotTypes: ChatbotType[] = groundedChatEnabled
    ? ['HELP', 'MANUAL', 'MAINTENANCE']
    : ['HELP'];
  const { messages, sendMessage, clearChat, isLoading } = useAIChat(
    effectiveChatbotType,
    { groundedChatEnabled },
  );
  const [input, setInput] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Auto-scroll on new messages
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isLoading]);

  // Focus input when panel opens, and re-focus after loading completes.
  // Defense-in-depth: handles edge cases like error responses or aborted streams
  // where the loading flag flips but the submit handler didn't manually re-focus.
  useEffect(() => {
    if (isOpen) inputRef.current?.focus();
  }, [isOpen]);

  useEffect(() => {
    if (!isLoading && isOpen) inputRef.current?.focus();
  }, [isLoading, isOpen]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || isLoading) return;
    sendMessage(trimmed);
    setInput('');
    // Re-focus immediately after clearing the input. The isLoading effect
    // handles the case where focus is lost during the async loading period.
    inputRef.current?.focus();
  };

  const meta = CHATBOT_META[effectiveChatbotType];
  const Icon = meta.icon;

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0, y: 40, scale: 0.95 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 40, scale: 0.95 }}
          transition={{ duration: 0.2, ease: 'easeOut' }}
          className="fixed bottom-20 right-4 sm:bottom-6 sm:right-6 z-50
            w-[calc(100vw-2rem)] sm:w-[380px] max-h-[calc(100vh-6rem)] sm:max-h-[600px]
            bg-n-panel border border-n-border rounded-2xl shadow-dropdown
            flex flex-col overflow-hidden"
        >
          {/* Header */}
          <div className="flex items-center justify-between px-4 py-3 border-b border-n-border bg-n-panel-alt">
            <div className="flex items-center gap-2">
              <Icon className="w-5 h-5 text-n-accent" />
              <span className="font-semibold text-n-text text-sm">{meta.label}</span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={onClose}
                className="p-1 rounded hover:bg-n-panel text-n-muted hover:text-n-text transition-colors"
                aria-label={t('chat.minimizeAria')}
              >
                <Minus className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={onClose}
                className="p-1 rounded hover:bg-n-panel text-n-muted hover:text-n-text transition-colors"
                aria-label={t('common.close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Type Selector Tabs */}
          {showTypeSelector && onChangeChatbotType && (
            <>
            <div className="flex border-b border-n-border bg-n-panel-alt">
              {availableChatbotTypes.map((type) => {
                const m = CHATBOT_META[type];
                const TabIcon = m.icon;
                const active = type === chatbotType;
                return (
                  <button
                    key={type}
                    type="button"
                    onClick={() => onChangeChatbotType(type)}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-2 text-xs font-medium transition-colors
                      ${active ? 'border-b-2 border-n-accent text-n-accent' : 'text-n-muted hover:text-n-text-sub'}`}
                  >
                    <TabIcon className="w-3.5 h-3.5" />
                    {m.tab}
                  </button>
                );
              })}
            </div>
            {!groundedChatEnabled && (
              <p className="px-3 py-2 text-xs text-n-muted border-b border-n-border bg-n-panel-alt">
                {t('chat.groundedUnavailable')}
              </p>
            )}
            </>
          )}

          {/* Messages Area */}
          <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3 min-h-0">
            {messages.length === 0 && (
              <div className="flex flex-col items-center justify-center h-full text-center py-8">
                <Icon className="w-10 h-10 text-n-muted mb-3" />
                <p className="text-sm text-n-muted">
                  {t('chat.askAbout')}{' '}
                  {effectiveChatbotType === 'HELP'
                    ? t('chat.scopeHelp')
                    : effectiveChatbotType === 'MANUAL'
                      ? t('chat.scopeManual')
                      : t('chat.scopeMaintenance')}
                  .
                </p>
              </div>
            )}

            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[85%] text-sm leading-relaxed ${
                    msg.role === 'user'
                      ? 'bg-n-accent text-white rounded-2xl rounded-br-md px-4 py-2'
                      : 'bg-n-panel-alt border border-n-border rounded-2xl rounded-bl-md px-4 py-2 text-n-text'
                  }`}
                >
                  <p className="whitespace-pre-wrap break-words">{msg.content}</p>
                  {msg.role === 'assistant' && (
                    <>
                      <ConfidenceBadge confidence={msg.confidence} />
                      <SourcesSection sources={msg.sources} />
                    </>
                  )}
                </div>
              </div>
            ))}

            {isLoading && (
              <div className="flex justify-start">
                <div className="bg-n-panel-alt border border-n-border rounded-2xl rounded-bl-md">
                  <TypingIndicator />
                </div>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>

          {/* Input Area */}
          <div className="border-t border-n-border px-3 py-2 bg-n-panel-alt">
            <form onSubmit={handleSubmit} className="flex items-center gap-2">
              <input
                ref={inputRef}
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={t('chat.inputPlaceholder')}
                readOnly={isLoading}
                className={`flex-1 min-h-[44px] bg-n-panel border border-n-border rounded-xl px-3 py-2 text-sm
                  text-n-text placeholder:text-n-muted focus:outline-none focus:border-n-accent
                  transition-colors ${isLoading ? 'opacity-50 cursor-not-allowed' : ''}`}
              />
              <button
                type="submit"
                disabled={isLoading || !input.trim()}
                className="btn-accent p-2.5 rounded-xl disabled:opacity-40 transition-opacity"
                aria-label={t('chat.sendAria')}
              >
                <Send className="w-4 h-4" />
              </button>
            </form>

            {/* Footer */}
            {messages.length > 0 && (
              <div className="text-center mt-1.5">
                <button
                  type="button"
                  onClick={clearChat}
                  className="text-xs text-n-muted hover:text-n-text-sub transition-colors"
                >
                  {t('chat.clearHistory')}
                </button>
              </div>
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
