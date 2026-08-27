import { useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { useTranslation } from 'react-i18next';
import { useAppTheme } from '@/design/theme';

export function EvidenceSignature({
  onCancel,
  onUseSignature,
}: {
  onCancel(): void;
  onUseSignature(target: View): Promise<void> | void;
}) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const captureTarget = useRef<View>(null);
  const currentPath = useRef('');
  const [paths, setPaths] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const hasSignature = paths.some((path) => path.includes(' L '));
  return (
    <View style={styles.stack} testID="signature-capture">
      <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, { color: palette.text }]}>
        {t('workExecution.evidence.signatureTitle')}
      </Text>
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>
        {t('workExecution.evidence.signatureDescription')}
      </Text>
      <View
        accessible
        accessibilityLabel={t('workExecution.evidence.signaturePadLabel')}
        collapsable={false}
        onTouchEnd={() => { currentPath.current = ''; }}
        onTouchMove={(event) => {
          if (busy || !currentPath.current) return;
          const { locationX, locationY } = event.nativeEvent;
          currentPath.current += ` L ${locationX} ${locationY}`;
          setPaths((existing) => [...existing.slice(0, -1), currentPath.current]);
        }}
        onTouchStart={(event) => {
          if (busy) return;
          const { locationX, locationY } = event.nativeEvent;
          currentPath.current = `M ${locationX} ${locationY}`;
          setPaths((existing) => [...existing, currentPath.current]);
        }}
        ref={captureTarget}
        style={[styles.pad, { backgroundColor: palette.surface, borderColor: palette.border }]}
        testID="signature-pad"
      >
        <Svg height="100%" width="100%">
          {paths.map((path, index) => <Path d={path} fill="none" key={`${index}-${path.length}`} stroke={palette.text} strokeLinecap="round" strokeWidth={3} />)}
        </Svg>
      </View>
      {error ? <Text accessibilityRole="alert" style={[styles.body, { color: palette.critical }]}>{t('workExecution.evidence.signatureFailed')}</Text> : null}
      <Action
        disabled={busy || !hasSignature}
        label={t('workExecution.evidence.useSignature')}
        onPress={async () => {
          if (!captureTarget.current) return;
          setBusy(true);
          setError(false);
          try { await onUseSignature(captureTarget.current); } catch { setError(true); } finally { setBusy(false); }
        }}
        testID="signature-use"
      />
      <Action disabled={busy || paths.length < 1} label={t('workExecution.evidence.clearSignature')} onPress={() => setPaths([])} secondary testID="signature-clear" />
      <Action disabled={busy} label={t('actions.cancel')} onPress={onCancel} secondary testID="signature-cancel" />
    </View>
  );
}

function Action({ label, onPress, testID, secondary = false, disabled = false }: {
  label: string;
  onPress(): unknown | Promise<unknown>;
  testID: string;
  secondary?: boolean;
  disabled?: boolean;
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
  pad: { borderRadius: 12, borderWidth: 1, height: 240, overflow: 'hidden', width: '100%' },
  stack: { gap: 12, width: '100%' },
  title: { fontSize: 20, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
});
