import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useState } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import '@/i18n';
import { useAppTheme } from '@/design/theme';
import { MobileRuntimeProvider } from '@/runtime/context';
import { DeliveryBridge } from '@/delivery/DeliveryBridge';
import { AccountStateGate } from '@/components/AccountStateGate';
import { LogoutRecoveryGate } from '@/components/LogoutRecoveryGate';
import { ScreenProtectionBoundary } from '@/components/ScreenProtectionBoundary';

export default function RootLayout() {
  const [queryClient] = useState(() => new QueryClient({
    defaultOptions: {
      queries: {
        retry: 1,
        staleTime: 30_000,
      },
    },
  }));
  const { mode } = useAppTheme();

  return (
    <SafeAreaProvider>
      <ScreenProtectionBoundary>
        <QueryClientProvider client={queryClient}>
          <MobileRuntimeProvider>
            <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />
            <LogoutRecoveryGate>
              <AccountStateGate>
                <DeliveryBridge />
                <Stack screenOptions={{ headerShown: false }}>
                  <Stack.Screen name="sign-in" />
                  <Stack.Screen name="(tabs)" />
                </Stack>
              </AccountStateGate>
            </LogoutRecoveryGate>
          </MobileRuntimeProvider>
        </QueryClientProvider>
      </ScreenProtectionBoundary>
    </SafeAreaProvider>
  );
}
