import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, findNodeHandle, StyleSheet, type Text as RNText, View } from 'react-native';
import { AppText as Text } from './AppText';
import Svg, { Path } from 'react-native-svg';
import { useTranslation } from 'react-i18next';
import { useAppTheme } from '@/design/theme';
import { Button } from './Button';

export function EvidenceSignature({
  focusHeading = focusSignatureHeading,
  onCancel,
  onDrawingChange,
  onUseSignature,
}: {
  focusHeading?(target: RNText | null): void;
  onCancel(): void;
  // True while a finger is down on the pad, so the enclosing scroll view can stand still.
  onDrawingChange?(drawing: boolean): void;
  onUseSignature(target: View): Promise<void> | void;
}) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const captureTarget = useRef<View>(null);
  const titleTarget = useRef<RNText>(null);
  const currentPath = useRef('');
  const [paths, setPaths] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const hasSignature = paths.some((path) => path.includes(' L '));

  useEffect(() => {
    focusHeading(titleTarget.current);
  }, [focusHeading]);
  useEffect(() => () => onDrawingChange?.(false), [onDrawingChange]);
  const endStroke = () => { currentPath.current = ''; onDrawingChange?.(false); };

  return (
    <View accessibilityViewIsModal importantForAccessibility="yes" style={styles.stack} testID="signature-capture">
      <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} ref={titleTarget} style={[styles.title, tokens.typography.title2, { color: palette.text }]} testID="signature-heading">
        {t('workExecution.evidence.signatureTitle')}
      </Text>
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>
        {t('workExecution.evidence.signatureDescription')}
      </Text>
      <Text
        accessibilityRole="summary"
        maxFontSizeMultiplier={tokens.type.maximumScale}
        style={[styles.body, { color: palette.mutedText }]}
        testID="signature-accessibility-guidance"
      >
        {t('workExecution.evidence.signatureAccessibilityGuidance')}
      </Text>
      <View
        accessible
        accessibilityHint={t('workExecution.evidence.signaturePadHint')}
        accessibilityLabel={t('workExecution.evidence.signaturePadLabel')}
        collapsable={false}
        // The pad claims the JS responder and refuses to give it up, so no ancestor takes the drag over.
        onResponderTerminationRequest={() => false}
        onStartShouldSetResponder={() => true}
        onTouchCancel={endStroke}
        onTouchEnd={endStroke}
        onTouchMove={(event) => {
          if (busy || !currentPath.current) return;
          const { locationX, locationY } = event.nativeEvent;
          // The updater runs at render time, which can be after touch end has cleared the ref: pass the value, not the ref.
          const stroke = `${currentPath.current} L ${locationX} ${locationY}`;
          currentPath.current = stroke;
          setPaths((existing) => [...existing.slice(0, -1), stroke]);
        }}
        onTouchStart={(event) => {
          if (busy) return;
          onDrawingChange?.(true);
          const { locationX, locationY } = event.nativeEvent;
          const stroke = `M ${locationX} ${locationY}`;
          currentPath.current = stroke;
          setPaths((existing) => [...existing, stroke]);
        }}
        ref={captureTarget}
        style={[styles.pad, { backgroundColor: palette.surface, borderRadius: tokens.radius.card }]}
        testID="signature-pad"
      >
        <Svg height="100%" pointerEvents="none" width="100%">
          {paths.map((path, index) => <Path d={path} fill="none" key={`${index}-${path.length}`} stroke={palette.text} strokeLinecap="round" strokeWidth={3} />)}
        </Svg>
      </View>
      {error ? <Text accessibilityRole="alert" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.critical }]}>{t('workExecution.evidence.signatureFailed')}</Text> : null}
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

function focusSignatureHeading(target: RNText | null): void {
  const node = findNodeHandle(target);
  if (node !== null) AccessibilityInfo.setAccessibilityFocus(node);
}

// Thin adapter over the shared Button; a rejected action stays silent exactly as before.
function Action({ label, onPress, testID, secondary = false, disabled = false }: {
  label: string;
  onPress(): unknown | Promise<unknown>;
  testID: string;
  secondary?: boolean;
  disabled?: boolean;
}) {
  return (
    <Button
      disabled={disabled}
      label={label}
      onPress={() => { void Promise.resolve(onPress()).catch(() => undefined); }}
      testID={testID}
      variant={secondary ? 'secondary' : 'primary'}
    />
  );
}

const styles = StyleSheet.create({
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  pad: { height: 240, overflow: 'hidden', width: '100%' },
  stack: { gap: 12, width: '100%' },
  title: { fontWeight: '700', textAlign: 'auto', writingDirection: 'auto' },
});
