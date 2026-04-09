import React from 'react';
import { View, StyleSheet, Animated } from 'react-native';
import { Text, IconButton, useTheme } from 'react-native-paper';
import { useTranslation } from 'react-i18next';

import { useNetworkStatus } from '@hooks/useNetworkStatus';
import { useSync } from '@hooks/useSync';

const OfflineBanner: React.FC = () => {
  const theme = useTheme();
  const { t } = useTranslation();
  const { isConnected } = useNetworkStatus();
  const { isSyncing, pendingCount } = useSync();

  if (isConnected && !isSyncing && pendingCount === 0) {
    return null;
  }

  let backgroundColor = theme.colors.error;
  let message = t('offline.offline');
  let icon = 'wifi-off';

  if (isConnected) {
    if (isSyncing) {
      backgroundColor = theme.colors.primary;
      message = t('offline.syncing');
      icon = 'sync';
    } else if (pendingCount > 0) {
      backgroundColor = '#f59e0b';
      message = t('offline.pending', { count: pendingCount });
      icon = 'cloud-upload';
    }
  }

  return (
    <Animated.View style={[styles.container, { backgroundColor }]}>
      <View style={styles.content}>
        <IconButton icon={icon} size={16} iconColor="#fff" style={styles.icon} />
        <Text style={styles.text}>{message}</Text>
      </View>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  icon: {
    margin: 0,
    marginRight: 4,
  },
  text: {
    color: '#fff',
    fontSize: 12,
    fontWeight: '600',
  },
});

export default OfflineBanner;
