import type { PropsWithChildren } from 'react';
import { View } from 'react-native';

import { MobileApiError } from '@/api/client';
import type { FieldProjectionStatus } from '@/field/projectionCache';
import { FieldStatePanel } from './FieldStatePanel';

export function FieldProjectionState({
  state,
  empty,
  pending = false,
  error = null,
  onRetry,
  testID,
  children,
}: PropsWithChildren<{
  state: FieldProjectionStatus | undefined;
  empty: boolean;
  pending?: boolean;
  error?: unknown;
  onRetry?: () => void;
  testID: string;
}>) {
  if (pending) return <FieldStatePanel state="loading" testID={`${testID}-loading`} />;
  if (state === 'FORBIDDEN') return <FieldStatePanel state="permissionDenied" testID={`${testID}-permission-denied`} />;
  if (state === 'NONE') return <FieldStatePanel state="offlineNoCache" testID={`${testID}-offline-no-cache`} />;
  if (state === undefined && error instanceof MobileApiError && [401, 403].includes(error.status)) {
    return <FieldStatePanel {...(onRetry ? { onRetry } : {})} state="permissionDenied" testID={`${testID}-permission-denied`} />;
  }
  if (state === undefined) return <FieldStatePanel {...(onRetry ? { onRetry } : {})} state="unavailable" testID={`${testID}-unavailable`} />;
  if (state === 'FRESH' && empty) return <FieldStatePanel state="empty" testID={`${testID}-empty`} />;
  return (
    <View style={{ gap: 12 }}>
      {state === 'STALE' ? <FieldStatePanel state="stale" testID={`${testID}-stale`} /> : null}
      {children}
    </View>
  );
}
