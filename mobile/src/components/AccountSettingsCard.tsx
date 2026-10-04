import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import { recordDevelopmentE2eSettingsDiagnostic } from '@/e2e/developmentE2e';
import type { SettingsDiagnosticEvent } from '@/e2e/settingsDiagnostics';
import { changeAppLocale, SUPPORTED_LOCALES, type SupportedLocale } from '@/i18n';
import { useUIStore, type MotionPreference, type ThemePreference } from '@/store/uiStore';
import { FieldRecordCard } from './FieldRecordCard';

function diagnostic(event: SettingsDiagnosticEvent): void {
  try { recordDevelopmentE2eSettingsDiagnostic({ event }); } catch { /* Never affect settings behavior. */ }
}

export function AccountSettingsCard() {
  const { i18n, t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const themePreference = useUIStore((state) => state.themePreference);
  const motionPreference = useUIStore((state) => state.motionPreference);
  const setThemePreference = useUIStore((state) => state.setThemePreference);
  const setMotionPreference = useUIStore((state) => state.setMotionPreference);
  const [writeFailed, setWriteFailed] = useState(false);
  const [localeBusy, setLocaleBusy] = useState(false);
  const localeFlight = useRef(false);

  useEffect(() => { diagnostic('MOUNT'); }, []);

  const setLocale = async (locale: SupportedLocale) => {
    if (localeFlight.current) { diagnostic('LOCALE_IGNORED_BUSY'); return; }
    localeFlight.current = true;
    setLocaleBusy(true);
    setWriteFailed(false);
    diagnostic('LOCALE_START');
    try {
      await changeAppLocale(locale);
      diagnostic('LOCALE_APPLIED');
    } catch {
      diagnostic('LOCALE_FAILED');
      setWriteFailed(true);
    } finally {
      localeFlight.current = false;
      setLocaleBusy(false);
    }
  };
  const setTheme = (value: ThemePreference) => {
    const result = setThemePreference(value);
    diagnostic(result.ok ? 'THEME_APPLIED' : 'THEME_FAILED');
    setWriteFailed(!result.ok);
  };
  const setMotion = (value: MotionPreference) => {
    const result = setMotionPreference(value);
    setWriteFailed(!result.ok);
  };

  return (
    <FieldRecordCard detail={t('accountDetails.settings.description')} testID="account-settings-card" title={t('accountDetails.settings.title')}>
      <SettingGroup label={t('accountDetails.settings.language')}>
        <View accessibilityRole="radiogroup" style={styles.wrap}>
          {SUPPORTED_LOCALES.map((locale) => (
            <RadioChoice disabled={localeBusy} key={locale} label={t(`field.locales.${locale}`)} selected={i18n.language.startsWith(locale)} onPress={() => { diagnostic('LOCALE_PRESS'); return setLocale(locale); }} testID={`settings-locale-${locale}`} />
          ))}
        </View>
      </SettingGroup>
      <SettingGroup label={t('accountDetails.settings.theme')}>
        <View accessibilityRole="radiogroup" style={styles.wrap}>
          {(['system', 'light', 'dark'] as const).map((value) => (
            <RadioChoice key={value} label={t(`accountDetails.settings.themeOptions.${value}`)} selected={themePreference === value} onPress={() => { diagnostic('THEME_PRESS'); setTheme(value); }} testID={`settings-theme-${value}`} />
          ))}
        </View>
      </SettingGroup>
      <SettingGroup label={t('accountDetails.settings.motion')}>
        <View accessibilityRole="radiogroup" style={styles.wrap}>
          {(['system', 'reduce'] as const).map((value) => (
            <RadioChoice key={value} label={t(`accountDetails.settings.motionOptions.${value}`)} selected={motionPreference === value} onPress={() => setMotion(value)} testID={`settings-motion-${value}`} />
          ))}
        </View>
      </SettingGroup>
      {writeFailed ? (
        <Text accessibilityLiveRegion="polite" accessibilityRole="alert" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.error, { color: palette.critical }]} testID="account-settings-error">
          {t('field.more.actionFailed')}
        </Text>
      ) : null}
    </FieldRecordCard>
  );
}

function SettingGroup({ children, label }: { children: React.ReactNode; label: string }) {
  const { palette, tokens } = useAppTheme();
  return <View style={styles.group}><Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.groupLabel, { color: palette.text }]}>{label}</Text>{children}</View>;
}

function RadioChoice({ label, selected, onPress, testID, disabled = false }: { label: string; selected: boolean; onPress(): void | Promise<void>; testID: string; disabled?: boolean }) {
  const { palette, tokens } = useAppTheme();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
      disabled={disabled}
      onPress={() => void Promise.resolve(onPress()).catch(() => undefined)}
      style={({ pressed }) => [styles.choice, {
        backgroundColor: selected ? palette.action : palette.surface,
        borderColor: selected || pressed ? palette.action : palette.border,
        minHeight: tokens.size.minimumTouchTarget,
        opacity: disabled ? 0.55 : 1,
      }]}
      testID={testID}
    >
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.choiceLabel, { color: selected ? palette.onAction : palette.text }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  choice: { alignItems: 'center', borderRadius: 10, borderWidth: 1, justifyContent: 'center', paddingHorizontal: 12, paddingVertical: 8 },
  choiceLabel: { fontSize: 16, fontWeight: '800', lineHeight: 24, textAlign: 'center', writingDirection: 'auto' },
  error: { fontSize: 15, lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  group: { gap: 8 },
  groupLabel: { fontSize: 16, fontWeight: '800', lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
