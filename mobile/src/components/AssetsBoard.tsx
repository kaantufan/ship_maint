import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { useMutation } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Linking, Platform, StyleSheet, TextInput, View, useWindowDimensions } from 'react-native';
import { AppText as Text } from './AppText';
import { useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import { formatMeterHours } from '@/presentation/localizedFormatters';
import { resolveCaptureFrame } from '@/design/responsive';
import { useAssets, useAssetDetail } from '@/field/queries';
import { criticalityTranslationKey } from '@/i18n/fieldLabels';
import { useMobileRuntime } from '@/runtime/context';
import { canCreateRequest, canReadAssets } from '@/runtime/fieldOperations';
import { Button } from './Button';
import { FieldRecordCard } from './FieldRecordCard';
import { FieldProjectionState } from './FieldProjectionState';
import { ListRow, ListSection } from './ListSection';
import { FieldStatePanel } from './FieldStatePanel';
import { refetchIfEnabled, useScaffoldRefresh } from './ScaffoldRefresh';

const CRITICALITY_TONES = { LOW: 'neutral', MEDIUM: 'active', HIGH: 'warning', CRITICAL: 'critical' } as const;

function criticalityTone(value: unknown): 'neutral' | 'active' | 'warning' | 'critical' {
  return typeof value === 'string' && value in CRITICALITY_TONES ? CRITICALITY_TONES[value as keyof typeof CRITICALITY_TONES] : 'neutral';
}

// "Criticality: Medium" so the chip says what the level measures.
function criticalityLabel(t: TFunction, value: unknown): string {
  return t('field.assets.criticalityValue', { value: t(criticalityTranslationKey(value)) });
}

export function AssetDetail({ assetId }: { assetId: string }) {
  const { t, i18n } = useTranslation();
  const { runtime, snapshot } = useMobileRuntime();
  const router = useRouter();
  const detail = useAssetDetail(assetId);
  useScaffoldRefresh(() => refetchIfEnabled(detail.query));
  const authorized = canReadAssets(runtime.field.context());
  if (!authorized) return <FieldStatePanel state="permissionDenied" testID="assets-denied" />;
  const asset = detail.query.data?.data;
  return (
    <FieldProjectionState
      empty={false}
      error={detail.query.error}
      onRetry={() => void detail.query.refetch()}
      pending={detail.query.isPending}
      online={snapshot.online}
      state={detail.query.data?.state}
      testID="asset"
    >
      {asset ? (
        <View style={styles.stack}>
          <FieldRecordCard detail={asset.description} status={criticalityLabel(t, asset.criticality)} statusTone={criticalityTone(asset.criticality)} testID="asset-detail" title={asset.name} />
          <ListSection>
            <ListRow icon="layers-outline" testID="asset-system" title={t('field.assets.systemValue', { system: asset.system.name })} />
            <ListRow icon="pricetag-outline" testID="asset-part-number" title={t('field.assets.partNumberValue', { number: asset.partNumber ?? t('field.assets.notAvailable') })} />
            {asset.runningHoursEnabled ? <ListRow icon="speedometer-outline" testID="asset-meter" title={t('field.assets.meterValue', { value: formatMeterHours(t, asset.currentRunningHours, i18n.resolvedLanguage ?? i18n.language) })} /> : null}
          </ListSection>
          {canCreateRequest(runtime.field.context()) ? (
            <Button
              label={t('field.assets.createRequest')}
              onPress={() => router.push({ pathname: '/(tabs)/(home)/request/new', params: { assetId: asset.id, assetName: asset.name } })}
              operational
              testID="asset-create-request"
              variant="primary"
            />
          ) : null}
        </View>
      ) : null}
    </FieldProjectionState>
  );
}

// onOpen replaces the push to the asset route (tablet list-detail keeps the detail beside the list).
export function AssetsBoard({ onOpen, selectedId = null }: { onOpen?: (assetId: string) => void; selectedId?: string | null }) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const { width, height, fontScale } = useWindowDimensions();
  const qrFrame = resolveCaptureFrame({ width, height, fontScale }, 'qr');
  const { runtime, snapshot } = useMobileRuntime();
  const router = useRouter();
  const [input, setInput] = useState('');
  const [search, setSearch] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanLocked, setScanLocked] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const assets = useAssets(search);
  useScaffoldRefresh(() => refetchIfEnabled(assets.query));
  const openAsset = (assetId: string) => {
    if (onOpen) onOpen(assetId);
    else router.push({ pathname: '/(tabs)/assets/[recordId]', params: { recordId: assetId } });
  };
  const qr = useMutation({
    mutationFn: (value: string) => runtime.field.authorizeQr(value),
    onSuccess: (result) => {
      setScanLocked(false);
      // A facility or system label is authorized but is not an asset: stay in the scanner and say so.
      if (result.target !== 'ASSET') return;
      setScannerOpen(false);
      openAsset(result.recordId);
    },
    onError: () => setScanLocked(false),
  });
  const authorized = canReadAssets(runtime.field.context());
  if (!authorized) return <FieldStatePanel state="permissionDenied" testID="assets-denied" />;
  if (scannerOpen && snapshot.online) {
    if (!permission?.granted) {
      return (
        <View style={styles.stack}>
          <FieldStatePanel state="permissionDenied" testID="qr-permission-denied" />
          {/* After a system denial iOS never prompts again, so a retry button would do nothing. */}
          {permission?.canAskAgain === false ? null : <Button operational variant="primary" label={t('field.assets.allowCamera')} onPress={() => void requestPermission()} testID="qr-request-permission" />}
          {permission?.canAskAgain === false && Platform.OS === 'ios' ? <Button operational variant="primary" label={t('actions.openSettings')} onPress={() => void Linking.openSettings().catch(() => undefined)} testID="qr-open-settings" /> : null}
          <Button operational variant="tertiary" label={t('actions.cancel')} onPress={() => setScannerOpen(false)} testID="qr-cancel" />
        </View>
      );
    }
    const onBarcodeScanned = ({ data }: BarcodeScanningResult) => {
      if (scanLocked) return;
      setScanLocked(true);
      qr.mutate(data);
    };
    return (
      <View style={styles.stack} testID="contextual-qr-scanner">
        <CameraView
          accessibilityLabel={t('field.assets.qrCameraLabel')}
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onBarcodeScanned={onBarcodeScanned}
          style={[styles.camera, qrFrame]}
        />
        <Text accessibilityLiveRegion="polite" style={[styles.body, { color: qr.isError || (qr.data && qr.data.target !== 'ASSET') ? palette.critical : palette.mutedText }]}>
          {qr.isPending ? t('field.assets.authorizingQr') : qr.isError ? t('field.assets.qrRejected') : qr.data && qr.data.target !== 'ASSET' ? t('field.assets.qrNotAsset') : t('field.assets.qrInstructions')}
        </Text>
        <Button operational variant="tertiary" label={t('actions.cancel')} onPress={() => { setScannerOpen(false); setScanLocked(false); }} testID="qr-cancel" />
      </View>
    );
  }
  const records = assets.query.data?.data?.assets ?? [];
  return (
    <View style={styles.stack}>
      <View style={styles.searchRow}>
        <TextInput
          accessibilityLabel={t('field.assets.searchLabel')}
          maxLength={100}
          onChangeText={setInput}
          onSubmitEditing={() => setSearch(input.trim())}
          placeholder={t('field.assets.searchPlaceholder')}
          placeholderTextColor={palette.mutedText}
          returnKeyType="search"
          style={[styles.input, { borderColor: palette.fieldBorder, borderRadius: tokens.radius.control, color: palette.text, minHeight: tokens.size.field }]}
          value={input}
        />
        <Button operational icon="search" iconOnly label={t('field.assets.search')} onPress={() => setSearch(input.trim())} testID="asset-search" />
        {snapshot.online ? <Button operational icon="qr-code-outline" iconOnly label={t('actions.openQr')} onPress={async () => {
          if (!permission?.granted) await requestPermission();
          // A reopened scanner starts clean instead of repeating the last scan's message.
          qr.reset();
          setScannerOpen(true);
        }} testID="contextual-qr-action" /> : null}
      </View>
      <FieldProjectionState
        empty={records.length === 0}
        error={assets.query.error}
        onRetry={() => void assets.query.refetch()}
        pending={assets.query.isPending}
        online={snapshot.online}
        state={assets.query.data?.state}
        testID="assets"
        emptyTitle={t('field.assets.emptyTitle')}
      >
        {records.map((asset) => <FieldRecordCard actionLabel={t('actions.open')} detail={asset.system.name} key={asset.id} onPress={() => openAsset(asset.id)} selected={asset.id === selectedId} status={criticalityLabel(t, asset.criticality)} statusTone={criticalityTone(asset.criticality)} testID={`asset-${asset.id}`} title={asset.name} />)}
      </FieldProjectionState>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { fontSize: 15, lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  camera: { alignSelf: 'center', borderRadius: 16, overflow: 'hidden' },
  input: { borderWidth: 1, flex: 1, fontSize: 16, minWidth: 180, paddingHorizontal: 12, textAlign: 'auto', writingDirection: 'auto' },
  searchRow: { alignItems: 'stretch', flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  stack: { gap: 12 },
});
