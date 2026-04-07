import React from 'react';
import clsx from 'clsx';

export interface Tab {
  key: string;
  label: string;
}

export interface TabsProps {
  tabs: Tab[];
  activeKey: string;
  onChange: (key: string) => void;
  className?: string;
}

export const Tabs: React.FC<TabsProps> = ({
  tabs,
  activeKey,
  onChange,
  className,
}) => {
  return (
    <div className={clsx('flex gap-1 p-1 rounded-xl bg-n-panel-alt/50', className)}>
      {tabs.map((tab) => {
        const isActive = tab.key === activeKey;
        return (
          <button
            key={tab.key}
            onClick={() => onChange(tab.key)}
            className={clsx(
              'px-4 py-2 text-sm font-medium transition-all duration-200 rounded-lg',
              isActive
                ? 'bg-n-panel text-n-accent shadow-sm'
                : 'text-n-muted hover:text-n-text-sub',
            )}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
};
