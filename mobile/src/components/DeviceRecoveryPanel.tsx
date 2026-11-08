import type { MobileCurrentPrincipalDevice } from '@neryth/shared/mobile';
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { AppText as Text } from './AppText';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import { formatLocalizedDateTime, INVALID_LOCALIZED_VALUE } from '@/presentation/localizedFormatters';
import { useMobileRuntime } from '@/runtime/context';
import type { MobileDeviceLeaseState } from '@/runtime/types';
import { FieldRecordCard } from './FieldRecordCard';
import { StatusLabel } from './StatusLabel';

const leaseStateKey = {
  NO_LEASE: 'devices.leaseStates.NO_LEASE',
  VERIFYING: 'devices.leaseStates.VERIFYING',
  VALID: 'devices.leaseStates.VALID',
  EXPIRED: 'devices.leaseStates.EXPIRED',
  AMBIGUOUS: 'devices.leaseStates.AMBIGUOUS',
  REVOKED: 'devices.leaseStates.REVOKED',
} as const satisfies Record<MobileDeviceLeaseState, string>;

function safeDate(value: string | null, locale: string): string | null {
  if (!value) return null;
  const formatted = formatLocalizedDateTime(value, locale);
  return formatted === INVALID_LOCALIZED_VALUE ? null : formatted;
}

export function DeviceRecoveryPanel({ onBack }: Readonly<{ onBack?(): void }>) {
  const { t, i18n } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const { runtime, snapshot } = useMobileRuntime();
  const previousListState = useRef<typeof snapshot.deviceListState | null>(null);
  const previouslyOnline = useRef(false);
  const [armedDeviceId, setArmedDeviceId] = useState<string | null>(null);
  const [actionError, setActionError] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const offline = !snapshot.online;
  const listState = offline
    ? 'OFFLINE'
    : snapshot.deviceListState === 'READY' && snapshot.devices.length === 0
      ? 'EMPTY'
      : snapshot.deviceListState;
  const devices = snapshot.devices;

  useEffect(() => {
    const priorState = previousListState.current;
    const wasOnline = previouslyOnline.current;
    previousListState.current = snapshot.deviceListState;
    previouslyOnline.current = snapshot.online;
    const lifecycleStarted = priorState === null
      || !wasOnline
      || (snapshot.deviceListState === 'IDLE' && priorState !== 'IDLE');
    if (!snapshot.online || snapshot.deviceListState === 'LOADING' || !lifecycleStarted) return;
    void runtime.listDevices().catch(() => undefined);
  }, [runtime, snapshot.deviceListState, snapshot.online]);

  const refresh = async () => {
    setActionError(false);
    try { await runtime.listDevices(); } catch { setActionError(true); }
  };
  const revoke = async (device: MobileCurrentPrincipalDevice) => {
    setActionError(false);
    try {
      await runtime.revokeDevice(device.deviceId);
      setArmedDeviceId(null);
    } catch {
      setActionError(true);
    }
  };
  const signOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    setActionError(false);
    try { await runtime.logout(); } catch { setActionError(true); } finally { setSigningOut(false); }
  };

  const stateMessage = listState === 'LOADING' || listState === 'IDLE'
    ? t('devices.loading')
    : listState === 'OFFLINE'
      ? t('devices.offline')
      : listState === 'ERROR'
        ? t('devices.error')
        : listState === 'EMPTY'
          ? t('devices.empty')
          : null;
  const leaseExpiresAt = safeDate(snapshot.leaseExpiresAt, i18n.resolvedLanguage ?? i18n.language);

  return (
    <View style={styles.stack}>
      {onBack ? (
        <DeviceAction
          disabled={false}
          label={t('actions.back')}
          onPress={onBack}
          testID="device-recovery-back"
        />
      ) : null}
      <FieldRecordCard
        detail={leaseExpiresAt
          ? t('devices.leaseExpiresAt', { time: leaseExpiresAt })
          : t('devices.leaseUnavailable')}
        status={t('devices.leaseState', { state: t(leaseStateKey[snapshot.leaseState]) })}
        testID="device-offline-boundary"
        title={t('devices.recoveryTitle')}
      >
        <Text
          accessibilityRole="alert"
          maxFontSizeMultiplier={tokens.type.maximumScale}
          style={[styles.body, { color: palette.warning }]}
        >
          {t('devices.lostWarning')}
        </Text>
      </FieldRecordCard>

      {stateMessage ? (
        <View
          accessibilityLiveRegion={listState === 'LOADING' || listState === 'IDLE' ? 'polite' : 'assertive'}
          accessibilityRole="alert"
          style={[styles.state, { backgroundColor: palette.surface, borderColor: palette.border }]}
          testID={`device-list-${listState.toLowerCase()}`}
        >
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.text }]}>
            {stateMessage}
          </Text>
          {listState === 'ERROR' ? (
            <DeviceAction
              disabled={!snapshot.online}
              label={t('devices.retry')}
              onPress={refresh}
              testID="retry-devices"
            />
          ) : null}
        </View>
      ) : null}

      {devices.map((device) => {
        const revoking = snapshot.deviceActionDeviceId === device.deviceId;
        const armed = !offline && armedDeviceId === device.deviceId;
        const lastVerified = safeDate(device.lastSeenAt, i18n.resolvedLanguage ?? i18n.language);
        return (
          <FieldRecordCard
            detail={t('devices.registeredAt', {
              time: safeDate(device.registeredAt, i18n.resolvedLanguage ?? i18n.language)
                ?? t('context.neverSynced'),
            })}
            status={device.isCurrent ? t('devices.current') : t('devices.other')}
            testID={`device-${device.deviceId}`}
            title={device.deviceName}
            key={device.deviceId}
          >
            <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>
              {lastVerified ? t('devices.lastVerifiedAt', { time: lastVerified }) : t('devices.neverVerified')}
            </Text>
            <StatusLabel
              label={t('devices.platform', { platform: device.platform })}
              tone={device.isCurrent ? 'active' : 'neutral'}
            />
            {armed ? (
              <View style={[styles.confirmation, { borderColor: palette.critical }]}>
                <Text
                  accessibilityLiveRegion="assertive"
                  accessibilityRole="alert"
                  maxFontSizeMultiplier={tokens.type.maximumScale}
                  style={[styles.body, { color: palette.critical }]}
                >
                  {t(device.isCurrent ? 'devices.confirmCurrent' : 'devices.confirmOther')}
                </Text>
                <DeviceAction
                  critical
                  busy={revoking}
                  disabled={offline || revoking}
                  label={revoking ? t('devices.revoking') : t('devices.confirmRevoke')}
                  onPress={() => revoke(device)}
                  testID={`confirm-device-revoke-${device.deviceId}`}
                />
                <DeviceAction
                  disabled={revoking}
                  label={t('actions.cancel')}
                  onPress={() => setArmedDeviceId(null)}
                  testID={`cancel-device-revoke-${device.deviceId}`}
                />
              </View>
            ) : (
              <DeviceAction
                critical
                disabled={offline || snapshot.deviceActionDeviceId !== null}
                label={t(device.isCurrent ? 'devices.revokeCurrent' : 'devices.revokeOther')}
                onPress={() => setArmedDeviceId(device.deviceId)}
                testID={`arm-device-revoke-${device.deviceId}`}
              />
            )}
          </FieldRecordCard>
        );
      })}

      {actionError ? (
        <Text
          accessibilityLiveRegion="assertive"
          accessibilityRole="alert"
          maxFontSizeMultiplier={tokens.type.maximumScale}
          style={[styles.body, { color: palette.critical }]}
          testID="device-action-error"
        >
          {t('devices.actionFailed')}
        </Text>
      ) : null}
      <DeviceAction
        busy={signingOut}
        disabled={signingOut}
        label={t('field.more.signOut')}
        onPress={signOut}
        testID="device-recovery-sign-out"
      />
    </View>
  );
}

function DeviceAction({ busy = false, critical = false, disabled, label, onPress, testID }: Readonly<{
  critical?: boolean;
  busy?: boolean;
  disabled: boolean;
  label: string;
  onPress(): void | Promise<void>;
  testID: string;
}>) {
  const { palette, tokens } = useAppTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ busy, disabled }}
      disabled={disabled}
      onPress={() => { void Promise.resolve().then(onPress); }}
      style={[
        styles.button,
        {
          backgroundColor: critical ? palette.critical : palette.action,
          minHeight: tokens.size.minimumTouchTarget,
          opacity: disabled ? 0.55 : 1,
        },
      ]}
      testID={testID}
    >
      <Text
        maxFontSizeMultiplier={tokens.type.maximumScale}
        style={[styles.buttonText, { color: critical ? palette.surface : palette.onAction }]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  button: { alignItems: 'center', borderRadius: 10, justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 8 },
  buttonText: { fontSize: 16, fontWeight: '800', textAlign: 'center', writingDirection: 'auto' },
  confirmation: { borderRadius: 10, borderWidth: 1, gap: 10, padding: 12 },
  stack: { gap: 12 },
  state: { borderRadius: 12, borderWidth: 1, gap: 12, padding: 16 },
});
