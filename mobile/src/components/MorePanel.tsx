import * as Linking from 'expo-linking';
import { useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import { enableDirectPush } from '@/delivery';
import { sectorTranslationKey } from '@/i18n/fieldLabels';
import { resolveAccountProfile } from '@/presentation/accountDetails';
import { useMobileRuntime } from '@/runtime/context';
import { useDeliveryStore } from '@/store/deliveryStore';
import { AccountPrivacyControls } from './AccountPrivacyControls';
import { AccountProfileCard } from './AccountProfileCard';
import { AccountSettingsCard } from './AccountSettingsCard';
import { FieldRecordCard } from './FieldRecordCard';
import { SubscriptionDetailsCard } from './SubscriptionDetailsCard';
import { SyncCenter } from './SyncCenter';
import { useInbox, useSyncRecoveryReceipts } from '@/field/queries';
import { workDraftEvidenceItems } from '@/features/work-execution';
import { isDisposableMobileE2eEnabled, recordDevelopmentE2eSettingsDiagnostic } from '@/e2e/developmentE2e';
import type { SettingsDiagnosticEvent } from '@/e2e/settingsDiagnostics';

function safeSettingsDiagnostic(event: SettingsDiagnosticEvent): void {
  try { recordDevelopmentE2eSettingsDiagnostic({ event }); } catch { /* Diagnostics never affect actions. */ }
}

function logoutDiagnostic(): typeof safeSettingsDiagnostic | undefined {
  try { return isDisposableMobileE2eEnabled() ? safeSettingsDiagnostic : undefined; } catch { return undefined; }
}

function safeExternalUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.toString() : null;
  } catch { return null; }
}

export function MorePanel() {
  const { t } = useTranslation();
  const { palette } = useAppTheme();
  const { runtime, snapshot } = useMobileRuntime();
  const router = useRouter();
  const queryClient = useQueryClient();
  const push = useDeliveryStore((state) => state.push);
  const realtime = useDeliveryStore((state) => state.realtime);
  const deliveryError = useDeliveryStore((state) => state.errorCode);
  const [actionError, setActionError] = useState(false);
  const [biometricBusy, setBiometricBusy] = useState(false);
  const [biometricError, setBiometricError] = useState(false);
  const signOutDiagnostic = logoutDiagnostic();
  const facilities = runtime.availableFacilities();
  const facilityBusy = snapshot.facilitySelection.status === 'SWITCHING'
    || snapshot.facilitySelection.status === 'VERIFYING';
  const privacyUrl = safeExternalUrl(process.env.EXPO_PUBLIC_NERYTH_PRIVACY_URL);
  const inbox = useInbox();
  const recoveryReceipts = useSyncRecoveryReceipts();
  const attentions = inbox.query.data?.items.filter((item) => item.kind === 'SYNC_ATTENTION') ?? [];
  const syncState = snapshot.draft?.status;
  const canWrite = snapshot.accountAccess?.mode === 'FULL' && snapshot.writeAuthority === 'FULL';
  const canConfigureBiometrics = runtime.canConfigureBiometrics();
  const accountProfile = resolveAccountProfile(snapshot.principal, snapshot.activeFacility, snapshot.online);
  const biometricPrompt = {
    promptMessage: t('workExecution.biometric.promptMessage'),
    promptDescription: t('workExecution.biometric.promptDescription'),
    promptSubtitle: t('workExecution.biometric.promptSubtitle'),
    cancelLabel: t('actions.cancel'),
  };
  const changeBiometrics = async (enabled: boolean) => {
    setBiometricBusy(true);
    setBiometricError(false);
    try {
      if (enabled) await runtime.enableBiometrics(biometricPrompt);
      else await runtime.disableBiometrics();
    } catch {
      setBiometricError(true);
    } finally {
      setBiometricBusy(false);
    }
  };

  return (
    <View style={styles.stack}>
      <AccountProfileCard profile={accountProfile} />
      <SubscriptionDetailsCard access={snapshot.accountAccess} issuedAt={snapshot.principal?.issuedAt ?? null} online={snapshot.online} />
      <SyncCenter
        attentions={attentions}
        recoveredReceipts={recoveryReceipts.query.data ?? []}
        historyUnavailable={recoveryReceipts.query.isError}
        historyStatus={recoveryReceipts.query.isError ? 'unavailable'
          : recoveryReceipts.query.isPending ? (recoveryReceipts.query.isEnabled ? 'loading' : 'unknown')
            : recoveryReceipts.query.isSuccess ? 'ready' : 'unknown'}
        inbox={{
          state: inbox.query.isEnabled ? inbox.query.data?.state : undefined,
          pending: inbox.query.isEnabled && inbox.query.isPending,
          error: inbox.query.error,
          online: snapshot.online,
          onRetry: () => { void inbox.query.refetch().catch(() => undefined); },
        }}
        {...(syncState ? { state: syncState } : {})}
        onRecovered={(receipt) => {
          if (receipt.outcome === 'CORRECTION_REQUIRED') router.push('/(tabs)/work');
        }}
      />
      <Action label={t('field.more.syncNow')} disabled={!snapshot.online || !canWrite} onError={() => setActionError(true)} onPress={() => runtime.resumeOnline()} testID="sync-now" />
      <FieldRecordCard detail={t('field.more.facilityDescription')} testID="facility-switcher" title={t('field.more.facilityTitle')}>
        <View accessibilityRole="radiogroup" style={styles.wrap}>
          {facilities.map((facility) => (
            <Choice
              key={facility.id}
              testID={`facility-switch-option-${facility.id}`}
              label={`${facility.name} · ${t(sectorTranslationKey(facility.manifest.sector))}`}
              selected={facility.id === snapshot.activeFacility?.id}
              disabled={facilityBusy}
              onError={() => setActionError(true)}
              onPress={async () => {
                await runtime.switchFacility(facility.id);
                await queryClient.invalidateQueries({ queryKey: ['mobile-field'] });
              }}
            />
          ))}
        </View>
      </FieldRecordCard>
      <AccountSettingsCard />
      <FieldRecordCard
        actionLabel={t('field.more.manageDevices')}
        detail={t('field.more.deviceRecoveryDescription')}
        onPress={() => router.push('/(tabs)/devices')}
        testID="device-recovery-guidance"
        title={t('field.more.deviceRecoveryTitle')}
      />
      <FieldRecordCard
        detail={t(`field.more.biometric.${snapshot.biometricState.toLowerCase()}Description`)}
        status={snapshot.biometricState === 'INVALIDATED' ? t('states.needsAction.label') : undefined}
        testID="biometric-settings"
        title={t('field.more.biometric.title')}
      >
        {snapshot.biometricState === 'OFF' ? (
          <Action
            label={t('field.more.biometric.enable')}
            disabled={biometricBusy || !canConfigureBiometrics}
            onPress={() => changeBiometrics(true)}
            testID="enable-biometrics"
          />
        ) : snapshot.biometricState === 'ENABLED' ? (
          <Action
            label={t('field.more.biometric.disable')}
            disabled={biometricBusy || !canConfigureBiometrics}
            onPress={() => changeBiometrics(false)}
            testID="disable-biometrics"
          />
        ) : canConfigureBiometrics ? (
          <Action
            label={t('field.more.biometric.reEnable')}
            disabled={biometricBusy}
            onPress={() => changeBiometrics(true)}
            testID="reenable-biometrics"
          />
        ) : null}
        {biometricError ? (
          <Text accessibilityLiveRegion="polite" accessibilityRole="alert" style={[styles.body, { color: palette.critical }]}>
            {t('field.more.biometric.actionFailed')}
          </Text>
        ) : null}
      </FieldRecordCard>
      {snapshot.draft && workDraftEvidenceItems(snapshot.draft).some((evidence) => evidence.state === 'LOW_STORAGE') ? (
        <FieldRecordCard status={t('states.needsAction.label')} testID="low-storage-guidance" title={t('field.more.lowStorageTitle')}>
          <Text accessibilityRole="alert" style={[styles.body, { color: palette.warning }]}>{t('field.more.lowStorageDescription')}</Text>
        </FieldRecordCard>
      ) : null}
      <FieldRecordCard detail={t('field.more.deliveryDescription', { push: t(`field.delivery.${push}`), realtime: t(`field.delivery.${realtime}`) })} status={deliveryError ? t('states.needsAction.label') : undefined} reserveStatus={t('states.needsAction.label')} testID="delivery-settings" title={t('field.more.deliveryTitle')}>
        <Action
          label={t(push === 'ready' ? 'field.more.pushEnabled' : 'field.more.enablePush')}
          disabled={push === 'connecting' || push === 'ready' || !snapshot.online || !canWrite}
          onError={() => setActionError(true)}
          onPress={() => enableDirectPush(runtime, t('field.more.notificationChannel'))}
          testID="enable-push"
        />
      </FieldRecordCard>
      <FieldRecordCard detail={t('field.more.privacyDescription')} testID="privacy-settings" title={t('field.more.privacyTitle')}>
        <Action label={t('field.more.openPrivacy')} disabled={!privacyUrl} onError={() => setActionError(true)} onPress={() => privacyUrl ? Linking.openURL(privacyUrl) : undefined} testID="open-privacy" />
        <AccountPrivacyControls online={snapshot.online} onRequestDeletion={(currentPassword, reason) => runtime.requestAccountDeletion(currentPassword, reason)} />
      </FieldRecordCard>
      {actionError ? <Text accessibilityRole="alert" style={[styles.body, { color: palette.critical }]} testID="more-action-error">{t('field.more.actionFailed')}</Text> : null}
      <Action label={t('field.more.signOut')} {...(signOutDiagnostic ? { diagnostic: signOutDiagnostic } : {})} onError={() => setActionError(true)} onPress={() => runtime.logout()} testID="sign-out" />
    </View>
  );
}

function Choice({ label, selected, onPress, onError, testID, disabled = false }: {
  label: string; selected: boolean; onPress(): void | Promise<unknown>; onError?(): void; testID: string; disabled?: boolean;
}) {
  const { palette, tokens } = useAppTheme();
  const [focused, setFocused] = useState(false);
  return <Pressable testID={testID} accessibilityRole="radio" accessibilityState={{ checked: selected, disabled }} disabled={disabled} onPress={() => {
    void Promise.resolve().then(onPress).catch(() => onError?.());
  }} onBlur={() => setFocused(false)} onFocus={() => setFocused(true)} style={[styles.choice, {
    backgroundColor: selected ? palette.action : palette.surface,
    borderColor: selected || focused ? palette.focus : palette.border,
    borderWidth: selected || focused ? tokens.accessibility.focusIndicatorWidth : 1,
    minHeight: tokens.size.minimumTouchTarget,
    opacity: disabled ? 0.55 : 1,
  }]}><Text maxFontSizeMultiplier={tokens.type.maximumScale} style={{ color: selected ? palette.onAction : palette.text, fontWeight: '800' }}>{label}</Text></Pressable>;
}

function Action({ label, onPress, onError, diagnostic, testID, disabled = false, tone = 'action' }: {
  label: string; onPress(): void | Promise<unknown>; onError?(): void; testID: string; disabled?: boolean; tone?: 'action' | 'critical';
  diagnostic?: (event: SettingsDiagnosticEvent) => void;
}) {
  const { palette, tokens } = useAppTheme();
  const [focused, setFocused] = useState(false);
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPressIn={diagnostic ? () => diagnostic('LOGOUT_PRESS_IN') : undefined} onPress={() => {
    if (!diagnostic) {
      void Promise.resolve().then(onPress).catch(() => onError?.());
      return;
    }
    if (diagnostic) diagnostic('LOGOUT_PRESS');
    void Promise.resolve().then(() => {
      if (diagnostic) diagnostic('LOGOUT_INVOKED');
      return onPress();
    }).then(() => {
      if (diagnostic) diagnostic('LOGOUT_RESOLVED');
    }).catch(() => {
      if (diagnostic) diagnostic('LOGOUT_REJECTED');
      onError?.();
    });
  }} onBlur={() => setFocused(false)} onFocus={() => setFocused(true)} style={[styles.button, {
    backgroundColor: tone === 'critical' ? palette.critical : palette.action,
    borderColor: focused ? palette.focus : tone === 'critical' ? palette.critical : palette.action,
    borderWidth: focused ? tokens.accessibility.focusIndicatorWidth : 1,
    minHeight: tokens.size.minimumTouchTarget,
    opacity: disabled ? 0.55 : 1,
  }]} testID={testID}><Text maxFontSizeMultiplier={tokens.type.maximumScale} style={{ color: tone === 'critical' ? palette.surface : palette.onAction, fontWeight: '800' }}>{label}</Text></Pressable>;
}

const styles = StyleSheet.create({
  body: { fontSize: 15, lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  button: { alignItems: 'center', borderRadius: 10, justifyContent: 'center', paddingHorizontal: 16 },
  choice: { alignItems: 'center', borderRadius: 10, justifyContent: 'center', paddingHorizontal: 12 },
  stack: { gap: 12 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
