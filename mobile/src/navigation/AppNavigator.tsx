import React, { useEffect, useState } from 'react';
import {
  NavigationContainer,
  DefaultTheme,
  DarkTheme,
  createNavigationContainerRef,
} from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useTheme } from 'react-native-paper';

import { useAuthStore } from '@store/authStore';

// Screens
import LoginScreen from '@screens/LoginScreen';
import WorkOrderListScreen from '@screens/WorkOrderListScreen';
import WorkOrderDetailScreen from '@screens/WorkOrderDetailScreen';
import CreateWorkOrderScreen from '@screens/CreateWorkOrderScreen';
import QRScannerScreen from '@screens/QRScannerScreen';
import SettingsScreen from '@screens/SettingsScreen';

export type AuthStackParamList = {
  Login: undefined;
};

export type AppStackParamList = {
  WorkOrderList: { facilityId?: string; status?: string };
  WorkOrderDetail: { workOrderId: string };
  CreateWorkOrder: { equipmentId?: string; facilityId?: string };
  QRScanner: undefined;
  Settings: undefined;
};

export type RootStackParamList = {
  Auth: AuthStackParamList;
  App: AppStackParamList;
};

export const appNavigationRef = createNavigationContainerRef<AppStackParamList>();

export function openAuthorizedNotificationTarget(target: {
  screen: 'WorkOrderDetail';
  params: { workOrderId: string };
}): boolean {
  if (!appNavigationRef.isReady()) return false;
  appNavigationRef.navigate(target.screen, target.params);
  return true;
}

const AuthStack = createNativeStackNavigator<AuthStackParamList>();
const AppStack = createNativeStackNavigator<AppStackParamList>();

const AuthNavigator: React.FC = () => {
  const theme = useTheme();

  return (
    <AuthStack.Navigator
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: theme.colors.background },
      }}
    >
      <AuthStack.Screen name="Login" component={LoginScreen} />
    </AuthStack.Navigator>
  );
};

const AppNavigator: React.FC = () => {
  const theme = useTheme();

  return (
    <AppStack.Navigator
      screenOptions={{
        headerStyle: {
          backgroundColor: theme.colors.primary,
        },
        headerTintColor: '#fff',
        headerTitleStyle: {
          fontWeight: '600',
        },
      }}
    >
      <AppStack.Screen
        name="WorkOrderList"
        component={WorkOrderListScreen}
        options={{ title: 'İş Emirleri' }}
      />
      <AppStack.Screen
        name="WorkOrderDetail"
        component={WorkOrderDetailScreen}
        options={{ title: 'İş Emri Detayı' }}
      />
      <AppStack.Screen
        name="CreateWorkOrder"
        component={CreateWorkOrderScreen}
        options={{ title: 'Yeni İş Emri' }}
      />
      <AppStack.Screen
        name="QRScanner"
        component={QRScannerScreen}
        options={{ title: 'QR Tarayıcı' }}
      />
      <AppStack.Screen
        name="Settings"
        component={SettingsScreen}
        options={{ title: 'Ayarlar' }}
      />
    </AppStack.Navigator>
  );
};

const Navigation: React.FC = () => {
  const { isAuthenticated, isLoading, loadUser } = useAuthStore();
  const [isReady, setIsReady] = useState(false);
  const theme = useTheme();

  useEffect(() => {
    const init = async () => {
      await loadUser();
      setIsReady(true);
    };
    init();
  }, [loadUser]);

  if (!isReady || isLoading) {
    // Could return a loading screen here
    return null;
  }

  const navigationTheme = {
    ...(theme.dark ? DarkTheme : DefaultTheme),
    colors: {
      ...(theme.dark ? DarkTheme.colors : DefaultTheme.colors),
      primary: theme.colors.primary,
      background: theme.colors.background,
      card: theme.colors.surface,
      text: theme.colors.onSurface,
      border: theme.colors.outline,
      notification: theme.colors.error,
    },
  };

  return (
    <NavigationContainer ref={appNavigationRef} theme={navigationTheme}>
      {isAuthenticated ? <AppNavigator /> : <AuthNavigator />}
    </NavigationContainer>
  );
};

export default Navigation;
