import type { PropsWithChildren } from 'react';
import { View } from 'react-native';

import type { FieldProjectionStatus } from '@/field/projectionCache';
import { FieldStatePanel } from './FieldStatePanel';

export function FieldProjectionState({
  state,
  empty,
  pending = false,
  error = false,
  onRetry,
  testID,
  children,
}: PropsWithChildren<{
  state: FieldProjectionStatus | undefined;
  empty: boolean;
  pending?: boolean;
  error?: boolean;
  onRetry?: () => void;
  testID: string;
}>) {
  if (pending) return <FieldStatePanel state="loading" testID={`${testID}-loading`} />;
  if (state === 'FORBIDDEN') return <FieldStatePanel state="permissionDenied" testID={`${testID}-permission-denied`} />;
  if (state === 'NONE') return <FieldStatePanel state="offlineNoCache" testID={`${testID}-offline-no-cache`} />;
  if (error || state === undefined) {
    return <FieldStatePanel {...(onRetry ? { onRetry } : {})} state="stale" testID={`${testID}-error`} />;
  }
  if (state === 'FRESH' && empty) return <FieldStatePanel state="empty" testID={`${testID}-empty`} />;
  return (
    <View style={{ gap: 12 }}>
      {state === 'STALE' ? <FieldStatePanel state="stale" testID={`${testID}-stale`} /> : null}
      {children}
    </View>
  );
}
