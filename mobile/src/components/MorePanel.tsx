import * as Linking from 'expo-linking';
import { legalDocumentUrl } from '@/presentation/externalUrl';
import { useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { StyleSheet, View } from 'react-native';
import { AppText as Text } from './AppText';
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
import { Button } from './Button';
import { FieldRecordCard } from './FieldRecordCard';
import { ListRow, ListSection } from './ListSection';
import { refetchIfEnabled, useScaffoldRefresh } from './ScaffoldRefresh';
import { StatusLabel } from './StatusLabel';
import { SuccessNotice } from './SuccessNotice';
import { SubscriptionDetailsCard } from './SubscriptionDetailsCard';
import { SyncCenter } from './SyncCenter';
import { useInbox, useSyncRecoveryReceipts } from '@/field/queries';
import { workDraftEvidenceItems, type UnsentWork } from '@/features/work-execution';
import { UnsentWorkCard, stuckUnsentWork, useUnsentWork } from './UnsentWorkCard';
import { isDisposableMobileE2eEnabled, recordDevelopmentE2eSettingsDiagnostic } from '@/e2e/developmentE2e';
import type { SettingsDiagnosticEvent } from '@/e2e/settingsDiagnostics';

function safeSettingsDiagnostic(event: SettingsDiagnosticEvent): void {
  try { recordDevelopmentE2eSettingsDiagnostic({ event }); } catch { /* Diagnostics never affect actions. */ }
}

function logoutDiagnostic(): typeof safeSettingsDiagnostic | undefined {
  try { return isDisposableMobileE2eEnabled() ? safeSettingsDiagnostic : undefined; } catch { return undefined; }
}

export function MorePanel() {
  const { t } = useTranslation();
  const { palette } = useAppTheme();
  const { runtime, snapshot } = useMobileRuntime();
  const router = useRouter();
  const queryClient = useQueryClient();
  const deliveryError = useDeliveryStore((state) => state.errorCode);
  const [actionError, setActionError] = useState(false);
  const [switchedFacilityId, setSwitchedFacilityId] = useState<string | null>(null);
  // Set when sign-out found work this phone has not sent (null list: the check itself failed).
  const [signOutConfirm, setSignOutConfirm] = useState<{ unsent: readonly UnsentWork[] | null } | null>(null);
  const signOutDiagnostic = logoutDiagnostic();
  const unsentWork = useUnsentWork();
  const facilities = runtime.availableFacilities();
  const facilityBusy = snapshot.facilitySelection.status === 'SWITCHING'
    || snapshot.facilitySelection.status === 'VERIFYING';
  const inbox = useInbox();
  const recoveryReceipts = useSyncRecoveryReceipts();
  useScaffoldRefresh(() => Promise.all([refetchIfEnabled(inbox.query), refetchIfEnabled(recoveryReceipts.query)]));
  const attentions = inbox.query.data?.items.filter((item) => item.kind === 'SYNC_ATTENTION') ?? [];
  const syncState = snapshot.draft?.status;
  const canWrite = snapshot.accountAccess?.mode === 'FULL' && snapshot.writeAuthority === 'FULL';
  const accountProfile = resolveAccountProfile(snapshot.principal, snapshot.activeFacility, snapshot.online);
  const securityNeedsAction = snapshot.biometricState === 'INVALIDATED' || Boolean(deliveryError);

  return (
    <View style={styles.stack}>
      <AccountProfileCard profile={accountProfile} />
      <ListSection bare title={t('field.more.sections.sync')}>
        <View style={styles.stack}>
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
              if (receipt.outcome === 'CORRECTION_REQUIRED') router.navigate('/(tabs)');
            }}
            unsentWork={unsentWork.data ?? []}
            workItems={snapshot.workItems}
          />
          <Action label={t('field.more.syncNow')} variant="primary" disabled={!snapshot.online || !canWrite} onError={() => setActionError(true)} onPress={() => runtime.resumeOnline()} testID="sync-now" />
          <UnsentWorkCard items={stuckUnsentWork(unsentWork.data)} />
        </View>
      </ListSection>
      {snapshot.draft && workDraftEvidenceItems(snapshot.draft).some((evidence) => evidence.state === 'LOW_STORAGE') ? (
        <FieldRecordCard status={t('states.needsAction.label')} statusTone="warning" testID="low-storage-guidance" title={t('field.more.lowStorageTitle')}>
          <Text accessibilityRole="alert" style={[styles.body, { color: palette.warning }]}>{t('field.more.lowStorageDescription')}</Text>
        </FieldRecordCard>
      ) : null}
      {/* With a single facility there is nothing to switch, so the radio list would only be noise. */}
      {facilities.length > 1 ? <ListSection radioGroup footer={t('field.more.facilityDescription')} testID="facility-switcher" title={t('field.more.sections.facility')}>
        {facilities.map((facility) => (
          <Choice
            key={facility.id}
            testID={`facility-switch-option-${facility.id}`}
            label={`${facility.name} · ${t(sectorTranslationKey(facility.manifest.sector))}`}
            selected={facility.id === snapshot.activeFacility?.id}
            disabled={facilityBusy}
            onError={() => setActionError(true)}
            onPress={async () => {
              setSwitchedFacilityId(null);
              await runtime.switchFacility(facility.id);
              setSwitchedFacilityId(facility.id);
              await queryClient.invalidateQueries({ queryKey: ['mobile-field'] });
            }}
          />
        ))}
      </ListSection> : null}
      {switchedFacilityId !== null && switchedFacilityId === snapshot.activeFacility?.id ? (
        <SuccessNotice message={t('field.more.facilitySwitched', { facility: snapshot.activeFacility.name })} testID="facility-switched" />
      ) : null}
      <AccountSettingsCard />
      <ListSection title={t('field.more.sections.security')}>
        <ListRow
          icon="shield-checkmark-outline"
          onPress={() => router.push('/(tabs)/more/security')}
          subtitle={t('field.more.securityRowSubtitle')}
          testID="account-row-security"
          title={t('field.more.securityRowTitle')}
          trailing={securityNeedsAction ? <StatusLabel label={t('states.needsAction.label')} tone="warning" /> : undefined}
        />
        <ListRow
          icon="phone-portrait-outline"
          onPress={() => router.push('/(tabs)/more/devices')}
          subtitle={t('field.more.deviceRecoveryDescription')}
          testID="device-recovery-guidance"
          title={t('field.more.deviceRecoveryTitle')}
        />
      </ListSection>
      {snapshot.principal?.role !== 'REQUESTER' ? (
        <ListSection>
          <ListRow
            icon="sparkles-outline"
            onPress={() => router.push('/(tabs)/more/assistant')}
            subtitle={t('assistant.rowSubtitle')}
            testID="account-row-assistant"
            title={t('assistant.title')}
          />
        </ListSection>
      ) : null}
      <ListSection title={t('field.more.sections.privacy')}>
        <ListRow
          icon="lock-closed-outline"
          onPress={() => router.push('/(tabs)/more/privacy')}
          subtitle={t('field.more.privacyDescription')}
          testID="account-row-privacy"
          title={t('field.more.privacyTitle')}
        />
      </ListSection>
      {actionError ? <Text accessibilityRole="alert" style={[styles.body, { color: palette.critical }]} testID="more-action-error">{t('field.more.actionFailed')}</Text> : null}
      {signOutConfirm ? (
        <FieldRecordCard status={t('states.needsAction.label')} statusTone="critical" testID="sign-out-unsent" title={t('field.more.signOutUnsentTitle')}>
          <View style={styles.stack}>
            <Text accessibilityRole="alert" style={[styles.body, { color: palette.critical }]} testID="sign-out-unsent-body">
              {signOutConfirm.unsent
                ? t('field.more.signOutUnsentBody', {
                  count: signOutConfirm.unsent.length,
                  names: signOutConfirm.unsent.map((work) => work.title).join(', '),
                })
                : t('field.more.signOutCheckFailed')}
            </Text>
            {snapshot.online && canWrite ? (
              <Action label={t('field.more.syncNow')} variant="primary" onError={() => setActionError(true)} onPress={async () => {
                setSignOutConfirm(null);
                await runtime.resumeOnline();
              }} testID="sign-out-unsent-sync" />
            ) : null}
            <Action label={t('actions.cancel')} onPress={() => setSignOutConfirm(null)} testID="sign-out-unsent-cancel" />
            <Action label={t('field.more.signOutAnyway')} {...(signOutDiagnostic ? { diagnostic: signOutDiagnostic } : {})} onError={() => setActionError(true)} onPress={() => runtime.logout()} testID="sign-out-confirm" />
          </View>
        </FieldRecordCard>
      ) : (
        <Action label={t('field.more.signOut')} {...(signOutDiagnostic ? { diagnostic: signOutDiagnostic } : {})} onError={() => setActionError(true)} onPress={async () => {
          let unsent: readonly UnsentWork[] | null;
          try {
            // Already frozen or removed work cannot be lost by signing out; everything else can.
            unsent = (await runtime.listUnsentWork()).filter((work) => work.reason !== 'FROZEN' && work.reason !== 'REMOVED');
          } catch {
            unsent = null;
          }
          if (unsent !== null && unsent.length === 0) return runtime.logout();
          setSignOutConfirm({ unsent });
          return undefined;
        }} testID="sign-out" />
      )}
    </View>
  );
}

// Sub-page of the Account root: biometric unlock and notification delivery.
export function MoreSecuritySection() {
  const { t } = useTranslation();
  const { palette } = useAppTheme();
  const { runtime, snapshot } = useMobileRuntime();
  const push = useDeliveryStore((state) => state.push);
  const realtime = useDeliveryStore((state) => state.realtime);
  const deliveryError = useDeliveryStore((state) => state.errorCode);
  const [actionError, setActionError] = useState(false);
  const [biometricBusy, setBiometricBusy] = useState(false);
  const [biometricError, setBiometricError] = useState(false);
  const canWrite = snapshot.accountAccess?.mode === 'FULL' && snapshot.writeAuthority === 'FULL';
  const canConfigureBiometrics = runtime.canConfigureBiometrics();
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
      <FieldRecordCard
        detail={t(`field.more.biometric.${snapshot.biometricState.toLowerCase()}Description`)}
        status={snapshot.biometricState === 'INVALIDATED' ? t('states.needsAction.label') : undefined}
        statusTone="warning"
        testID="biometric-settings"
        title={t('field.more.biometric.title')}
      >
        {snapshot.biometricState === 'OFF' ? (
          <Action
            label={t('field.more.biometric.enable')}
            disabled={biometricBusy || !canConfigureBiometrics}
            disabledReason={canConfigureBiometrics ? undefined : t('field.more.biometric.unavailableReason')}
            onPress={() => changeBiometrics(true)}
            testID="enable-biometrics"
          />
        ) : snapshot.biometricState === 'ENABLED' ? (
          <Action
            label={t('field.more.biometric.disable')}
            disabled={biometricBusy || !canConfigureBiometrics}
            disabledReason={canConfigureBiometrics ? undefined : t('field.more.biometric.unavailableReason')}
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
      <FieldRecordCard detail={t('field.more.deliveryDescription', { push: t(`field.delivery.${push}`), realtime: t(`field.delivery.${realtime}`) })} status={deliveryError ? t('states.needsAction.label') : undefined} statusTone="warning" reserveStatus={t('states.needsAction.label')} testID="delivery-settings" title={t('field.more.deliveryTitle')}>
        <Action
          label={t(push === 'ready' ? 'field.more.pushEnabled' : 'field.more.enablePush')}
          disabled={push === 'connecting' || push === 'ready' || !snapshot.online || !canWrite}
          onError={() => setActionError(true)}
          onPress={() => enableDirectPush(runtime, t('field.more.notificationChannel'))}
          testID="enable-push"
        />
      </FieldRecordCard>
      {actionError ? <Text accessibilityRole="alert" style={[styles.body, { color: palette.critical }]} testID="more-action-error">{t('field.more.actionFailed')}</Text> : null}
    </View>
  );
}

// Sub-page of the Account root: subscription dates, privacy policy and account deletion.
export function MorePrivacySection() {
  const { t, i18n } = useTranslation();
  const { palette } = useAppTheme();
  const { runtime, snapshot } = useMobileRuntime();
  const [actionError, setActionError] = useState(false);
  const legalActions = ([
    ['privacy', 'field.more.openPrivacy', 'open-privacy'],
    ['accountDeletion', 'field.more.openAccountDeletion', 'open-account-deletion'],
  ] as const).map(([document, labelKey, testID]) => {
    const url = legalDocumentUrl(document, i18n.language);
    return <Action key={testID} label={t(labelKey)} disabled={!url} onError={() => setActionError(true)} onPress={() => url ? Linking.openURL(url) : undefined} testID={testID} />;
  });
  return (
    <View style={styles.stack}>
      <SubscriptionDetailsCard access={snapshot.accountAccess} issuedAt={snapshot.principal?.issuedAt ?? null} online={snapshot.online} />
      <FieldRecordCard detail={t('field.more.privacyDescription')} testID="privacy-settings" title={t('field.more.privacyTitle')}>
        {legalActions}
        <AccountPrivacyControls online={snapshot.online} onRequestDeletion={(currentPassword, reason) => runtime.requestAccountDeletion(currentPassword, reason)} />
      </FieldRecordCard>
      {actionError ? <Text accessibilityRole="alert" style={[styles.body, { color: palette.critical }]} testID="more-action-error">{t('field.more.actionFailed')}</Text> : null}
    </View>
  );
}

// Facility radio row: same press contract as before (rejections surface through onError).
function Choice({ label, selected, onPress, onError, testID, disabled = false }: {
  label: string; selected: boolean; onPress(): void | Promise<unknown>; onError?(): void; testID: string; disabled?: boolean;
}) {
  return <ListRow role="radio" title={label} selected={selected} disabled={disabled} testID={testID} onPress={() => {
    void Promise.resolve().then(onPress).catch(() => onError?.());
  }} />;
}

// Thin adapter over the shared Button. The logout diagnostic sequencing below is contract-pinned and must stay verbatim.
function Action({ label, onPress, onError, diagnostic, testID, disabled = false, disabledReason, variant }: {
  label: string; onPress(): void | Promise<unknown>; onError?(): void; testID: string; disabled?: boolean; disabledReason?: string | undefined; variant?: 'primary' | 'secondary';
  diagnostic?: (event: SettingsDiagnosticEvent) => void;
}) {
  return <Button label={label} disabled={disabled} disabledReason={disabledReason} {...(variant ? { variant } : {})} onPressIn={diagnostic ? () => diagnostic('LOGOUT_PRESS_IN') : undefined} onPress={() => {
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
  }} testID={testID} />;
}

const styles = StyleSheet.create({
  body: { fontSize: 15, lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  stack: { gap: 12 },
});
