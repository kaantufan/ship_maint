import { CameraView, useCameraPermissions, type CameraCapturedPicture } from 'expo-camera';
import { useEffect, useRef, useState } from 'react';
import { Image, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { AppText as Text } from './AppText';
import { useTranslation } from 'react-i18next';
import { useAppTheme } from '@/design/theme';
import { resolveCaptureFrame } from '@/design/responsive';
import { deleteCapturedPlaintext } from '@/evidence/native';

export function EvidenceCamera({
  onCancel,
  onUsePhoto,
  onPlaintextCleanupFailure,
  deleteCapturedFile = deleteCapturedPlaintext,
  captureOverride,
}: {
  onCancel(): void;
  onUsePhoto(picture: CameraCapturedPicture): Promise<void> | void;
  onPlaintextCleanupFailure(uri: string): Promise<void> | void;
  deleteCapturedFile?(uri: string): Promise<void> | void;
  captureOverride?(): CameraCapturedPicture | null;
}) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const { width, height, fontScale } = useWindowDimensions();
  const captureFrame = resolveCaptureFrame({ width, height, fontScale }, 'photo');
  const [permission, requestPermission] = useCameraPermissions();
  const camera = useRef<CameraView>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [picture, setPicture] = useState<CameraCapturedPicture | null>(null);
  const [captureError, setCaptureError] = useState<'LOW_STORAGE' | 'FAILED' | null>(null);
  const ownedPictureUri = useRef<string | null>(null);
  const mounted = useRef(true);

  const deleteOwnedPicture = async () => {
    const uri = ownedPictureUri.current;
    if (!uri) return;
    try {
      await deleteCapturedFile(uri);
      if (ownedPictureUri.current === uri) ownedPictureUri.current = null;
      if (mounted.current) setPicture(null);
    } catch (error) {
      await onPlaintextCleanupFailure(uri);
      throw error;
    }
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const uri = ownedPictureUri.current;
      if (uri) {
        void Promise.resolve(deleteCapturedFile(uri)).then(
          () => { if (ownedPictureUri.current === uri) ownedPictureUri.current = null; },
          () => onPlaintextCleanupFailure(uri),
        );
      }
    };
  }, [deleteCapturedFile, onPlaintextCleanupFailure]);

  const capture = async () => {
    const developmentFixture = captureOverride?.() ?? null;
    if (!developmentFixture) {
      if (!ready || busy || !camera.current) return;
    } else if (busy) return;
    setBusy(true);
    setCaptureError(null);
    try {
      const result = developmentFixture ?? await camera.current!.takePictureAsync({
        quality: 0.9,
        base64: false,
        exif: false,
        skipProcessing: false,
      });
      if (!mounted.current) {
        try { await deleteCapturedFile(result.uri); } catch (error) {
          await onPlaintextCleanupFailure(result.uri);
          throw error;
        }
        return;
      }
      if (ownedPictureUri.current && ownedPictureUri.current !== result.uri) await deleteOwnedPicture();
      ownedPictureUri.current = result.uri;
      setPicture(result);
    } catch {
      if (mounted.current) setCaptureError('FAILED');
    } finally {
      setBusy(false);
    }
  };

  const developmentFixtureEnabled = Boolean(captureOverride);
  if (!developmentFixtureEnabled && !permission) {
    return <Text accessibilityLiveRegion="polite" style={{ color: palette.text }}>{t('workExecution.camera.checkingPermission')}</Text>;
  }
  if (!developmentFixtureEnabled && permission && !permission.granted) {
    return (
      <View style={styles.stack} testID="camera-permission-state">
        <Text accessibilityRole="alert" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.text }]}>
          {t(permission.canAskAgain ? 'workExecution.camera.permissionBody' : 'workExecution.camera.permissionRevoked')}
        </Text>
        {permission.canAskAgain ? <Action label={t('workExecution.camera.allow')} onPress={requestPermission} testID="camera-permission-action" /> : null}
        <Action label={t('actions.cancel')} onPress={onCancel} secondary testID="camera-cancel" />
      </View>
    );
  }
  if (picture) {
    return (
      <View style={styles.stack} testID="camera-review">
        <Image accessible accessibilityLabel={t('workExecution.camera.previewLabel')} source={{ uri: picture.uri }} style={[styles.preview, captureFrame]} />
        <Action
          disabled={busy}
          label={t('workExecution.camera.usePhoto')}
          onPress={async () => {
            setBusy(true);
            try {
              await onUsePhoto(picture);
              if (mounted.current) setCaptureError(null);
            } catch (error) {
              if (mounted.current) {
                setCaptureError((error as { code?: unknown })?.code === 'EVIDENCE_LOW_STORAGE' ? 'LOW_STORAGE' : 'FAILED');
              }
            } finally {
              try { await deleteOwnedPicture(); } finally { if (mounted.current) setBusy(false); }
            }
          }}
          testID="camera-use-photo"
        />
        <Action disabled={busy} label={t('workExecution.camera.retake')} onPress={deleteOwnedPicture} secondary testID="camera-retake" />
        <Action disabled={busy} label={t('actions.cancel')} onPress={async () => { await deleteOwnedPicture(); onCancel(); }} secondary testID="camera-cancel" />
      </View>
    );
  }
  return (
    <View style={styles.stack} testID="camera-capture">
      {captureError ? (
        <View accessibilityRole="alert" style={[styles.warning, { borderColor: palette.warning }]} testID={`camera-error-${captureError}`}>
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.warningTitle, { color: palette.text }]}>
            {t(captureError === 'LOW_STORAGE' ? 'field.more.lowStorageTitle' : 'workExecution.camera.failedTitle')}
          </Text>
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>
            {t(captureError === 'LOW_STORAGE' ? 'field.more.lowStorageDescription' : 'workExecution.camera.failedBody')}
          </Text>
        </View>
      ) : null}
      {developmentFixtureEnabled ? (
        <View accessibilityLabel={t('workExecution.camera.previewLabel')} style={[styles.camera, captureFrame]} testID="e2e-camera-fixture" />
      ) : (
        <CameraView facing="back" mode="picture" onCameraReady={() => setReady(true)} ref={camera} style={[styles.camera, captureFrame]} />
      )}
      <Action
        disabled={(!developmentFixtureEnabled && !ready) || busy}
        label={t(busy ? 'workExecution.camera.saving' : 'workExecution.camera.capture')}
        onPress={capture}
        testID="camera-capture-action"
      />
      <Action label={t('actions.cancel')} onPress={onCancel} secondary testID="camera-cancel" />
    </View>
  );
}

function Action({ label, onPress, secondary = false, disabled = false, testID }: {
  label: string; onPress(): unknown | Promise<unknown>; secondary?: boolean; disabled?: boolean; testID: string;
}) {
  const { palette, tokens } = useAppTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => { void Promise.resolve(onPress()).catch(() => undefined); }}
      style={({ pressed }) => [styles.action, {
        backgroundColor: secondary ? palette.surface : pressed ? palette.focus : palette.action,
        borderColor: secondary ? palette.border : palette.action,
        minHeight: tokens.size.minimumTouchTarget,
        opacity: disabled ? 0.55 : 1,
      }]}
      testID={testID}
    >
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.actionText, { color: secondary ? palette.text : palette.onAction }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  action: { alignItems: 'center', borderRadius: 10, borderWidth: 1, justifyContent: 'center', paddingHorizontal: 16 },
  actionText: { fontSize: 16, fontWeight: '800' },
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  camera: { alignSelf: 'center', borderRadius: 16, overflow: 'hidden' },
  preview: { alignSelf: 'center', borderRadius: 16 },
  stack: { gap: 12, width: '100%' },
  warning: { borderRadius: 10, borderWidth: 1, gap: 6, padding: 12 },
  warningTitle: { fontSize: 16, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
});
