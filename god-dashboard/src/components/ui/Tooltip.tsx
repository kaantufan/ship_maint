import React, { useState } from 'react';
import clsx from 'clsx';

export interface TooltipProps {
  content: string;
  children: React.ReactNode;
  className?: string;
}

export const Tooltip: React.FC<TooltipProps> = ({
  content,
  children,
  className,
}) => {
  const [visible, setVisible] = useState(false);

  return (
    <div
      className={clsx('relative inline-flex', className)}
      onMouseEnter={() => setVisible(true)}
      onMouseLeave={() => setVisible(false)}
    >
      {children}
      {visible && (
        <div
          className={clsx(
            'absolute bottom-full left-1/2 -translate-x-1/2 mb-2 z-50',
            'px-2.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap',
            'bg-n-panel-alt shadow-dropdown text-n-text',
            'pointer-events-none',
          )}
        >
          {content}
        </div>
      )}
    </div>
  );
};
