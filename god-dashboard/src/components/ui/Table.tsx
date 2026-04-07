import React from 'react';
import clsx from 'clsx';

export interface TableProps {
  className?: string;
  children: React.ReactNode;
}

export const Table: React.FC<TableProps> = ({ className, children }) => {
  return (
    <div className={clsx(
      'w-full overflow-hidden rounded-xl',
      'bg-white/80 dark:bg-slate-900/80 backdrop-blur-xl',
      'border border-solid border-slate-200/15 dark:border-slate-700/15',
      'shadow-lg shadow-slate-900/5 dark:shadow-black/20',
      className
    )}>
      <table className={clsx(
        'w-full text-sm text-left',
        '[&_thead_tr]:bg-slate-50/50 dark:[&_thead_tr]:bg-slate-800/50',
        '[&_thead_th]:px-4 [&_thead_th]:py-3 [&_thead_th]:text-xs [&_thead_th]:font-semibold [&_thead_th]:uppercase [&_thead_th]:tracking-wide [&_thead_th]:text-slate-600 dark:[&_thead_th]:text-slate-400',
        '[&_tbody_tr]:border-b [&_tbody_tr]:border-slate-200/50 dark:[&_tbody_tr]:border-slate-700/30',
        '[&_tbody_tr:nth-child(odd)]:bg-slate-50/30 dark:[&_tbody_tr:nth-child(odd)]:bg-slate-800/20',
        '[&_tbody_tr]:hover:bg-slate-100/50 dark:[&_tbody_tr]:hover:bg-slate-700/30 [&_tbody_tr]:transition-colors [&_tbody_tr]:duration-150',
        '[&_tbody_td]:px-4 [&_tbody_td]:py-3 [&_tbody_td]:text-sm [&_tbody_td]:text-slate-900 dark:[&_tbody_td]:text-slate-100'
      )}>
        {children}
      </table>
    </div>
  );
};
