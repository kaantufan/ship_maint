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
      'bg-surface-container-lowest backdrop-blur-xl',
      'border border-solid border-[color:var(--cm-outline-variant)]',
      className
    )}>
      {children}
    </div>
  );
};
