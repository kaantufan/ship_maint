import { CameraView, useCameraPermissions, type CameraCapturedPicture } from 'expo-camera';
import { useRef, useState } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useAppTheme } from '@/design/theme';

export function EvidenceCamera({
  onCancel,
  onUsePhoto,
}: {
  onCancel(): void;
  onUsePhoto(picture: CameraCapturedPicture): Promise<void> | void;
}) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const [permission, requestPermission] = useCameraPermissions();
  const camera = useRef<CameraView>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [picture, setPicture] = useState<CameraCapturedPicture | null>(null);

  const capture = async () => {
    if (!ready || busy || !camera.current) return;
    setBusy(true);
    try {
      const result = await camera.current.takePictureAsync({
        quality: 0.9,
        base64: false,
        exif: false,
        skipProcessing: false,
      });
      setPicture(result);
    } finally {
      setBusy(false);
    }
  };

  if (!permission) {
    return <Text accessibilityLiveRegion="polite" style={{ color: palette.text }}>{t('workExecution.camera.checkingPermission')}</Text>;
  }
  if (!permission.granted) {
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
        <Image accessible accessibilityLabel={t('workExecution.camera.previewLabel')} source={{ uri: picture.uri }} style={styles.preview} />
        <Action label={t('workExecution.camera.usePhoto')} onPress={() => onUsePhoto(picture)} testID="camera-use-photo" />
        <Action label={t('workExecution.camera.retake')} onPress={() => setPicture(null)} secondary testID="camera-retake" />
      </View>
    );
  }
  return (
    <View style={styles.stack} testID="camera-capture">
      <CameraView facing="back" mode="picture" onCameraReady={() => setReady(true)} ref={camera} style={styles.camera} />
      <Action
        disabled={!ready || busy}
        label={t(busy ? 'workExecution.camera.saving' : 'workExecution.camera.capture')}
        onPress={capture}
        testID="camera-capture-action"
      />
      <Action label={t('actions.cancel')} onPress={onCancel} secondary testID="camera-cancel" />
    </View>
  );
}

function Action({ label, onPress, secondary = false, disabled = false, testID }: {
  label: string; onPress(): void; secondary?: boolean; disabled?: boolean; testID: string;
}) {
  const { palette, tokens } = useAppTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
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
  camera: { aspectRatio: 3 / 4, borderRadius: 16, overflow: 'hidden', width: '100%' },
  preview: { aspectRatio: 3 / 4, borderRadius: 16, width: '100%' },
  stack: { gap: 12, width: '100%' },
});
