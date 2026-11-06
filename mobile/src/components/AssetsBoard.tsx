import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { useMutation } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import { resolveCaptureFrame } from '@/design/responsive';
import { useAssets, useAssetDetail } from '@/field/queries';
import { criticalityTranslationKey } from '@/i18n/fieldLabels';
import { useMobileRuntime } from '@/runtime/context';
import { canReadAssets } from '@/runtime/fieldOperations';
import { FieldRecordCard } from './FieldRecordCard';
import { FieldProjectionState } from './FieldProjectionState';
import { FieldStatePanel } from './FieldStatePanel';
import { MotionPressable } from './motion';

export function AssetsBoard() {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const { width, height, fontScale } = useWindowDimensions();
  const qrFrame = resolveCaptureFrame({ width, height, fontScale }, 'qr');
  const { runtime, snapshot } = useMobileRuntime();
  const params = useLocalSearchParams<{ recordId?: string }>();
  const router = useRouter();
  const [input, setInput] = useState('');
  const [search, setSearch] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanLocked, setScanLocked] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const assets = useAssets(search);
  const detail = useAssetDetail(params.recordId ?? null);
  const qr = useMutation({
    mutationFn: (value: string) => runtime.field.authorizeQr(value),
    onSuccess: (result) => {
      setScannerOpen(false);
      setScanLocked(false);
      if (result.target === 'ASSET') router.push({ pathname: '/(tabs)/assets', params: { recordId: result.recordId } });
    },
    onError: () => setScanLocked(false),
  });
  const authorized = canReadAssets(runtime.field.context());
  if (!authorized) return <FieldStatePanel state="permissionDenied" testID="assets-denied" />;
  if (params.recordId) {
    const asset = detail.query.data?.data;
    return (
      <View style={styles.stack}>
        <Action label={t('actions.back')} onPress={() => router.replace('/(tabs)/assets')} testID="asset-back" />
        <FieldProjectionState
          empty={false}
          error={detail.query.error}
          onRetry={() => void detail.query.refetch()}
          pending={detail.query.isPending}
          online={snapshot.online}
          state={detail.query.data?.state}
          testID="asset"
        >
          {asset ? <FieldRecordCard detail={asset.description} status={t(criticalityTranslationKey(asset.criticality))} testID="asset-detail" title={asset.name}>
            <Text style={[styles.body, { color: palette.mutedText }]}>{t('field.assets.systemValue', { system: asset.system.name })}</Text>
            <Text style={[styles.body, { color: palette.mutedText }]}>{t('field.assets.partNumberValue', { number: asset.partNumber ?? t('field.assets.notAvailable') })}</Text>
            {asset.runningHoursEnabled ? <Text style={[styles.body, { color: palette.mutedText }]}>{t('field.assets.meterValue', { value: asset.currentRunningHours })}</Text> : null}
          </FieldRecordCard> : null}
        </FieldProjectionState>
      </View>
    );
  }
  if (scannerOpen && snapshot.online) {
    if (!permission?.granted) {
      return (
        <View style={styles.stack}>
          <FieldStatePanel state="permissionDenied" testID="qr-permission-denied" />
          <Action label={t('field.assets.allowCamera')} onPress={() => void requestPermission()} testID="qr-request-permission" />
          <Action label={t('actions.cancel')} onPress={() => setScannerOpen(false)} testID="qr-cancel" />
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
        <Text accessibilityLiveRegion="polite" style={[styles.body, { color: qr.isError ? palette.critical : palette.mutedText }]}>
          {qr.isPending ? t('field.assets.authorizingQr') : qr.isError ? t('field.assets.qrRejected') : t('field.assets.qrInstructions')}
        </Text>
        <Action label={t('actions.cancel')} onPress={() => { setScannerOpen(false); setScanLocked(false); }} testID="qr-cancel" />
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
          placeholder={t('field.assets.searchPlaceholder')}
          placeholderTextColor={palette.mutedText}
          returnKeyType="search"
          style={[styles.input, { borderColor: palette.border, color: palette.text, minHeight: tokens.size.minimumTouchTarget }]}
          value={input}
        />
        <Action label={t('field.assets.search')} onPress={() => setSearch(input.trim())} testID="asset-search" />
      </View>
      {snapshot.online ? <Action label={t('actions.openQr')} onPress={async () => {
        if (!permission?.granted) await requestPermission();
        setScannerOpen(true);
      }} testID="contextual-qr-action" /> : null}
      <FieldProjectionState
        empty={records.length === 0}
        error={assets.query.error}
        onRetry={() => void assets.query.refetch()}
        pending={assets.query.isPending}
        online={snapshot.online}
        state={assets.query.data?.state}
        testID="assets"
      >
        {records.map((asset) => <FieldRecordCard actionLabel={t('actions.open')} detail={asset.system.name} key={asset.id} onPress={() => router.push({ pathname: '/(tabs)/assets', params: { recordId: asset.id } })} status={t(criticalityTranslationKey(asset.criticality))} testID={`asset-${asset.id}`} title={asset.name} />)}
      </FieldProjectionState>
    </View>
  );
}

function Action({ label, onPress, testID }: { label: string; onPress(): void | Promise<void>; testID: string }) {
  const { palette, tokens } = useAppTheme();
  return <MotionPressable accessibilityRole="button" onPress={() => void onPress()} style={[styles.button, { backgroundColor: palette.action, minHeight: Math.max(56, tokens.size.minimumOperationalRow) }]} testID={testID}><Text maxFontSizeMultiplier={tokens.type.maximumScale} style={{ color: palette.onAction, fontWeight: '800' }}>{label}</Text></MotionPressable>;
}

const styles = StyleSheet.create({
  body: { fontSize: 15, lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  button: { alignItems: 'center', borderRadius: 24, justifyContent: 'center', paddingHorizontal: 16 },
  camera: { alignSelf: 'center', borderRadius: 16, overflow: 'hidden' },
  input: { borderRadius: 10, borderWidth: 1, flex: 1, fontSize: 16, minWidth: 180, paddingHorizontal: 12, textAlign: 'auto', writingDirection: 'auto' },
  searchRow: { alignItems: 'stretch', flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  stack: { gap: 12 },
});
