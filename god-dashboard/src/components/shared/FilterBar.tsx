import React from 'react';
import clsx from 'clsx';
import { SearchInput } from './SearchInput';

interface FilterOption {
  value: string;
  label: string;
}

interface FilterDef {
  key: string;
  label: string;
  options: FilterOption[];
  value: string;
  onChange: (value: string) => void;
}

interface FilterBarProps {
  filters: FilterDef[];
  searchValue: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder?: string;
  className?: string;
}

export const FilterBar: React.FC<FilterBarProps> = ({
  filters,
  searchValue,
  onSearchChange,
  searchPlaceholder,
  className,
}) => {
  return (
    <div className={clsx('flex items-center gap-3 flex-wrap', className)}>
      <SearchInput
        value={searchValue}
        onChange={onSearchChange}
        placeholder={searchPlaceholder}
        className="min-w-[200px] flex-1"
      />

      {filters.map((filter) => (
        <select
          key={filter.key}
          value={filter.value}
          onChange={(e) => filter.onChange(e.target.value)}
          className={clsx(
            'h-10 rounded-lg bg-[color:var(--cm-surface-container-low)] px-3 py-2 text-sm text-[color:var(--cm-on-surface)]',
            'border-b-2 border-b-transparent',
            'outline-none transition-all duration-200 appearance-none',
            'focus:border-b-teal-600 dark:focus:border-b-teal-400',
            'bg-[length:16px_16px] bg-[right_0.75rem_center] bg-no-repeat',
            "bg-[url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' fill='none' stroke='%23475569' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m4 6 4 4 4-4'/%3E%3C/svg%3E\")]",
            'pr-8',
          )}
          aria-label={filter.label}
        >
          {filter.options.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      ))}
    </div>
  );
};
