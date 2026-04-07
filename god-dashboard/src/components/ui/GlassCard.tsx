import React from 'react';
import clsx from 'clsx';

export interface GlassCardProps {
  accentColor?: string;
  className?: string;
  children: React.ReactNode;
}

export const GlassCard: React.FC<GlassCardProps> = ({
  accentColor,
  className,
  children,
}) => {
  return (
    <div
      className={clsx(
        'bg-[rgb(var(--n-panel)/0.72)] backdrop-blur-xl border border-[var(--n-stroke-soft)] rounded-2xl shadow-panel p-5',
        className,
      )}
      style={
        accentColor
          ? { borderLeft: `3px solid ${accentColor}` }
          : undefined
      }
    >
      {children}
    </div>
  );
};
