import 'react-native-gesture-handler';
import React, { useEffect, useState } from 'react';
import * as Notifications from 'expo-notifications';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { PaperProvider, MD3LightTheme, MD3DarkTheme } from 'react-native-paper';
import { I18nextProvider } from 'react-i18next';

import i18n from './i18n';
import Navigation, { openAuthorizedNotificationTarget } from '@navigation/AppNavigator';
import { authorizePushNotificationAction } from '@services/notificationActions';
import { syncService } from '@services/sync';
import { socketService } from '@services/socket';
import { useAuthStore } from '@store/authStore';
import { useNetworkStatus } from '@hooks/useNetworkStatus';
import { database } from '@database/schema';

// Custom theme colors
const customLightTheme = {
  ...MD3LightTheme,
  colors: {
    ...MD3LightTheme.colors,
    primary: '#0f172a',
    secondary: '#3b82f6',
    surface: '#ffffff',
    background: '#f8fafc',
    error: '#ef4444',
  },
};

const customDarkTheme = {
  ...MD3DarkTheme,
  colors: {
    ...MD3DarkTheme.colors,
    primary: '#3b82f6',
    secondary: '#60a5fa',
    surface: '#1e293b',
    background: '#0f172a',
    error: '#f87171',
  },
};

export default function App() {
  const [isReady, setIsReady] = useState(false);
  const [isDark, setIsDark] = useState(false);
  const { isAuthenticated } = useAuthStore();
  const { isConnected } = useNetworkStatus();

  useEffect(() => {
    const init = async () => {
      try {
        // Initialize database
        await database.write(async () => {
          // Database is ready
        });

        // Initialize sync service
        await syncService.initialize();

        setIsReady(true);
      } catch (error) {
        console.error('App initialization error:', error);
      }
    };

    init();

    return () => {
      syncService.destroy();
      socketService.disconnect();
    };
  }, []);

  useEffect(() => {
    // Connect socket when authenticated and online
    if (isAuthenticated && isConnected) {
      socketService.connect();
    }
  }, [isAuthenticated, isConnected]);

  useEffect(() => {
    if (!isAuthenticated) return;
    const handledResponseIds = new Set<string>();
    const handleResponse = async (response: Notifications.NotificationResponse | null) => {
      if (!response) return;
      const responseId = response.notification.request.identifier;
      if (!responseId || handledResponseIds.has(responseId)) return;
      handledResponseIds.add(responseId);

      const target = await authorizePushNotificationAction(
        response.notification.request.content.data,
      );
      if (target) openAuthorizedNotificationTarget(target);
    };

    const subscription = Notifications.addNotificationResponseReceivedListener((response) => {
      void handleResponse(response);
    });
    void Notifications.getLastNotificationResponseAsync().then(handleResponse);
    return () => subscription.remove();
  }, [isAuthenticated]);

  if (!isReady) {
    return null; // Or return a loading screen
  }

  const theme = isDark ? customDarkTheme : customLightTheme;

  return (
    <SafeAreaProvider>
      <PaperProvider theme={theme}>
        <I18nextProvider i18n={i18n}>
          <StatusBar style={isDark ? 'light' : 'dark'} />
          <Navigation />
        </I18nextProvider>
      </PaperProvider>
    </SafeAreaProvider>
  );
}
