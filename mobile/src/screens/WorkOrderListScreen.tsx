import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  StyleSheet,
  FlatList,
  RefreshControl,
  TouchableOpacity,
} from 'react-native';
import {
  Text,
  Searchbar,
  Chip,
  FAB,
  useTheme,
  ActivityIndicator,
  IconButton,
  Menu,
} from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation, useRoute, RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useTranslation } from 'react-i18next';

import { database, WorkOrder } from '@database/schema';
import { Q } from '@nozbe/watermelondb';
import { withObservables } from '@nozbe/watermelondb/react';
import WorkOrderCard from '@components/WorkOrderCard';
import OfflineBanner from '@components/OfflineBanner';
import { useNetworkStatus } from '@hooks/useNetworkStatus';
import { useSync } from '@hooks/useSync';
import type { AppStackParamList } from '@navigation/AppNavigator';

type NavigationProp = NativeStackNavigationProp<AppStackParamList, 'WorkOrderList'>;
type RoutePropType = RouteProp<AppStackParamList, 'WorkOrderList'>;

type FilterStatus = 'ALL' | 'OPEN' | 'IN_PROGRESS' | 'ON_HOLD' | 'COMPLETED';

interface WorkOrderListScreenProps {
  workOrders: WorkOrder[];
}

const WorkOrderListScreenComponent: React.FC<WorkOrderListScreenProps> = ({ workOrders }) => {
  const theme = useTheme();
  const { t } = useTranslation();
  const navigation = useNavigation<NavigationProp>();
  const route = useRoute<RoutePropType>();
  const { isConnected } = useNetworkStatus();
  const { isSyncing, triggerSync } = useSync();

  const [searchQuery, setSearchQuery] = useState('');
  const [filterStatus, setFilterStatus] = useState<FilterStatus>('ALL');
  const [menuVisible, setMenuVisible] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const { facilityId, status: initialStatus } = route.params || {};

  useEffect(() => {
    if (initialStatus) {
      setFilterStatus(initialStatus as FilterStatus);
    }
  }, [initialStatus]);

  const filteredWorkOrders = workOrders.filter((wo) => {
    const matchesSearch =
      wo.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      wo.workOrderNumber.toLowerCase().includes(searchQuery.toLowerCase());

    const matchesStatus = filterStatus === 'ALL' || wo.status === filterStatus;
    const matchesFacility = !facilityId || wo.facilityId === facilityId;

    return matchesSearch && matchesStatus && matchesFacility;
  });

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    await triggerSync();
    setRefreshing(false);
  }, [triggerSync]);

  const handleWorkOrderPress = (workOrderId: string) => {
    navigation.navigate('WorkOrderDetail', { workOrderId });
  };

  const handleCreateWorkOrder = () => {
    navigation.navigate('CreateWorkOrder', { facilityId });
  };

  const handleQRScan = () => {
    navigation.navigate('QRScanner');
  };

  const handleSettings = () => {
    navigation.navigate('Settings');
  };

  const renderItem = useCallback(
    ({ item }: { item: WorkOrder }) => (
      <WorkOrderCard
        workOrder={item}
        onPress={() => handleWorkOrderPress(item.id)}
      />
    ),
    []
  );

  const keyExtractor = (item: WorkOrder) => item.id;

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <OfflineBanner />

      <View style={styles.header}>
        <Searchbar
          placeholder={t('workOrders.search')}
          onChangeText={setSearchQuery}
          value={searchQuery}
          style={styles.searchBar}
        />

        <View style={styles.filterRow}>
          <FlatList
            horizontal
            showsHorizontalScrollIndicator={false}
            data={['ALL', 'OPEN', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED'] as FilterStatus[]}
            keyExtractor={(item) => item}
            renderItem={({ item }) => (
              <Chip
                selected={filterStatus === item}
                onPress={() => setFilterStatus(item)}
                style={styles.filterChip}
                selectedColor={theme.colors.primary}
              >
                {t(`workOrders.status.${item}`)}
              </Chip>
            )}
            contentContainerStyle={styles.filterList}
          />

          <Menu
            visible={menuVisible}
            onDismiss={() => setMenuVisible(false)}
            anchor={
              <IconButton
                icon="dots-vertical"
                onPress={() => setMenuVisible(true)}
              />
            }
          >
            <Menu.Item
              leadingIcon="qrcode-scan"
              onPress={() => {
                setMenuVisible(false);
                handleQRScan();
              }}
              title={t('workOrders.scanQR')}
            />
            <Menu.Item
              leadingIcon="cog"
              onPress={() => {
                setMenuVisible(false);
                handleSettings();
              }}
              title={t('workOrders.settings')}
            />
          </Menu>
        </View>
      </View>

      <FlatList
        data={filteredWorkOrders}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl refreshing={refreshing || isSyncing} onRefresh={handleRefresh} />
        }
        ListEmptyComponent={
          <View style={styles.emptyContainer}>
            <Text style={styles.emptyText}>{t('workOrders.empty')}</Text>
            {!isConnected && (
              <Text style={styles.offlineHint}>{t('workOrders.offlineHint')}</Text>
            )}
          </View>
        }
      />

      <FAB
        icon="plus"
        style={[styles.fab, { backgroundColor: theme.colors.primary }]}
        onPress={handleCreateWorkOrder}
        label={t('workOrders.create')}
      />
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    padding: 16,
    gap: 12,
  },
  searchBar: {
    elevation: 0,
  },
  filterRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  filterList: {
    gap: 8,
    paddingRight: 8,
  },
  filterChip: {
    marginRight: 8,
  },
  list: {
    padding: 16,
    paddingBottom: 80,
    gap: 12,
  },
  emptyContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 32,
  },
  emptyText: {
    fontSize: 16,
    opacity: 0.6,
    textAlign: 'center',
  },
  offlineHint: {
    fontSize: 14,
    opacity: 0.5,
    marginTop: 8,
    textAlign: 'center',
  },
  fab: {
    position: 'absolute',
    margin: 16,
    right: 0,
    bottom: 0,
  },
});

// Connect with WatermelonDB observables
const enhance = withObservables([], () => ({
  workOrders: database.get<WorkOrder>('work_orders').query(Q.sortBy('updated_at', Q.desc)).observe(),
}));

const WorkOrderListScreen = enhance(WorkOrderListScreenComponent);

export default WorkOrderListScreen;
