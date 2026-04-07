import React from 'react';
import clsx from 'clsx';

type Status =
  | 'active'
  | 'suspended'
  | 'trial'
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'online'
  | 'offline'
  | 'healthy'
  | 'attention'
  | 'risk';

interface StatusBadgeProps {
  status: Status;
  className?: string;
}

const statusStyles: Record<Status, { dot: string; bg: string; text: string; label: string }> = {
  active:    { dot: 'bg-green-600 dark:bg-green-400',     bg: 'bg-green-50 dark:bg-green-950/40',     text: 'text-green-700 dark:text-green-300',     label: 'Active' },
  suspended: { dot: 'bg-red-600 dark:bg-red-400',   bg: 'bg-red-50 dark:bg-red-950/40',   text: 'text-red-700 dark:text-red-300',   label: 'Suspended' },
  trial:     { dot: 'bg-teal-600 dark:bg-teal-400', bg: 'bg-teal-50 dark:bg-teal-950/40', text: 'text-teal-700 dark:text-teal-300', label: 'Trial' },
  pending:   { dot: 'bg-yellow-600 dark:bg-yellow-400',   bg: 'bg-yellow-50 dark:bg-yellow-950/40',   text: 'text-yellow-700 dark:text-yellow-300',   label: 'Pending' },
  approved:  { dot: 'bg-green-600 dark:bg-green-400',     bg: 'bg-green-50 dark:bg-green-950/40',     text: 'text-green-700 dark:text-green-300',     label: 'Approved' },
  rejected:  { dot: 'bg-red-600 dark:bg-red-400',   bg: 'bg-red-50 dark:bg-red-950/40',   text: 'text-red-700 dark:text-red-300',   label: 'Rejected' },
  online:    { dot: 'bg-green-600 dark:bg-green-400',     bg: 'bg-green-50 dark:bg-green-950/40',     text: 'text-green-700 dark:text-green-300',     label: 'Online' },
  offline:   { dot: 'bg-slate-400 dark:bg-slate-600',  bg: 'bg-slate-100 dark:bg-slate-800', text: 'text-slate-600 dark:text-slate-400',  label: 'Offline' },
  healthy:   { dot: 'bg-green-600 dark:bg-green-400',     bg: 'bg-green-50 dark:bg-green-950/40',     text: 'text-green-700 dark:text-green-300',     label: 'Healthy' },
  attention: { dot: 'bg-yellow-600 dark:bg-yellow-400',   bg: 'bg-yellow-50 dark:bg-yellow-950/40',   text: 'text-yellow-700 dark:text-yellow-300',   label: 'Attention' },
  risk:      { dot: 'bg-red-600 dark:bg-red-400',   bg: 'bg-red-50 dark:bg-red-950/40',   text: 'text-red-700 dark:text-red-300',   label: 'Risk' },
};

export const StatusBadge: React.FC<StatusBadgeProps> = ({ status, className }) => {
  const style = statusStyles[status];

  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium',
        style.bg,
        style.text,
        className,
      )}
    >
      <span className={clsx('w-1.5 h-1.5 rounded-full', style.dot)} />
      {style.label}
    </span>
  );
};
