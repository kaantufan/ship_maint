import type { NativeStackNavigationOptions } from 'expo-router';
import { Platform } from 'react-native';

import { useAppTheme } from '@/design/theme';

// Shared options for the per-tab Stacks: tab roots (`index`) have no header, pushed detail screens do.
export function useTabStackScreenOptions(): (p: { route: { name: string } }) => NativeStackNavigationOptions {
  const { palette } = useAppTheme();
  return ({ route }) => ({
    headerShown: route.name !== 'index',
    // RN 0.86 + Fabric can crash in Android native-stack transitions alongside Reanimated (see the root layout).
    animation: Platform.OS === 'android' ? 'none' : 'default',
    headerTintColor: palette.action,
    headerStyle: { backgroundColor: palette.surface },
    headerTitleStyle: { color: palette.text },
    contentStyle: { backgroundColor: palette.background },
  });
}
