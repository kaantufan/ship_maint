import { useEffect, useMemo, useRef, useState, type PropsWithChildren } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { AppText as Text } from './AppText';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import { sectorTranslationKey } from '@/i18n/fieldLabels';
import { useMobileRuntime } from '@/runtime/context';
import { AccountStateFocusHeading } from './AccountStateFocusHeading';
import { Button } from './Button';
import { ListRow, ListSection } from './ListSection';

export function FacilitySelectionGate({ children }: PropsWithChildren) {
  const { t } = useTranslation();
  const { palette, tokens, elevation } = useAppTheme();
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
          style={[styles.card, elevation.card, { borderRadius: tokens.radius.card }]}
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
              style={[styles.title, tokens.typography.title2, { color: palette.text }]}
            >
              {t('facilitySelection.title')}
            </AccountStateFocusHeading>
            <Text
              maxFontSizeMultiplier={tokens.type.maximumScale}
              style={[styles.body, { color: palette.mutedText }]}
            >
              {t('facilitySelection.description')}
            </Text>
            <ListSection radioGroup>
              {facilities.map((facility) => (
                <ListRow
                  disabled={busy}
                  key={facility.id}
                  onPress={() => { setCandidateId(facility.id); setFailed(false); }}
                  role="radio"
                  selected={facility.id === candidateId}
                  testID={`facility-selection-option-${facility.id}`}
                  title={`${facility.name} · ${t(sectorTranslationKey(facility.manifest.sector))}`}
                />
              ))}
            </ListSection>
          </ScrollView>
          <Button
            busy={busy}
            disabled={!candidate}
            label={t(busy ? 'facilitySelection.confirming' : 'facilitySelection.confirm')}
            onPress={() => { void confirm(); }}
            testID="facility-selection-confirm"
            variant="primary"
          />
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
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  card: { flex: 1, gap: 14, padding: 16 },
  keyboardBoundary: { flex: 1 },
  safeArea: { flex: 1 },
  scrollContent: { gap: 14, paddingBottom: 4 },
  title: { fontWeight: '700', textAlign: 'auto', writingDirection: 'auto' },
});
