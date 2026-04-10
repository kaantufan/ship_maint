import { useState, useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { motion, AnimatePresence } from 'framer-motion';
import {
  X, CaretLeft as ChevronLeft, CaretRight as ChevronRight, MagnifyingGlassPlus as ZoomIn, DownloadSimple as Download,
  Trash, PencilSimple as Edit3, Check, Image as ImageIcon
} from '@phosphor-icons/react';

interface MediaItem {
  id: string;
  url: string;
  caption?: string;
  type?: 'image' | 'video';
  fileName?: string;
  createdAt?: string;
}

interface MediaGalleryProps {
  items: MediaItem[];
  onDelete?: (id: string) => void;
  onCaptionUpdate?: (id: string, caption: string) => void;
  className?: string;
  readOnly?: boolean;
}

export default function MediaGallery({
  items,
  onDelete,
  onCaptionUpdate,
  className,
  readOnly = false,
}: MediaGalleryProps) {
  const { t } = useTranslation();
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [editingCaption, setEditingCaption] = useState<string | null>(null);
  const [captionValue, setCaptionValue] = useState('');

  const isOpen = lightboxIndex !== null;
  const currentItem = isOpen ? items[lightboxIndex] : null;

  const openLightbox = (index: number) => setLightboxIndex(index);
  const closeLightbox = () => {
    setLightboxIndex(null);
    setEditingCaption(null);
  };

  const goNext = useCallback(() => {
    if (lightboxIndex === null) return;
    setLightboxIndex((lightboxIndex + 1) % items.length);
    setEditingCaption(null);
  }, [lightboxIndex, items.length]);

  const goPrev = useCallback(() => {
    if (lightboxIndex === null) return;
    setLightboxIndex((lightboxIndex - 1 + items.length) % items.length);
    setEditingCaption(null);
  }, [lightboxIndex, items.length]);

  // Keyboard navigation
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeLightbox();
      if (e.key === 'ArrowRight') goNext();
      if (e.key === 'ArrowLeft') goPrev();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, goNext, goPrev]);

  const handleDownload = (item: MediaItem) => {
    const a = document.createElement('a');
    a.href = item.url;
    a.download = item.fileName || `media-${item.id}`;
    a.click();
  };

  const startEditCaption = (item: MediaItem) => {
    setEditingCaption(item.id);
    setCaptionValue(item.caption || '');
  };

  const saveCaption = () => {
    if (editingCaption && onCaptionUpdate) {
      onCaptionUpdate(editingCaption, captionValue);
    }
    setEditingCaption(null);
  };

  if (items.length === 0) {
    return (
      <div className={`flex flex-col items-center justify-center py-8 text-[rgb(var(--n-muted))] ${className}`}>
        <ImageIcon className="w-10 h-10 mb-2 opacity-40" />
        <p className="text-sm">{t('media.noPhotos')}</p>
      </div>
    );
  }

  return (
    <>
      {/* Thumbnail Grid */}
      <div className={`grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-2 ${className}`}>
        {items.map((item, index) => (
          <div key={item.id} className="relative group aspect-square rounded-lg overflow-hidden cursor-pointer">
            {item.type === 'video' ? (
              <video
                src={item.url}
                className="w-full h-full object-cover"
                muted
                preload="metadata"
                onClick={() => openLightbox(index)}
              />
            ) : (
              <img
                src={item.url}
                alt={item.caption || ''}
                className="w-full h-full object-cover"
                onClick={() => openLightbox(index)}
                loading="lazy"
              />
            )}

            {/* Hover overlay */}
            <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
              <button
                onClick={() => openLightbox(index)}
                className="p-1.5 rounded-full bg-white/20 hover:bg-white/30 text-white"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
              {!readOnly && onDelete && (
                <button
                  onClick={(e) => { e.stopPropagation(); onDelete(item.id); }}
                  className="p-1.5 rounded-full bg-red-500/40 hover:bg-red-500/60 text-white"
                >
                  <Trash className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Caption badge */}
            {item.caption && (
              <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/60 to-transparent px-2 py-1">
                <p className="text-[10px] text-white truncate">{item.caption}</p>
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Lightbox Overlay */}
      <AnimatePresence>
        {isOpen && currentItem && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[100] bg-black/95 flex flex-col"
            onClick={closeLightbox}
          >
            {/* Top bar */}
            <div
              className="flex items-center justify-between p-4 text-white"
              onClick={(e) => e.stopPropagation()}
            >
              <span className="text-sm text-white/60">
                {lightboxIndex! + 1} / {items.length}
              </span>
              <div className="flex items-center gap-2">
                <button onClick={() => handleDownload(currentItem)} className="p-2 hover:bg-white/10 rounded-lg" title={t('common.export')}>
                  <Download className="w-5 h-5" />
                </button>
                {!readOnly && onCaptionUpdate && (
                  <button onClick={() => startEditCaption(currentItem)} className="p-2 hover:bg-white/10 rounded-lg" title={t('common.edit')}>
                    <Edit3 className="w-5 h-5" />
                  </button>
                )}
                {!readOnly && onDelete && (
                  <button onClick={() => { onDelete(currentItem.id); closeLightbox(); }} className="p-2 hover:bg-red-500/30 rounded-lg text-red-400" title={t('common.delete')}>
                    <Trash className="w-5 h-5" />
                  </button>
                )}
                <button onClick={closeLightbox} className="p-2 hover:bg-white/10 rounded-lg">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Main media area */}
            <div
              className="flex-1 flex items-center justify-center relative min-h-0"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Nav buttons */}
              {items.length > 1 && (
                <>
                  <button
                    onClick={goPrev}
                    className="absolute left-4 p-3 rounded-full bg-white/10 hover:bg-white/20 text-white z-10"
                  >
                    <ChevronLeft className="w-6 h-6" />
                  </button>
                  <button
                    onClick={goNext}
                    className="absolute right-4 p-3 rounded-full bg-white/10 hover:bg-white/20 text-white z-10"
                  >
                    <ChevronRight className="w-6 h-6" />
                  </button>
                </>
              )}

              {/* Content */}
              <AnimatePresence mode="wait">
                <motion.div
                  key={currentItem.id}
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.95 }}
                  transition={{ duration: 0.2 }}
                  className="max-w-[90vw] max-h-[70vh]"
                >
                  {currentItem.type === 'video' ? (
                    <video
                      src={currentItem.url}
                      controls
                      className="max-w-full max-h-[70vh] rounded-lg"
                      autoPlay
                    />
                  ) : (
                    <img
                      src={currentItem.url}
                      alt={currentItem.caption || ''}
                      className="max-w-full max-h-[70vh] object-contain rounded-lg"
                    />
                  )}
                </motion.div>
              </AnimatePresence>
            </div>

            {/* Caption area */}
            <div
              className="p-4 text-center"
              onClick={(e) => e.stopPropagation()}
            >
              {editingCaption === currentItem.id ? (
                <div className="flex items-center justify-center gap-2 max-w-md mx-auto">
                  <input
                    type="text"
                    value={captionValue}
                    onChange={(e) => setCaptionValue(e.target.value)}
                    maxLength={200}
                    className="flex-1 bg-white/10 border border-white/20 rounded-lg px-3 py-2 text-sm text-white placeholder-white/40 focus:outline-none focus:ring-1 focus:ring-white/40"
                    placeholder={t('media.addCaption')}
                    autoFocus
                    onKeyDown={(e) => e.key === 'Enter' && saveCaption()}
                  />
                  <button onClick={saveCaption} className="p-2 bg-white/10 hover:bg-white/20 rounded-lg text-white">
                    <Check className="w-5 h-5" />
                  </button>
                </div>
              ) : (
                <p className="text-sm text-white/60">
                  {currentItem.caption || t('media.noCaption')}
                </p>
              )}
            </div>

            {/* Thumbnail strip */}
            {items.length > 1 && (
              <div
                className="flex justify-center gap-1 pb-4 overflow-x-auto px-4"
                onClick={(e) => e.stopPropagation()}
              >
                {items.map((item, index) => (
                  <button
                    key={item.id}
                    onClick={() => setLightboxIndex(index)}
                    className={`flex-shrink-0 w-12 h-12 rounded-md overflow-hidden border-2 transition-colors ${
                      index === lightboxIndex ? 'border-white' : 'border-transparent opacity-50 hover:opacity-80'
                    }`}
                  >
                    <img
                      src={item.url}
                      alt=""
                      className="w-full h-full object-cover"
                      loading="lazy"
                    />
                  </button>
                ))}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
