import { useEffect, useRef, useState } from 'react';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { AppText as Text } from './AppText';
import { useTranslation } from 'react-i18next';

import { resolveResponsiveLayout } from '@/design/responsive';
import { useAppTheme } from '@/design/theme';
import { recordDevelopmentE2eSettingsDiagnostic } from '@/e2e/developmentE2e';
import type { SettingsDiagnosticEvent } from '@/e2e/settingsDiagnostics';
import { changeAppLocale, SUPPORTED_LOCALES, type SupportedLocale } from '@/i18n';
import { ListRow, ListSection } from './ListSection';
import { useUIStore, type MotionPreference, type ThemePreference } from '@/store/uiStore';

function diagnostic(event: SettingsDiagnosticEvent): void {
  try { recordDevelopmentE2eSettingsDiagnostic({ event }); } catch { /* Never affect settings behavior. */ }
}

export function AccountSettingsCard() {
  const { i18n, t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const { width, height, fontScale } = useWindowDimensions();
  const themePreference = useUIStore((state) => state.themePreference);
  const motionPreference = useUIStore((state) => state.motionPreference);
  const setThemePreference = useUIStore((state) => state.setThemePreference);
  const setMotionPreference = useUIStore((state) => state.setMotionPreference);
  const [writeFailed, setWriteFailed] = useState(false);
  const [localeBusy, setLocaleBusy] = useState(false);
  const [languageOpen, setLanguageOpen] = useState(false);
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

  const columns = resolveResponsiveLayout({ width, height, fontScale }).columns > 1 ? 2 : 1;

  return (
    <View style={styles.section} testID="account-settings-card">
      <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.sectionTitle, { color: palette.mutedText }]}>{t('field.more.sections.appearance')}</Text>
      {/* One row showing the current language; the eleven choices open only on demand. */}
      <View style={styles.group}>
        <ListSection>
          <ListRow
            icon="language-outline"
            onPress={() => setLanguageOpen((open) => !open)}
            testID="settings-language-row"
            title={t('accountDetails.settings.language')}
            value={t(`field.locales.${SUPPORTED_LOCALES.find((locale) => i18n.language.startsWith(locale)) ?? 'en'}`)}
          />
        </ListSection>
        {languageOpen ? (
          <View accessibilityRole="radiogroup" style={[styles.grid, { backgroundColor: palette.surface, borderRadius: tokens.radius.card }]}>
            {SUPPORTED_LOCALES.map((locale, index) => (
              <RadioChoice columns={columns} disabled={localeBusy} divider={index >= columns} key={locale} label={t(`field.locales.${locale}`)} selected={i18n.language.startsWith(locale)} onPress={() => { diagnostic('LOCALE_PRESS'); return setLocale(locale); }} testID={`settings-locale-${locale}`} />
            ))}
          </View>
        ) : null}
      </View>
      <SettingGroup label={t('accountDetails.settings.theme')}>
        <View accessibilityRole="radiogroup" style={[styles.grid, { backgroundColor: palette.surface, borderRadius: tokens.radius.card }]}>
          {(['system', 'light', 'dark'] as const).map((value, index) => (
            <RadioChoice divider={index > 0} key={value} label={t(`accountDetails.settings.themeOptions.${value}`)} selected={themePreference === value} onPress={() => { diagnostic('THEME_PRESS'); setTheme(value); }} testID={`settings-theme-${value}`} />
          ))}
        </View>
      </SettingGroup>
      <SettingGroup label={t('accountDetails.settings.motion')}>
        <View accessibilityRole="radiogroup" style={[styles.grid, { backgroundColor: palette.surface, borderRadius: tokens.radius.card }]}>
          {(['system', 'reduce'] as const).map((value, index) => (
            <RadioChoice divider={index > 0} key={value} label={t(`accountDetails.settings.motionOptions.${value}`)} selected={motionPreference === value} onPress={() => setMotion(value)} testID={`settings-motion-${value}`} />
          ))}
        </View>
      </SettingGroup>
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.footer, { color: palette.mutedText }]}>{t('accountDetails.settings.description')}</Text>
      {writeFailed ? (
        <Text accessibilityLiveRegion="polite" accessibilityRole="alert" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.error, { color: palette.critical }]} testID="account-settings-error">
          {t('field.more.actionFailed')}
        </Text>
      ) : null}
    </View>
  );
}

function SettingGroup({ children, label }: { children: React.ReactNode; label: string }) {
  const { palette, tokens } = useAppTheme();
  return <View style={styles.group}><Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.groupLabel, { color: palette.text }]}>{label}</Text>{children}</View>;
}

// Full-width row inside a grouped surface; `columns` 2 lays the 11 locales out as a grid on wide screens.
function RadioChoice({ label, selected, onPress, testID, disabled = false, columns = 1, divider = false }: {
  label: string; selected: boolean; onPress(): void | Promise<void>; testID: string; disabled?: boolean; columns?: 1 | 2; divider?: boolean;
}) {
  const { palette, tokens } = useAppTheme();
  const [focused, setFocused] = useState(false);
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
      disabled={disabled}
      onBlur={() => setFocused(false)}
      onFocus={() => setFocused(true)}
      onPress={() => void Promise.resolve(onPress()).catch(() => undefined)}
      style={({ pressed }) => [styles.choice, {
        backgroundColor: pressed ? palette.surfaceAlt : 'transparent',
        borderColor: focused ? palette.focus : palette.separator,
        ...(focused
          ? { borderWidth: tokens.accessibility.focusIndicatorWidth }
          : { borderTopWidth: divider ? StyleSheet.hairlineWidth : 0 }),
        minHeight: tokens.size.minimumTouchTarget,
        width: columns === 2 ? '50%' : '100%',
      }]}
      testID={testID}
    >
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.choiceLabel, { color: disabled ? palette.disabledText : palette.text }]}>{label}</Text>
      <Ionicons accessible={false} color={selected && !disabled ? palette.action : palette.mutedText} name={selected ? 'radio-button-on' : 'radio-button-off'} size={22} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  choice: { alignItems: 'center', flexDirection: 'row', gap: 12, justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 10 },
  choiceLabel: { flex: 1, fontSize: 16, fontWeight: '600', lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  error: { fontSize: 15, lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  footer: { fontSize: 13, lineHeight: 18, paddingHorizontal: 4, textAlign: 'auto', writingDirection: 'auto' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', overflow: 'hidden' },
  group: { gap: 8 },
  groupLabel: { fontSize: 16, fontWeight: '600', lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  section: { gap: 12 },
  sectionTitle: { fontSize: 13, fontWeight: '700', lineHeight: 18, paddingHorizontal: 4, textAlign: 'auto', writingDirection: 'auto' },
});
