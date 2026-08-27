import * as Linking from 'expo-linking';
import { useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MobileSyncRecoveryCommandResponse } from '@neryth/shared/mobile';

import { useAppTheme } from '@/design/theme';
import { enableDirectPush } from '@/delivery';
import { changeAppLocale, SUPPORTED_LOCALES, type SupportedLocale } from '@/i18n';
import { sectorTranslationKey } from '@/i18n/fieldLabels';
import { useMobileRuntime } from '@/runtime/context';
import { useDeliveryStore } from '@/store/deliveryStore';
import { FieldRecordCard } from './FieldRecordCard';
import { SyncCenter } from './SyncCenter';
import { useInbox } from '@/field/queries';
import { workDraftEvidenceItems } from '@/features/work-execution';

function safeExternalUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.toString() : null;
  } catch { return null; }
}

export function MorePanel() {
  const { t, i18n } = useTranslation();
  const { palette } = useAppTheme();
  const { runtime, snapshot } = useMobileRuntime();
  const router = useRouter();
  const queryClient = useQueryClient();
  const push = useDeliveryStore((state) => state.push);
  const realtime = useDeliveryStore((state) => state.realtime);
  const deliveryError = useDeliveryStore((state) => state.errorCode);
  const [deletionArmed, setDeletionArmed] = useState(false);
  const [deletionBusy, setDeletionBusy] = useState(false);
  const [deletionError, setDeletionError] = useState(false);
  const [actionError, setActionError] = useState(false);
  const [biometricBusy, setBiometricBusy] = useState(false);
  const [biometricError, setBiometricError] = useState(false);
  const [recoveredReceipts, setRecoveredReceipts] = useState<readonly Readonly<{
    scope: string;
    receipt: MobileSyncRecoveryCommandResponse;
  }>[]>([]);
  const facilities = runtime.availableFacilities();
  const facilityBusy = snapshot.facilitySelection.status === 'SWITCHING'
    || snapshot.facilitySelection.status === 'VERIFYING';
  const privacyUrl = safeExternalUrl(process.env.EXPO_PUBLIC_NERYTH_PRIVACY_URL);
  const inbox = useInbox();
  const attentions = inbox.query.data?.items.filter((item) => item.kind === 'SYNC_ATTENTION') ?? [];
  const syncState = snapshot.draft?.status;
  const recoveryScope = JSON.stringify([
    snapshot.principal?.companyId,
    snapshot.principal?.principalId,
    snapshot.principal?.authzVersion,
    snapshot.activeFacility?.id,
    runtime.field.context().deviceId,
    snapshot.accountAccessRevision,
  ]);
  const scopedRecoveryReceipts = recoveredReceipts
    .filter((item) => item.scope === recoveryScope)
    .map((item) => item.receipt);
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
      <SyncCenter
        attentions={attentions}
        recoveredReceipts={scopedRecoveryReceipts}
        {...(syncState ? { state: syncState } : {})}
        onRecovered={(receipt) => {
          setRecoveredReceipts((current) => (
            current.some((item) => item.scope === recoveryScope
              && item.receipt.operationId === receipt.operationId
              && item.receipt.action === receipt.action)
              ? current
              : Object.freeze([...current, Object.freeze({
                scope: recoveryScope,
                receipt: Object.freeze({ ...receipt }),
              })].slice(-100))
          ));
          if (receipt.outcome === 'CORRECTION_REQUIRED') router.push('/(tabs)/work');
        }}
      />
      <Action label={t('field.more.syncNow')} disabled={!snapshot.online || !canWrite} onError={() => setActionError(true)} onPress={() => runtime.resumeOnline()} testID="sync-now" />
      <FieldRecordCard detail={t('field.more.facilityDescription')} testID="facility-switcher" title={t('field.more.facilityTitle')}>
        <View accessibilityRole="radiogroup" style={styles.wrap}>
          {facilities.map((facility) => (
            <Choice
              key={facility.id}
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
      <FieldRecordCard detail={t('field.more.languageDescription')} testID="language-settings" title={t('field.more.languageTitle')}>
        <View accessibilityRole="radiogroup" style={styles.wrap}>
          {SUPPORTED_LOCALES.map((locale) => (
            <Choice key={locale} label={t(`field.locales.${locale}`)} selected={i18n.language.startsWith(locale)} onError={() => setActionError(true)} onPress={() => changeAppLocale(locale as SupportedLocale)} />
          ))}
        </View>
      </FieldRecordCard>
      <FieldRecordCard detail={t('field.more.accessibilityDescription')} testID="accessibility-settings" title={t('field.more.accessibilityTitle')} />
      <FieldRecordCard detail={t('field.more.deviceRecoveryDescription')} testID="device-recovery-guidance" title={t('field.more.deviceRecoveryTitle')} />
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
      <FieldRecordCard detail={t('field.more.deliveryDescription', { push: t(`field.delivery.${push}`), realtime: t(`field.delivery.${realtime}`) })} status={deliveryError ? t('states.needsAction.label') : undefined} testID="delivery-settings" title={t('field.more.deliveryTitle')}>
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
        {!deletionArmed ? (
          <Action label={t('field.more.requestDeletion')} disabled={!snapshot.online} onError={() => setActionError(true)} tone="critical" onPress={() => setDeletionArmed(true)} testID="arm-deletion" />
        ) : (
          <View style={[styles.warning, { borderColor: palette.critical }]}>
            <Text accessibilityRole="alert" style={[styles.body, { color: palette.critical }]}>{t('field.more.deletionWarning')}</Text>
            <Action label={t('field.more.confirmDeletion')} disabled={deletionBusy} onError={() => setActionError(true)} tone="critical" onPress={async () => {
              setDeletionBusy(true);
              setDeletionError(false);
              try { await runtime.requestAccountDeletion(); } catch { setDeletionError(true); } finally { setDeletionBusy(false); }
            }} testID="confirm-deletion" />
            <Action label={t('actions.cancel')} onError={() => setActionError(true)} onPress={() => setDeletionArmed(false)} testID="cancel-deletion" />
          </View>
        )}
        {deletionError ? <Text accessibilityRole="alert" style={[styles.body, { color: palette.critical }]}>{t('field.more.deletionFailed')}</Text> : null}
      </FieldRecordCard>
      {actionError ? <Text accessibilityRole="alert" style={[styles.body, { color: palette.critical }]} testID="more-action-error">{t('field.more.actionFailed')}</Text> : null}
      <Action label={t('field.more.signOut')} onError={() => setActionError(true)} onPress={() => runtime.logout()} testID="sign-out" />
    </View>
  );
}

function Choice({ label, selected, onPress, onError, disabled = false }: {
  label: string; selected: boolean; onPress(): void | Promise<unknown>; onError?(): void; disabled?: boolean;
}) {
  const { palette, tokens } = useAppTheme();
  return <Pressable accessibilityRole="radio" accessibilityState={{ checked: selected, disabled }} disabled={disabled} onPress={() => {
    void Promise.resolve().then(onPress).catch(() => onError?.());
  }} style={[styles.choice, { backgroundColor: selected ? palette.action : palette.surface, borderColor: selected ? palette.action : palette.border, minHeight: tokens.size.minimumTouchTarget, opacity: disabled ? 0.55 : 1 }]}><Text style={{ color: selected ? palette.onAction : palette.text, fontWeight: '800' }}>{label}</Text></Pressable>;
}

function Action({ label, onPress, onError, testID, disabled = false, tone = 'action' }: {
  label: string; onPress(): void | Promise<unknown>; onError?(): void; testID: string; disabled?: boolean; tone?: 'action' | 'critical';
}) {
  const { palette, tokens } = useAppTheme();
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={() => {
    void Promise.resolve().then(onPress).catch(() => onError?.());
  }} style={[styles.button, { backgroundColor: tone === 'critical' ? palette.critical : palette.action, minHeight: tokens.size.minimumTouchTarget, opacity: disabled ? 0.55 : 1 }]} testID={testID}><Text style={{ color: tone === 'critical' ? palette.surface : palette.onAction, fontWeight: '800' }}>{label}</Text></Pressable>;
}

const styles = StyleSheet.create({
  body: { fontSize: 15, lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  button: { alignItems: 'center', borderRadius: 10, justifyContent: 'center', paddingHorizontal: 16 },
  choice: { alignItems: 'center', borderRadius: 10, borderWidth: 1, justifyContent: 'center', paddingHorizontal: 12 },
  stack: { gap: 12 },
  warning: { borderRadius: 10, borderWidth: 1, gap: 10, padding: 12 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
