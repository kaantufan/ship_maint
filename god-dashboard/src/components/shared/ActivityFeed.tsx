import React from 'react';
import clsx from 'clsx';
import type { LucideIcon } from 'lucide-react';

interface ActivityItem {
  id: string;
  icon: LucideIcon;
  description: string;
  timestamp: string;
  user?: string;
  company?: string;
}

interface ActivityFeedProps {
  items: ActivityItem[];
  className?: string;
}

const relativeTime = (timestamp: string): string => {
  const diff = Date.now() - new Date(timestamp).getTime();
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(timestamp).toLocaleDateString();
};

export const ActivityFeed: React.FC<ActivityFeedProps> = ({ items, className }) => {
  return (
    <div className={clsx('flex flex-col', className)}>
      {items.map((item) => {
        const Icon = item.icon;

        return (
          <div key={item.id} className="flex gap-3 py-2.5 border-b border-[color:var(--cm-outline-variant)]/30 last:border-b-0">
            {/* Icon */}
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-teal-100 to-teal-50 dark:from-teal-900/40 dark:to-teal-800/20 flex items-center justify-center flex-shrink-0">
              <Icon className="w-4 h-4 text-teal-600 dark:text-teal-400" />
            </div>

            {/* Content */}
            <div className="min-w-0 flex-1">
              <p className="text-sm text-[color:var(--cm-on-surface)] leading-snug">
                {item.description}
              </p>
              <div className="flex items-center gap-2 mt-1">
                <span className="text-xs text-[color:var(--cm-on-surface-variant)]">{relativeTime(item.timestamp)}</span>
                {item.user && (
                  <>
                    <span className="text-xs text-[color:var(--cm-on-surface-variant)] opacity-40">|</span>
                    <span className="text-xs text-[color:var(--cm-on-surface-variant)]">{item.user}</span>
                  </>
                )}
                {item.company && (
                  <>
                    <span className="text-xs text-[color:var(--cm-on-surface-variant)] opacity-40">|</span>
                    <span className="text-xs text-[color:var(--cm-on-surface-variant)]">{item.company}</span>
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
};
