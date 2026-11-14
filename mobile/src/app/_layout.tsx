import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { Platform } from 'react-native';
import { useState } from 'react';
import { ReducedMotionConfig } from 'react-native-reanimated';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import '@/i18n';
import { toReanimatedReduceMotion, useAppTheme } from '@/design/theme';
import { MobileRuntimeProvider } from '@/runtime/context';
import { DeliveryBridge } from '@/delivery/DeliveryBridge';
import { AccountStateGate } from '@/components/AccountStateGate';
import { LogoutRecoveryGate } from '@/components/LogoutRecoveryGate';
import { ScreenProtectionBoundary } from '@/components/ScreenProtectionBoundary';
import { useUIStore } from '@/store/uiStore';
import { MotionProvider } from '@/components/motion';

export default function RootLayout() {
  const [queryClient] = useState(() => new QueryClient({
    defaultOptions: {
      queries: {
        retry: 1,
        staleTime: 30_000,
      },
    },
  }));
  const { mode, palette } = useAppTheme();
  const motionPreference = useUIStore((state) => state.motionPreference);

  return (
    <SafeAreaProvider>
      <ReducedMotionConfig mode={toReanimatedReduceMotion(motionPreference)} />
      <ScreenProtectionBoundary>
        <QueryClientProvider client={queryClient}>
          <MotionProvider>
            <MobileRuntimeProvider>
                <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />
                <LogoutRecoveryGate>
                  <AccountStateGate>
                    <DeliveryBridge />
                    <Stack
                      screenOptions={{
                        headerShown: false,
                        // Dark mode must never flash the default white scene between routes.
                        contentStyle: { backgroundColor: palette.background },
                        // RN 0.86 + Fabric can crash in the native mounting
                        // transaction when Android native-stack transitions are
                        // enabled alongside Reanimated. Keep platform transitions
                        // on iOS while failing closed to an instantaneous route
                        // mount on Android.
                        animation: Platform.OS === 'android' ? 'none' : 'default',
                      }}
                    >
                      <Stack.Screen name="sign-in" />
                      <Stack.Screen name="(tabs)" />
                    </Stack>
                  </AccountStateGate>
                </LogoutRecoveryGate>
            </MobileRuntimeProvider>
          </MotionProvider>
        </QueryClientProvider>
      </ScreenProtectionBoundary>
    </SafeAreaProvider>
  );
}
