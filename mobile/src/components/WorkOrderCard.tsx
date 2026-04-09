import React from 'react';
import { View, StyleSheet, TouchableOpacity } from 'react-native';
import { Text, Chip, useTheme } from 'react-native-paper';
import { useTranslation } from 'react-i18next';

import { WorkOrder } from '@database/models/WorkOrder';

interface WorkOrderCardProps {
  workOrder: WorkOrder;
  onPress: () => void;
}

const WorkOrderCard: React.FC<WorkOrderCardProps> = ({ workOrder, onPress }) => {
  const theme = useTheme();
  const { t } = useTranslation();

  return (
    <TouchableOpacity
      onPress={onPress}
      activeOpacity={0.7}
      style={[
        styles.container,
        { backgroundColor: theme.colors.surface },
        workOrder.isPending && styles.pendingContainer,
      ]}
    >
      <View style={styles.header}>
        <View style={styles.numberContainer}>
          <Text style={[styles.number, { color: theme.colors.primary }]}>
            #{workOrder.workOrderNumber}
          </Text>
          {workOrder.isPending && (
            <Chip compact style={styles.pendingChip} textStyle={styles.pendingText}>
              {t('common.pending')}
            </Chip>
          )}
          {workOrder.hasError && (
            <Chip compact style={styles.errorChip} textStyle={styles.errorText}>
              {t('common.error')}
            </Chip>
          )}
        </View>
        <Text style={[styles.priority, { color: workOrder.priorityColor }]}>
          {workOrder.displayPriority}
        </Text>
      </View>

      <Text style={styles.title} numberOfLines={2}>
        {workOrder.title}
      </Text>

      {workOrder.description && (
        <Text style={styles.description} numberOfLines={2}>
          {workOrder.description}
        </Text>
      )}

      <View style={styles.footer}>
        <Chip
          style={[
            styles.statusChip,
            { backgroundColor: workOrder.statusColor + '20' },
          ]}
          textStyle={{ color: workOrder.statusColor }}
        >
          {workOrder.displayStatus}
        </Chip>

        <Text style={styles.date}>
          {workOrder.updatedAt.toLocaleDateString('tr-TR', {
            day: 'numeric',
            month: 'short',
          })}
        </Text>
      </View>
    </TouchableOpacity>
  );
};

const styles = StyleSheet.create({
  container: {
    borderRadius: 12,
    padding: 16,
    marginBottom: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 3,
  },
  pendingContainer: {
    borderLeftWidth: 4,
    borderLeftColor: '#f59e0b',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  numberContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  number: {
    fontSize: 12,
    fontWeight: '600',
    opacity: 0.7,
  },
  pendingChip: {
    backgroundColor: '#fef3c7',
    height: 20,
  },
  pendingText: {
    fontSize: 10,
    color: '#d97706',
  },
  errorChip: {
    backgroundColor: '#fee2e2',
    height: 20,
  },
  errorText: {
    fontSize: 10,
    color: '#dc2626',
  },
  priority: {
    fontSize: 12,
    fontWeight: '600',
  },
  title: {
    fontSize: 16,
    fontWeight: '600',
    marginBottom: 4,
  },
  description: {
    fontSize: 14,
    opacity: 0.7,
    marginBottom: 12,
  },
  footer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  statusChip: {
    height: 28,
  },
  date: {
    fontSize: 12,
    opacity: 0.5,
  },
});

export default WorkOrderCard;
