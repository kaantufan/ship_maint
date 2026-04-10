import { cn } from '../../lib/utils';
import type { Icon as LucideIcon } from '@phosphor-icons/react';
import {
  Anchor,
  Shield,
  Medal as Award,
  CheckCircle,
  Globe,
  Boat as Ship,
  Buildings as Building2,
  Star,
  ShieldCheck as BadgeCheck,
  Flag,
} from '@phosphor-icons/react';

interface ClassSocietySelectorProps {
  value: string | null;
  onChange: (value: string | null) => void;
  disabled?: boolean;
}

interface ClassSocietyOption {
  value: string;
  label: string;
  icon: LucideIcon;
  description: string;
}

const CLASS_SOCIETIES: ClassSocietyOption[] = [
  { value: 'DNV', label: 'DNV', icon: Shield, description: 'Det Norske Veritas' },
  { value: 'LLOYDS_REGISTER', label: "Lloyd's Register", icon: Award, description: 'LR Classification Society' },
  { value: 'BUREAU_VERITAS', label: 'Bureau Veritas', icon: CheckCircle, description: 'BV Marine & Offshore' },
  { value: 'ABS', label: 'ABS', icon: Anchor, description: 'American Bureau of Shipping' },
  { value: 'NIPPON_KAIJI', label: 'ClassNK', icon: Ship, description: 'Nippon Kaiji Kyokai' },
  { value: 'CCS', label: 'CCS', icon: Globe, description: 'China Classification Society' },
  { value: 'RINA', label: 'RINA', icon: BadgeCheck, description: 'Registro Italiano Navale' },
  { value: 'KOREAN_REGISTER', label: 'Korean Register', icon: Building2, description: 'KR Classification Society' },
  { value: 'TURKISH_LLOYD', label: 'Turkish Lloyd', icon: Star, description: 'Türk Loydu' },
  { value: 'INDIAN_REGISTER', label: 'Indian Register', icon: Flag, description: 'IRClass' },
  { value: 'OTHER', label: 'Other', icon: Shield, description: 'Other classification society' },
];

export default function ClassSocietySelector({ value, onChange, disabled }: ClassSocietySelectorProps) {
  return (
    <div className="space-y-2">
      <label className="label">Class Society</label>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
        {CLASS_SOCIETIES.map((society) => {
          const Icon = society.icon;
          const isSelected = value === society.value;

          return (
            <button
              key={society.value}
              type="button"
              onClick={() => onChange(isSelected ? null : society.value)}
              disabled={disabled}
              className={cn(
                'relative flex flex-col items-center gap-2 p-3 rounded-lg text-center transition-all border',
                isSelected
                  ? 'bg-[rgb(var(--n-accent))]/10 border-[rgb(var(--n-accent))]/50 ring-1 ring-[rgb(var(--n-accent))]/30'
                  : 'bg-n-panel border-n-border hover:border-[rgb(var(--n-accent))]/30',
                disabled && 'opacity-50 cursor-not-allowed'
              )}
            >
              <Icon
                size={20}
                className={cn(
                  isSelected ? 'text-[rgb(var(--n-accent))]' : 'text-n-muted'
                )}
              />
              <div className="min-w-0 w-full">
                <p
                  className={cn(
                    'text-xs font-medium truncate',
                    isSelected ? 'text-[rgb(var(--n-accent))]' : 'text-n-text'
                  )}
                >
                  {society.label}
                </p>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// Simple select dropdown variant for compact forms
export function ClassSocietySelect({
  value,
  onChange,
  disabled,
  className,
}: ClassSocietySelectorProps & { className?: string }) {
  return (
    <select
      value={value || ''}
      onChange={(e) => onChange(e.target.value || null)}
      disabled={disabled}
      className={cn('input w-full', className)}
    >
      <option value="">Select Class Society</option>
      {CLASS_SOCIETIES.map((society) => (
        <option key={society.value} value={society.value}>
          {society.label} - {society.description}
        </option>
      ))}
    </select>
  );
}

// Display component for showing class society with icon
export function ClassSocietyBadge({ value, size = 'md' }: { value: string | null; size?: 'sm' | 'md' | 'lg' }) {
  if (!value) return <span className="text-n-muted">-</span>;

  const society = CLASS_SOCIETIES.find((s) => s.value === value);
  if (!society) return <span>{value}</span>;

  const Icon = society.icon;
  const sizeClasses = {
    sm: 'text-xs px-2 py-0.5',
    md: 'text-sm px-2.5 py-1',
    lg: 'text-base px-3 py-1.5',
  };
  const iconSizes = { sm: 12, md: 14, lg: 16 };

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-lg bg-n-panel-alt border border-n-border',
        sizeClasses[size]
      )}
    >
      <Icon size={iconSizes[size]} className="text-n-accent" />
      <span className="font-medium text-n-text">{society.label}</span>
    </span>
  );
}
