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
      'bg-surface-container-lowest backdrop-blur-xl',
      'border border-solid border-[color:var(--cm-outline-variant)]',
      'shadow-[var(--cm-shadow-panel)]',
      className
    )}>
      <table className={clsx(
        'w-full text-sm text-left',
        '[&_thead_tr]:bg-surface-container-low',
        '[&_thead_th]:px-4 [&_thead_th]:py-3 [&_thead_th]:text-xs [&_thead_th]:font-semibold [&_thead_th]:uppercase [&_thead_th]:tracking-wide [&_thead_th]:text-[color:var(--cm-on-surface-variant)]',
        '[&_tbody_tr]:border-b [&_tbody_tr]:border-[color:var(--cm-outline-variant)]',
        '[&_tbody_tr:nth-child(odd)]:bg-surface-container-low/30',
        '[&_tbody_tr]:hover:bg-surface-container/60 [&_tbody_tr]:transition-colors [&_tbody_tr]:duration-150',
        '[&_tbody_td]:px-4 [&_tbody_td]:py-3 [&_tbody_td]:text-sm [&_tbody_td]:text-[color:var(--cm-on-surface)]'
      )}>
        {children}
      </table>
    </div>
  );
};
