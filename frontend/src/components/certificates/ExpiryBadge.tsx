import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/utils';
import { WarningCircle as AlertCircle, Clock, CheckCircle, XCircle, ArrowCounterClockwise as RefreshCw } from '@phosphor-icons/react';

interface ExpiryBadgeProps {
  daysUntilExpiry: number;
  showIcon?: boolean;
  size?: 'sm' | 'md' | 'lg';
}

export default function ExpiryBadge({
  daysUntilExpiry,
  showIcon = true,
  size = 'md',
}: ExpiryBadgeProps) {
  // Determine color scheme based on days
  const getColorScheme = () => {
    if (daysUntilExpiry < 0) {
      return {
        bg: 'bg-red-500/10',
        border: 'border-red-500/30',
        text: 'text-red-500',
        icon: XCircle,
        label: 'Expired',
      };
    }
    if (daysUntilExpiry <= 30) {
      return {
        bg: 'bg-amber-500/10',
        border: 'border-amber-500/30',
        text: 'text-amber-500',
        icon: AlertCircle,
        label: 'Expiring Soon',
      };
    }
    if (daysUntilExpiry <= 60) {
      return {
        bg: 'bg-yellow-500/10',
        border: 'border-yellow-500/30',
        text: 'text-yellow-500',
        icon: Clock,
        label: 'Warning',
      };
    }
    return {
      bg: 'bg-emerald-500/10',
      border: 'border-emerald-500/30',
      text: 'text-emerald-500',
      icon: CheckCircle,
      label: 'Valid',
    };
  };

  const colors = getColorScheme();
  const Icon = colors.icon;

  const sizeClasses = {
    sm: 'text-xs px-2 py-0.5',
    md: 'text-sm px-2.5 py-1',
    lg: 'text-base px-3 py-1.5',
  };

  const iconSizes = { sm: 12, md: 14, lg: 16 };

  // Format days text
  const formatDaysText = () => {
    if (daysUntilExpiry < 0) {
      return `${Math.abs(daysUntilExpiry)}d overdue`;
    }
    if (daysUntilExpiry === 0) {
      return 'Expires today';
    }
    if (daysUntilExpiry === 1) {
      return '1 day left';
    }
    return `${daysUntilExpiry} days`;
  };

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-lg border font-medium',
        colors.bg,
        colors.border,
        colors.text,
        sizeClasses[size]
      )}
    >
      {showIcon && <Icon size={iconSizes[size]} />}
      <span>{formatDaysText()}</span>
    </span>
  );
}

// Status badge variant for showing certificate status
interface CertificateStatusBadgeProps {
  status: string;
  size?: 'sm' | 'md' | 'lg';
}

export function CertificateStatusBadge({ status, size = 'md' }: CertificateStatusBadgeProps) {
  const { t } = useTranslation();
  const getStatusConfig = () => {
    switch (status) {
      case 'ACTIVE':
        return {
          bg: 'bg-emerald-500/10',
          border: 'border-emerald-500/30',
          text: 'text-emerald-500',
          icon: CheckCircle,
          label: t('certificates.active'),
        };
      case 'EXPIRING_SOON':
        return {
          bg: 'bg-amber-500/10',
          border: 'border-amber-500/30',
          text: 'text-amber-500',
          icon: AlertCircle,
          label: t('certificates.expiringSoon'),
        };
      case 'EXPIRED':
        return {
          bg: 'bg-red-500/10',
          border: 'border-red-500/30',
          text: 'text-red-500',
          icon: XCircle,
          label: t('certificates.expired'),
        };
      case 'RENEWED':
        return {
          bg: 'bg-blue-500/10',
          border: 'border-blue-500/30',
          text: 'text-blue-500',
          icon: RefreshCw,
          label: t('certificates.renewed'),
        };
      case 'SUSPENDED':
        return {
          bg: 'bg-gray-500/10',
          border: 'border-gray-500/30',
          text: 'text-gray-500',
          icon: XCircle,
          label: t('certificates.suspended'),
        };
      default:
        return {
          bg: 'bg-n-panel-alt',
          border: 'border-n-border',
          text: 'text-n-muted',
          icon: Clock,
          label: status,
        };
    }
  };

  const config = getStatusConfig();
  const Icon = config.icon;

  const sizeClasses = {
    sm: 'text-xs px-2 py-0.5',
    md: 'text-sm px-2.5 py-1',
    lg: 'text-base px-3 py-1.5',
  };

  const iconSizes = { sm: 12, md: 14, lg: 16 };

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-lg border font-medium',
        config.bg,
        config.border,
        config.text,
        sizeClasses[size]
      )}
    >
      <Icon size={iconSizes[size]} />
      <span>{config.label}</span>
    </span>
  );
}
