import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Chip } from 'react-native-paper';
import { useTranslation } from 'react-i18next';

type WorkOrderStatus = 'OPEN' | 'IN_PROGRESS' | 'ON_HOLD' | 'COMPLETED' | 'CANCELLED';

interface StatusBadgeProps {
  status: WorkOrderStatus;
}

const STATUS_CONFIG: Record<WorkOrderStatus, { color: string; icon: string }> = {
  OPEN: { color: '#3b82f6', icon: 'circle' },
  IN_PROGRESS: { color: '#8b5cf6', icon: 'progress-clock' },
  ON_HOLD: { color: '#f59e0b', icon: 'pause-circle' },
  COMPLETED: { color: '#22c55e', icon: 'check-circle' },
  CANCELLED: { color: '#6b7280', icon: 'close-circle' },
};

const StatusBadge: React.FC<StatusBadgeProps> = ({ status }) => {
  const { t } = useTranslation();
  const config = STATUS_CONFIG[status] || STATUS_CONFIG.OPEN;

  return (
    <Chip
      style={[styles.chip, { backgroundColor: config.color + '20' }]}
      textStyle={[styles.text, { color: config.color }]}
      icon={config.icon}
      compact
    >
      {t(`workOrders.status.${status}`)}
    </Chip>
  );
};

const styles = StyleSheet.create({
  chip: {
    borderRadius: 16,
  },
  text: {
    fontSize: 12,
    fontWeight: '600',
  },
});

export default StatusBadge;
