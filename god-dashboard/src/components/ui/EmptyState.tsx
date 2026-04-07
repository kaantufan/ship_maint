import React from 'react';
import clsx from 'clsx';
import type { LucideIcon } from 'lucide-react';

export interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon: Icon,
  title,
  description,
  action,
  className,
}) => {
  return (
    <div
      className={clsx(
        'flex flex-col items-center justify-center py-16 text-center',
        className,
      )}
    >
      <Icon className="w-12 h-12 text-n-muted mb-4" strokeWidth={1.5} />
      <h3 className="text-base font-semibold text-n-text mb-1">{title}</h3>
      {description && (
        <p className="text-sm text-n-muted max-w-xs mb-4">
          {description}
        </p>
      )}
      {action && <div>{action}</div>}
    </div>
  );
};
