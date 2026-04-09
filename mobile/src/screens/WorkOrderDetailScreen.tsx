import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  StyleSheet,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  TouchableOpacity,
} from 'react-native';
import {
  Text,
  Card,
  Button,
  Chip,
  useTheme,
  TextInput,
  Menu,
  IconButton,
  Portal,
  Dialog,
  ActivityIndicator,
} from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation, useRoute, RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useTranslation } from 'react-i18next';

import { database, WorkOrder } from '@database/schema';
import { Q } from '@nozbe/watermelondb';
import { withObservables } from '@nozbe/watermelondb/react';
import StatusBadge from '@components/StatusBadge';
import CommentPanel from '@components/CommentPanel';
import PhotoCapture from '@components/PhotoCapture';
import OfflineBanner from '@components/OfflineBanner';
import { socketService } from '@services/socket';
import { useNetworkStatus } from '@hooks/useNetworkStatus';
import type { AppStackParamList } from '@navigation/AppNavigator';

type NavigationProp = NativeStackNavigationProp<AppStackParamList, 'WorkOrderDetail'>;
type RoutePropType = RouteProp<AppStackParamList, 'WorkOrderDetail'>;

interface WorkOrderDetailScreenProps {
  workOrder: WorkOrder | null;
}

const WorkOrderDetailScreenComponent: React.FC<WorkOrderDetailScreenProps> = ({ workOrder }) => {
  const theme = useTheme();
  const { t } = useTranslation();
  const navigation = useNavigation<NavigationProp>;
  const route = useRoute<RoutePropType>();
  const { isConnected } = useNetworkStatus();

  const [statusMenuVisible, setStatusMenuVisible] = useState(false);
  const [priorityMenuVisible, setPriorityMenuVisible] = useState(false);
  const [showCommentPanel, setShowCommentPanel] = useState(false);
  const [showPhotoCapture, setShowPhotoCapture] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);

  const { workOrderId } = route.params;

  useEffect(() => {
    // Connect to socket and join work order room
    if (isConnected) {
      socketService.connect().then(() => {
        socketService.joinWorkOrder(workOrderId);
      });
    }

    return () => {
      socketService.leaveWorkOrder(workOrderId);
    };
  }, [workOrderId, isConnected]);

  if (!workOrder) {
    return (
      <SafeAreaView style={styles.loadingContainer}>
        <ActivityIndicator size="large" />
        <Text style={styles.loadingText}>{t('common.loading')}</Text>
      </SafeAreaView>
    );
  }

  const handleStatusChange = async (newStatus: string) => {
    setStatusMenuVisible(false);
    setIsUpdating(true);

    try {
      await database.write(async () => {
        await workOrder.update((wo) => {
          (wo as unknown as Record<string, string>).status = newStatus;
          wo.syncStatus = 'pending';
        });
      });
    } finally {
      setIsUpdating(false);
    }
  };

  const handlePriorityChange = async (newPriority: string) => {
    setPriorityMenuVisible(false);
    setIsUpdating(true);

    try {
      await database.write(async () => {
        await workOrder.update((wo) => {
          (wo as unknown as Record<string, string>).priority = newPriority;
          wo.syncStatus = 'pending';
        });
      });
    } finally {
      setIsUpdating(false);
    }
  };

  const statusOptions = ['OPEN', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED', 'CANCELLED'];
  const priorityOptions = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <OfflineBanner />

      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.keyboardView}
      >
        <ScrollView contentContainerStyle={styles.scrollContent}>
          <Card style={styles.headerCard}>
            <Card.Content>
              <View style={styles.headerRow}>
                <Text variant="titleLarge" style={styles.title}>
                  {workOrder.title}
                </Text>
                {workOrder.isPending && (
                  <Chip icon="cloud-upload" compact>
                    {t('common.pending')}
                  </Chip>
                )}
              </View>

              <Text variant="bodyMedium" style={styles.workOrderNumber}>
                #{workOrder.workOrderNumber}
              </Text>

              <View style={styles.badgesRow}>
                <Menu
                  visible={statusMenuVisible}
                  onDismiss={() => setStatusMenuVisible(false)}
                  anchor={
                    <TouchableOpacity onPress={() => setStatusMenuVisible(true)}>
                      <StatusBadge status={workOrder.status} />
                    </TouchableOpacity>
                  }
                >
                  {statusOptions.map((status) => (
                    <Menu.Item
                      key={status}
                      title={t(`workOrders.status.${status}`)}
                      leadingIcon={workOrder.status === status ? 'check' : undefined}
                      onPress={() => handleStatusChange(status)}
                    />
                  ))}
                </Menu>

                <Menu
                  visible={priorityMenuVisible}
                  onDismiss={() => setPriorityMenuVisible(false)}
                  anchor={
                    <TouchableOpacity onPress={() => setPriorityMenuVisible(true)}>
                      <Chip
                        style={[
                          styles.priorityChip,
                          { backgroundColor: workOrder.priorityColor + '20' },
                        ]}
                        textStyle={{ color: workOrder.priorityColor }}
                      >
                        {workOrder.displayPriority}
                      </Chip>
                    </TouchableOpacity>
                  }
                >
                  {priorityOptions.map((priority) => (
                    <Menu.Item
                      key={priority}
                      title={t(`workOrders.priority.${priority}`)}
                      leadingIcon={workOrder.priority === priority ? 'check' : undefined}
                      onPress={() => handlePriorityChange(priority)}
                    />
                  ))}
                </Menu>
              </View>

              {workOrder.description && (
                <Text variant="bodyMedium" style={styles.description}>
                  {workOrder.description}
                </Text>
              )}
            </Card.Content>
          </Card>

          <Card style={styles.card}>
            <Card.Title title={t('workOrder.details')} />
            <Card.Content>
              <View style={styles.detailRow}>
                <Text variant="bodyMedium" style={styles.detailLabel}>
                  {t('workOrder.facility')}
                </Text>
                <Text variant="bodyMedium">{workOrder.facilityId}</Text>
              </View>

              <View style={styles.detailRow}>
                <Text variant="bodyMedium" style={styles.detailLabel}>
                  {t('workOrder.assignedTo')}
                </Text>
                <Text variant="bodyMedium">
                  {workOrder.assignedToId || t('workOrder.unassigned')}
                </Text>
              </View>

              <View style={styles.detailRow}>
                <Text variant="bodyMedium" style={styles.detailLabel}>
                  {t('workOrder.createdAt')}
                </Text>
                <Text variant="bodyMedium">
                  {workOrder.createdAt.toLocaleDateString('tr-TR')}
                </Text>
              </View>

              {workOrder.hasError && (
                <View style={styles.errorContainer}>
                  <Text variant="bodySmall" style={styles.errorText}>
                    {t('workOrder.syncError')}: {workOrder.syncError}
                  </Text>
                </View>
              )}
            </Card.Content>
          </Card>

          <Card style={styles.card}>
            <Card.Title
              title={t('workOrder.comments')}
              right={(props) => (
                <IconButton
                  {...props}
                  icon="comment-plus"
                  onPress={() => setShowCommentPanel(true)}
                />
              )}
            />
            <Card.Content>
              <CommentPanel
                workOrderId={workOrderId}
                visible={showCommentPanel}
                onDismiss={() => setShowCommentPanel(false)}
              />
            </Card.Content>
          </Card>

          <Card style={styles.card}>
            <Card.Title
              title={t('workOrder.photos')}
              right={(props) => (
                <IconButton
                  {...props}
                  icon="camera"
                  onPress={() => setShowPhotoCapture(true)}
                />
              )}
            />
            <Card.Content>
              <PhotoCapture
                workOrderId={workOrderId}
                visible={showPhotoCapture}
                onDismiss={() => setShowPhotoCapture(false)}
              />
            </Card.Content>
          </Card>
        </ScrollView>
      </KeyboardAvoidingView>

      <Portal>
        <Dialog visible={isUpdating} dismissable={false}>
          <Dialog.Content>
            <ActivityIndicator />
            <Text style={styles.updatingText}>{t('common.updating')}</Text>
          </Dialog.Content>
        </Dialog>
      </Portal>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  keyboardView: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    gap: 16,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  loadingText: {
    marginTop: 16,
  },
  headerCard: {
    marginBottom: 8,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 8,
  },
  title: {
    flex: 1,
    marginRight: 8,
  },
  workOrderNumber: {
    opacity: 0.6,
    marginBottom: 12,
  },
  badgesRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 16,
  },
  priorityChip: {
    borderRadius: 16,
  },
  description: {
    marginTop: 8,
  },
  card: {
    marginBottom: 8,
  },
  detailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#e5e7eb',
  },
  detailLabel: {
    opacity: 0.7,
  },
  errorContainer: {
    backgroundColor: '#fef2f2',
    padding: 12,
    borderRadius: 8,
    marginTop: 12,
  },
  errorText: {
    color: '#dc2626',
  },
  updatingText: {
    textAlign: 'center',
    marginTop: 16,
  },
});

const enhance = withObservables(['route'], ({ route }: { route: RoutePropType }) => ({
  workOrder: database
    .get<WorkOrder>('work_orders')
    .findAndObserve(route.params.workOrderId)
    .pipe(
      (observable: import('rxjs').Observable<WorkOrder | null>) =>
        observable.catch(() => import('rxjs').of(null))
    ),
}));

const WorkOrderDetailScreen = enhance(WorkOrderDetailScreenComponent);

export default WorkOrderDetailScreen;
