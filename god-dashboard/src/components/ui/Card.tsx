import React from 'react';
import clsx from 'clsx';

export interface CardProps {
  className?: string;
  children: React.ReactNode;
}

export const Card: React.FC<CardProps> = ({ className, children }) => {
  return (
    <div className={clsx(
      'rounded-xl p-6',
      'bg-white/80 dark:bg-slate-900/80 backdrop-blur-xl',
      'border border-solid border-slate-200/15 dark:border-slate-700/15',
      className
    )}>
      {children}
    </div>
  );
};
