import { useEffect, useMemo, useRef, useState, type PropsWithChildren } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { AppText as Text } from './AppText';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import { sectorTranslationKey } from '@/i18n/fieldLabels';
import { useMobileRuntime } from '@/runtime/context';
import { AccountStateFocusHeading } from './AccountStateFocusHeading';

export function FacilitySelectionGate({ children }: PropsWithChildren) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const { runtime, snapshot } = useMobileRuntime();
  const facilities = runtime.availableFacilities();
  const [candidateId, setCandidateId] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true);
  const busy = snapshot.facilitySelection.status === 'SWITCHING'
    || snapshot.facilitySelection.status === 'VERIFYING';
  const candidate = useMemo(
    () => facilities.find(({ id }) => id === candidateId) ?? null,
    [candidateId, facilities],
  );

  useEffect(() => () => { mounted.current = false; }, []);

  if (snapshot.phase !== 'FACILITY_SELECTION_REQUIRED') return <>{children}</>;

  const confirm = async () => {
    if (!candidate || busy) return;
    setFailed(false);
    try {
      await runtime.switchFacility(candidate.id);
    } catch {
      if (mounted.current) setFailed(true);
    }
  };

  return (
    <SafeAreaView
      edges={['top', 'bottom']}
      style={[styles.safeArea, { backgroundColor: palette.background }]}
      testID="facility-selection-safe-area"
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.keyboardBoundary}
        testID="facility-selection-keyboard-boundary"
      >
        <View
          style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}
          testID="facility-selection-gate"
        >
          <ScrollView
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
            testID="facility-selection-scroll"
          >
            <AccountStateFocusHeading
              focusKey="facility-selection-required"
              maxFontSizeMultiplier={tokens.type.maximumScale}
              style={[styles.title, { color: palette.text }]}
            >
              {t('facilitySelection.title')}
            </AccountStateFocusHeading>
            <Text
              maxFontSizeMultiplier={tokens.type.maximumScale}
              style={[styles.body, { color: palette.mutedText }]}
            >
              {t('facilitySelection.description')}
            </Text>
            <View accessibilityRole="radiogroup" style={styles.options}>
              {facilities.map((facility) => {
                const selected = facility.id === candidateId;
                return (
                  <Pressable
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected, disabled: busy }}
                    disabled={busy}
                    key={facility.id}
                    onPress={() => { setCandidateId(facility.id); setFailed(false); }}
                    style={[styles.option, {
                      backgroundColor: selected ? palette.action : palette.surface,
                      borderColor: selected ? palette.action : palette.border,
                      minHeight: tokens.size.minimumTouchTarget,
                      opacity: busy ? 0.55 : 1,
                    }]}
                    testID={`facility-selection-option-${facility.id}`}
                  >
                    <Text
                      maxFontSizeMultiplier={tokens.type.maximumScale}
                      style={{ color: selected ? palette.onAction : palette.text, fontWeight: '800' }}
                    >
                      {facility.name} · {t(sectorTranslationKey(facility.manifest.sector))}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </ScrollView>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ busy, disabled: busy || !candidate }}
            disabled={busy || !candidate}
            onPress={() => { void confirm(); }}
            style={[styles.action, {
              backgroundColor: palette.action,
              minHeight: Math.max(56, tokens.size.minimumTouchTarget),
              opacity: busy || !candidate ? 0.55 : 1,
            }]}
            testID="facility-selection-confirm"
          >
            <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={{ color: palette.onAction, fontWeight: '800' }}>
              {t(busy ? 'facilitySelection.confirming' : 'facilitySelection.confirm')}
            </Text>
          </Pressable>
          {failed ? (
            <Text
              accessibilityLiveRegion="polite"
              accessibilityRole="alert"
              maxFontSizeMultiplier={tokens.type.maximumScale}
              style={[styles.body, { color: palette.critical }]}
            >
              {t('facilitySelection.failed')}
            </Text>
          ) : null}
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  action: { alignItems: 'center', borderRadius: 10, justifyContent: 'center', paddingHorizontal: 16 },
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  card: { borderRadius: 16, borderWidth: 1, flex: 1, gap: 14, padding: 16 },
  keyboardBoundary: { flex: 1 },
  option: { borderRadius: 10, borderWidth: 1, justifyContent: 'center', paddingHorizontal: 14 },
  options: { gap: 10 },
  safeArea: { flex: 1 },
  scrollContent: { gap: 14, paddingBottom: 4 },
  title: { fontSize: 20, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
});
