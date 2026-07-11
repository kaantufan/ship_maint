import { useState, useRef, useEffect, KeyboardEvent } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { CircleNotch as Loader2, Check, X } from '@phosphor-icons/react';

interface InlineEditProps {
  value: string;
  onSave: (value: string) => Promise<void>;
  onCancel?: () => void;
  type?: 'text' | 'email';
  className?: string;
  disabled?: boolean;
}

export default function InlineEdit({
  value,
  onSave,
  onCancel,
  type = 'text',
  className = '',
  disabled = false
}: InlineEditProps) {
  const { t } = useTranslation();
  const [isEditing, setIsEditing] = useState(false);
  const [editValue, setEditValue] = useState(value);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [isEditing]);

  // Click outside to cancel
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsEditing(false);
        setEditValue(value);
        setError(null);
        onCancel?.();
      }
    };
    if (isEditing) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [isEditing, onCancel, value]);

  const handleDoubleClick = () => {
    if (disabled) return;
    setIsEditing(true);
    setEditValue(value);
    setError(null);
  };

  const handleSave = async () => {
    if (editValue.trim() === value) {
      setIsEditing(false);
      return;
    }
    setIsSaving(true);
    setError(null);
    try {
      await onSave(editValue.trim());
      setIsEditing(false);
    } catch (err: any) {
      setError(err.message || t('inlineEdit.saveFailed'));
    } finally {
      setIsSaving(false);
    }
  };

  const handleCancel = () => {
    setIsEditing(false);
    setEditValue(value);
    setError(null);
    onCancel?.();
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleSave();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      handleCancel();
    }
  };

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <AnimatePresence mode="wait">
        {isEditing ? (
          <motion.div
            key="editing"
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.95 }}
            className="flex items-center gap-1"
          >
            <input
              ref={inputRef}
              type={type}
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={isSaving}
              className="input text-sm py-1 px-2 w-full"
            />
            <button
              onClick={handleSave}
              disabled={isSaving}
              className="p-1 rounded bg-n-ok/20 text-n-ok hover:bg-n-ok/30"
              aria-label={t('common.save')}
            >
              {isSaving ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
            </button>
            <button
              onClick={handleCancel}
              disabled={isSaving}
              className="p-1 rounded bg-n-crit/20 text-n-crit hover:bg-n-crit/30"
              aria-label={t('common.cancel')}
            >
              <X size={14} />
            </button>
          </motion.div>
        ) : (
          <motion.div
            key="display"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onDoubleClick={handleDoubleClick}
            className={`hover:bg-n-panel-alt/50 rounded px-1 py-0.5 transition-colors group ${disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`}
            title={disabled ? t('inlineEdit.disabledHint', 'Editing disabled') : t('inlineEdit.hint')}
          >
            <span className="text-n-text">{value}</span>
            <span className="ml-2 text-n-muted opacity-0 group-hover:opacity-100 text-xs">
              ✎
            </span>
          </motion.div>
        )}
      </AnimatePresence>
      {error && (
        <div className="absolute top-full left-0 mt-1 text-xs text-n-crit bg-n-crit/10 px-2 py-1 rounded">
          {error}
        </div>
      )}
    </div>
  );
}
