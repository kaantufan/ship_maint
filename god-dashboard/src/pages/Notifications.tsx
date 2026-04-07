import React, { useState, useCallback } from 'react';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { EmptyState } from '@/components/ui/EmptyState';
import { Tabs } from '@/components/ui/Tabs';
import { relativeTime } from '@/utils/formatters';

/* ---------- types ---------- */

interface NotificationItem {
  id: string;
  type: 'system' | 'company' | 'alert' | 'info';
  title: string;
  message: string;
  isRead: boolean;
  createdAt: string;
}

/* ---------- no placeholder data — notifications come from API or are empty ---------- */

/* ---------- constants ---------- */

const FILTER_TABS = [
  { key: 'all', label: 'All' },
  { key: 'unread', label: 'Unread' },
  { key: 'alert', label: 'System Alerts' },
  { key: 'company', label: 'Company Events' },
];

const typeIconMap: Record<NotificationItem['type'], string> = {
  system: 'settings_suggest',
  company: 'apartment',
  alert: 'warning',
  info: 'info',
};

const typeColorMap: Record<NotificationItem['type'], string> = {
  system: 'text-blue-500',
  company: 'text-emerald-500',
  alert: 'text-red-500',
  info: 'text-amber-500',
};

const typeBackgroundMap: Record<NotificationItem['type'], string> = {
  system: 'bg-blue-500/10',
  company: 'bg-emerald-500/10',
  alert: 'bg-red-500/10',
  info: 'bg-amber-500/10',
};

/* ---------- skeleton ---------- */

const Skeleton: React.FC<{ className?: string }> = ({ className = '' }) => (
  <div className={`animate-pulse rounded-xl bg-n-panel-alt ${className}`} />
);

/* ---------- component ---------- */

const Notifications: React.FC = () => {
  const [filter, setFilter] = useState('all');
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [showModal, setShowModal] = useState(false);
  const [isLoading] = useState(false);

  // Announcement form state
  const [annTitle, setAnnTitle] = useState('');
  const [annContent, setAnnContent] = useState('');
  const [annPriority, setAnnPriority] = useState<'normal' | 'important' | 'urgent'>('normal');
  const [annTarget, setAnnTarget] = useState('all');

  /* ---------- derived ---------- */

  const filteredNotifications = notifications.filter((n) => {
    if (filter === 'unread') return !n.isRead;
    if (filter === 'alert') return n.type === 'alert';
    if (filter === 'company') return n.type === 'company';
    return true;
  });

  const unreadCount = notifications.filter((n) => !n.isRead).length;

  /* ---------- handlers ---------- */

  const markAsRead = useCallback((id: string) => {
    setNotifications((prev) =>
      prev.map((n) => (n.id === id ? { ...n, isRead: true } : n)),
    );
  }, []);

  const markAllRead = useCallback(() => {
    setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
  }, []);

  const handleSubmitAnnouncement = () => {
    // Placeholder - would call an API
    setShowModal(false);
    setAnnTitle('');
    setAnnContent('');
    setAnnPriority('normal');
    setAnnTarget('all');
  };

  /* ---------- loading ---------- */

  if (isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-8 w-48 mb-2" />
        <Skeleton className="h-12" />
        <div className="space-y-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-20" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Breadcrumb */}
      <div className="text-sm text-text-on-surface-variant font-body">
        Dashboard &gt; Notifications
      </div>

      {/* Title + Subtitle */}
      <div>
        <h1 className="text-4xl font-extrabold font-headline tracking-tighter text-primary">
          Notifications Center
        </h1>
        <p className="mt-2 text-text-on-surface-variant font-body">
          Critical alerts and updates from your maritime ecosystem...
        </p>
      </div>

      {/* Actions Bar */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Tabs tabs={FILTER_TABS} activeKey={filter} onChange={setFilter} />
        </div>
        <div className="flex items-center gap-3">
          <select className="px-3 py-2 rounded-lg bg-surface-container-low text-sm font-body text-primary outline-none border border-ghost-border">
            <option>Newest First</option>
            <option>Oldest First</option>
            <option>Most Important</option>
          </select>
          <Button
            size="sm"
            onClick={markAllRead}
            className="bg-emerald-500/20 text-primary border border-ghost-border hover:bg-emerald-500/30"
          >
            <span className="material-symbols-outlined text-sm">done_all</span>
            Mark all as read
          </Button>
        </div>
      </div>

      {/* Notification Sections */}
      {filteredNotifications.length === 0 ? (
        <div className="glass-card ghost-border rounded-2xl p-8 text-center">
          <span className="material-symbols-outlined text-4xl text-text-on-surface-variant block mb-4">
            notifications_none
          </span>
          <h3 className="text-base font-headline text-primary mb-2">No notifications</h3>
          <p className="text-sm text-text-on-surface-variant">
            {filter === 'unread'
              ? 'You have no unread notifications.'
              : 'No notifications match the current filter.'}
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {/* SYSTEM ALERTS Section */}
          {filteredNotifications.some(n => n.type === 'alert') && (
            <div>
              <h2 className="text-sm font-bold font-headline text-primary uppercase tracking-wide mb-3 pl-1">
                System Alerts
              </h2>
              <div className="space-y-3">
                {filteredNotifications
                  .filter(n => n.type === 'alert')
                  .map((notification) => (
                    <div
                      key={notification.id}
                      onClick={() => markAsRead(notification.id)}
                      className={`glass-card ghost-border rounded-xl p-4 cursor-pointer transition-all hover:border-primary/30 ${
                        !notification.isRead ? 'border-amber-500/40' : ''
                      }`}
                    >
                      <div className="flex items-start gap-4">
                        <div className="flex-shrink-0">
                          <div className="flex items-center justify-center w-10 h-10 rounded-lg bg-red-500/15">
                            <span className="material-symbols-outlined text-red-500">
                              warning
                            </span>
                          </div>
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-start justify-between gap-2 mb-1">
                            <h3 className="text-sm font-semibold font-headline text-primary">
                              {notification.title}
                            </h3>
                            <span className="text-xs text-text-on-surface-variant whitespace-nowrap shrink-0">
                              {relativeTime(notification.createdAt)}
                            </span>
                          </div>
                          <p className="text-sm text-text-on-surface-variant mb-3">
                            {notification.message}
                          </p>
                          <div className="flex gap-2">
                            <Button
                              size="sm"
                              className="bg-emerald-500/20 text-emerald-600 border border-emerald-500/30 hover:bg-emerald-500/30 font-body"
                            >
                              <span className="material-symbols-outlined text-sm">visibility</span>
                              View Vessel Status
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="border border-ghost-border font-body"
                            >
                              <span className="material-symbols-outlined text-sm">notifications_off</span>
                              Mute Alerts
                            </Button>
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          )}

          {/* COMPANY EVENTS Section */}
          {filteredNotifications.some(n => n.type === 'company') && (
            <div>
              <h2 className="text-sm font-bold font-headline text-primary uppercase tracking-wide mb-3 pl-1">
                Company Events
              </h2>
              <div className="grid grid-cols-2 gap-3">
                {filteredNotifications
                  .filter(n => n.type === 'company')
                  .map((notification) => (
                    <div
                      key={notification.id}
                      onClick={() => markAsRead(notification.id)}
                      className={`glass-card ghost-border rounded-xl p-4 cursor-pointer transition-all hover:border-primary/30 ${
                        !notification.isRead ? 'border-amber-500/40' : ''
                      }`}
                    >
                      <div className="flex items-start gap-3 mb-2">
                        <div className="flex-shrink-0">
                          <div className="flex items-center justify-center w-8 h-8 rounded-lg bg-emerald-500/15">
                            <span className="material-symbols-outlined text-emerald-600 text-sm">
                              apartment
                            </span>
                          </div>
                        </div>
                        <div className="flex-1 min-w-0">
                          <h3 className="text-sm font-semibold font-headline text-primary truncate">
                            {notification.title}
                          </h3>
                          <p className="text-xs text-text-on-surface-variant mt-0.5">
                            {relativeTime(notification.createdAt)}
                          </p>
                        </div>
                      </div>
                      <p className="text-sm text-text-on-surface-variant line-clamp-2">
                        {notification.message}
                      </p>
                    </div>
                  ))}
              </div>
            </div>
          )}

          {/* USER ACTIONS Section */}
          {filteredNotifications.some(n => n.type === 'system' || n.type === 'info') && (
            <div>
              <h2 className="text-sm font-bold font-headline text-primary uppercase tracking-wide mb-3 pl-1">
                User Actions
              </h2>
              <div className="space-y-2">
                {filteredNotifications
                  .filter(n => n.type === 'system' || n.type === 'info')
                  .map((notification) => (
                    <div
                      key={notification.id}
                      onClick={() => markAsRead(notification.id)}
                      className={`glass-card ghost-border rounded-xl p-4 cursor-pointer transition-all hover:border-primary/30 ${
                        !notification.isRead ? 'border-amber-500/40' : ''
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        <div className="flex-shrink-0">
                          <div className={`flex items-center justify-center w-8 h-8 rounded-lg ${
                            notification.type === 'system' ? 'bg-blue-500/15' : 'bg-amber-500/15'
                          }`}>
                            <span className={`material-symbols-outlined text-sm ${
                              notification.type === 'system' ? 'text-blue-500' : 'text-amber-600'
                            }`}>
                              {typeIconMap[notification.type]}
                            </span>
                          </div>
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <h3 className="text-sm font-semibold font-headline text-primary">
                                {notification.title}
                              </h3>
                              <p className="text-sm text-text-on-surface-variant mt-0.5">
                                {notification.message}
                              </p>
                            </div>
                            <span className="text-xs text-text-on-surface-variant whitespace-nowrap shrink-0">
                              {relativeTime(notification.createdAt)}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Load Older Button */}
      {filteredNotifications.length > 0 && (
        <div className="flex justify-center pt-4">
          <Button
            variant="ghost"
            className="border border-ghost-border font-body"
          >
            <span className="material-symbols-outlined text-sm">expand_more</span>
            Load older notifications
          </Button>
        </div>
      )}

      {/* Send Announcement Modal */}
      <Modal
        isOpen={showModal}
        onClose={() => setShowModal(false)}
        title="Send Announcement"
        size="lg"
      >
        <div className="space-y-4">
          {/* Title */}
          <div>
            <label className="block text-xs font-medium text-n-muted mb-1.5">
              Title
            </label>
            <input
              type="text"
              value={annTitle}
              onChange={(e) => setAnnTitle(e.target.value)}
              placeholder="Announcement title..."
              className="w-full rounded-lg bg-n-panel-alt px-3 py-2 text-sm text-n-text outline-none focus:ring-2 focus:ring-[var(--n-accent)]/40 placeholder:text-n-muted"
            />
          </div>

          {/* Content */}
          <div>
            <label className="block text-xs font-medium text-n-muted mb-1.5">
              Content
            </label>
            <textarea
              value={annContent}
              onChange={(e) => setAnnContent(e.target.value)}
              rows={4}
              placeholder="Write your announcement..."
              className="w-full rounded-lg bg-n-panel-alt px-3 py-2 text-sm text-n-text outline-none resize-none focus:ring-2 focus:ring-[var(--n-accent)]/40 placeholder:text-n-muted"
            />
          </div>

          {/* Priority + Target */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-n-muted mb-1.5">
                Priority
              </label>
              <select
                value={annPriority}
                onChange={(e) => setAnnPriority(e.target.value as any)}
                className="w-full rounded-lg bg-n-panel-alt px-3 py-2 text-sm text-n-text outline-none appearance-none focus:ring-2 focus:ring-[var(--n-accent)]/40"
              >
                <option value="normal">Normal</option>
                <option value="important">Important</option>
                <option value="urgent">Urgent</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-n-muted mb-1.5">
                Target
              </label>
              <select
                value={annTarget}
                onChange={(e) => setAnnTarget(e.target.value)}
                className="w-full rounded-lg bg-n-panel-alt px-3 py-2 text-sm text-n-text outline-none appearance-none focus:ring-2 focus:ring-[var(--n-accent)]/40"
              >
                <option value="all">All Companies</option>
                <option value="admins">Company Admins Only</option>
              </select>
            </div>
          </div>

          {/* Preview */}
          {(annTitle || annContent) && (
            <div>
              <label className="block text-xs font-medium text-n-muted mb-1.5">
                Preview
              </label>
              <div className="rounded-xl bg-n-bg p-4">
                <div className="flex items-start gap-3">
                  <div className="flex items-center justify-center w-9 h-9 rounded-lg shrink-0 bg-n-accent/15">
                    <span className="material-symbols-outlined text-base text-n-accent">
                      notifications
                    </span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <h4 className="text-sm font-medium text-n-text">
                        {annTitle || 'Untitled'}
                      </h4>
                      {annPriority !== 'normal' && (
                        <Badge variant={annPriority === 'urgent' ? 'danger' : 'warning'}>
                          {annPriority}
                        </Badge>
                      )}
                    </div>
                    <p className="mt-0.5 text-sm text-n-muted">
                      {annContent || 'No content yet.'}
                    </p>
                    <p className="mt-1 text-xs text-n-muted">Just now</p>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Actions */}
          <div className="flex items-center justify-end gap-3 pt-2">
            <Button variant="ghost" size="sm" onClick={() => setShowModal(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={handleSubmitAnnouncement}
              disabled={!annTitle.trim() || !annContent.trim()}
            >
              Send Announcement
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};

export default Notifications;
