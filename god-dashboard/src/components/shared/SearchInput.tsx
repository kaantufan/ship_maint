import React from 'react';
import clsx from 'clsx';
import { Search } from 'lucide-react';

interface SearchInputProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
}

export const SearchInput: React.FC<SearchInputProps> = ({
  value,
  onChange,
  placeholder = 'Search...',
  className,
}) => {
  return (
    <div className={clsx('relative', className)}>
      <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-n-muted pointer-events-none" />
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={clsx(
          'w-full h-10 pl-10 pr-4 rounded-lg bg-n-panel-alt text-sm text-n-text',
          'border border-n-border/50',
          'focus:border-n-accent/50 focus:ring-2 focus:ring-n-accent/20',
          'placeholder:text-n-muted outline-none transition-all duration-200',
        )}
      />
    </div>
  );
};
