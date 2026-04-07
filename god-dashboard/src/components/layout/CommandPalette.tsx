import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import {
  LayoutDashboard,
  Building2,
  Users,
  BarChart3,
  AlertTriangle,
  MessageSquare,
  Shield,
  Bell,
  Settings,
  Search,
} from 'lucide-react';

const pages = [
  { label: 'Dashboard', icon: LayoutDashboard, path: '/' },
  { label: 'Companies', icon: Building2, path: '/companies' },
  { label: 'Personnel', icon: Users, path: '/personnel' },
  { label: 'Analytics', icon: BarChart3, path: '/analytics' },
  { label: 'Errors', icon: AlertTriangle, path: '/errors' },
  { label: 'Feedback', icon: MessageSquare, path: '/feedback' },
  { label: 'Audit', icon: Shield, path: '/audit' },
  { label: 'Notifications', icon: Bell, path: '/notifications' },
  { label: 'Settings', icon: Settings, path: '/settings' },
] as const;

export const CommandPalette: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();

  const filtered = pages.filter((p) =>
    p.label.toLowerCase().includes(query.toLowerCase()),
  );

  // Open / close with Ctrl+K / Cmd+K
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        setOpen((v) => !v);
      }
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  // Focus input when opened
  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const selectItem = useCallback(
    (path: string) => {
      navigate(path);
      setOpen(false);
    },
    [navigate],
  );

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((i) => (i + 1) % filtered.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((i) => (i - 1 + filtered.length) % filtered.length);
    } else if (e.key === 'Enter' && filtered[selectedIndex]) {
      selectItem(filtered[selectedIndex].path);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-start justify-center pt-[20vh]"
      onClick={() => setOpen(false)}
    >
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm animate-fade-in" />

      {/* Modal */}
      <div
        className="relative w-full max-w-xl rounded-2xl bg-n-panel border border-n-border/50 shadow-elevated animate-scale-in overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search Input */}
        <div className="flex items-center gap-3 border-b border-n-border/20">
          <Search className="w-5 h-5 text-n-muted ml-4 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder="Type a command or search..."
            className="w-full bg-transparent px-4 py-3 text-sm text-n-text placeholder:text-n-muted outline-none"
          />
          <kbd className="hidden sm:inline-flex items-center gap-0.5 rounded bg-n-panel-alt px-1.5 py-0.5 text-[10px] font-medium text-n-muted mr-4 shrink-0">
            ESC
          </kbd>
        </div>

        {/* Results */}
        <div className="max-h-80 overflow-y-auto p-2">
          {filtered.length > 0 && (
            <div className="px-3 py-2">
              <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-n-muted">
                Pages
              </span>
            </div>
          )}

          {filtered.map((item, idx) => (
            <button
              key={item.path}
              onClick={() => selectItem(item.path)}
              className={clsx(
                'flex items-center gap-3 w-full px-3 py-2.5 rounded-xl text-sm cursor-pointer transition-colors duration-150',
                idx === selectedIndex
                  ? 'bg-n-accent/10 text-n-accent'
                  : 'text-n-text-sub hover:text-n-text hover:bg-n-panel-alt/50',
              )}
            >
              <item.icon className="w-4 h-4 shrink-0" />
              <span>{item.label}</span>
            </button>
          ))}

          {filtered.length === 0 && (
            <p className="px-3 py-6 text-sm text-n-muted text-center">
              No results found.
            </p>
          )}

          {/* Recent section */}
          {query === '' && (
            <>
              <div className="h-px bg-n-border/20 my-2" />
              <div className="px-3 py-2">
                <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-n-muted">
                  Recent
                </span>
              </div>
              <p className="px-3 py-3 text-xs text-n-muted">
                No recent items.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
