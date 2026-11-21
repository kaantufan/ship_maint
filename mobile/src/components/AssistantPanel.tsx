import { useMutation } from '@tanstack/react-query';
import * as Linking from 'expo-linking';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, StyleSheet, TextInput, View } from 'react-native';
import { AppText as Text } from './AppText';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import { normalizeLocale } from '@/i18n';
import { legalDocumentUrl } from '@/presentation/externalUrl';
import { useMobileRuntime } from '@/runtime/context';
import { readAiConsent, writeAiConsent } from '@/store/aiConsent';
import { Button } from './Button';
import { MotionPressable } from './motion';

type Mode = 'HELP' | 'MANUAL';
interface Source { title: string | null; page: number | null }
interface Entry { role: 'user' | 'assistant'; text: string; sources?: Source[] }

const QUOTA_CODES = ['SUBSCRIPTION_AI_LIMIT_REACHED', 'AI_QUOTA_EXCEEDED', 'AI_DAILY_LIMIT'];
const PAUSED_CODES = ['MOBILE_WRITE_AUTHORITY_REQUIRED', 'MOBILE_ACCOUNT_READ_ONLY', 'SUBSCRIPTION_INACTIVE'];

/** Answers are Markdown with [Source n] markers; the panel renders plain text, so keep the citation number and drop the markup. */
export function plainAnswer(answer: string): string {
  return answer
    .replace(/\[Source\s+(\d+)(?::[^\]\r\n]*)?\]/giu, '[$1]')
    .replace(/^#{1,6}\s+/gmu, '')
    .replace(/(\*\*|__)(.+?)\1/gu, '$2')
    .replace(/`([^`\n]+)`/gu, '$1');
}

function errorKey(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'MOBILE_FIELD_ONLINE_REQUIRED' || code === 'MOBILE_TRANSPORT_UNAVAILABLE') return 'assistant.errors.offline';
  if (code === 'AI_RUNTIME_DISABLED') return 'assistant.errors.disabled';
  if (typeof code === 'string' && QUOTA_CODES.includes(code)) return 'assistant.errors.quota';
  if (code === 'AI_BURST_LIMIT') return 'states.rateLimited.description';
  if (typeof code === 'string' && PAUSED_CODES.includes(code)) return 'accountAccess.readOnly.actionsPausedTitle';
  return 'assistant.errors.failed';
}

export function AssistantPanel() {
  const { t, i18n } = useTranslation();
  const { palette, tokens, elevation } = useAppTheme();
  const { runtime, snapshot } = useMobileRuntime();
  // Consent is per signed-in person (App Store 5.1.2(i)): nothing reaches the AI provider before it is given.
  const principal = snapshot.principal;
  const identity = principal ? `${principal.companyId}:${principal.principalId}` : null;
  const [grantedFor, setGrantedFor] = useState<string | null>(null);
  // Re-read whenever the identity changes: the principal can arrive after the first render, or the account can switch.
  const storedConsent = useMemo(() => (principal ? readAiConsent(principal) : false), [identity]); // eslint-disable-line react-hooks/exhaustive-deps
  const [declined, setDeclined] = useState(false);
  const [consentFailed, setConsentFailed] = useState(false);
  const consented = identity !== null && (storedConsent || grantedFor === identity);
  const privacyUrl = legalDocumentUrl('privacy', i18n.language);
  const [mode, setMode] = useState<Mode>('MANUAL');
  const [text, setText] = useState('');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [conversationId, setConversationId] = useState<string | undefined>();
  // A ref, not mutation.isPending: a second tap in the same frame still sees the pre-render state.
  const inFlight = useRef(false);
  const mutation = useMutation({
    mutationFn: (message: string) => runtime.field.askAssistant({
      message,
      chatbotType: mode,
      language: normalizeLocale(i18n.language),
      ...(conversationId ? { conversationId } : {}),
    }),
    onSuccess: (result, message) => {
      setConversationId(result.conversationId);
      setEntries((current) => [...current, { role: 'user', text: message }, { role: 'assistant', text: plainAnswer(result.answer), sources: result.sources }]);
      // The draft survives a failure so the question can be retried.
      setText('');
    },
    onSettled: () => { inFlight.current = false; },
  });
  const newest = entries[entries.length - 1];
  useEffect(() => {
    if (Platform.OS === 'ios' && newest?.role === 'assistant') AccessibilityInfo.announceForAccessibility(newest.text);
  }, [newest]);
  const switchMode = (next: Mode) => {
    if (next === mode || inFlight.current) return;
    mutation.reset();
    setMode(next);
    setConversationId(undefined);
    setEntries([]);
  };
  const accept = () => {
    if (principal && writeAiConsent(principal)) {
      setConsentFailed(false);
      setGrantedFor(identity);
    } else setConsentFailed(true);
  };
  const send = () => {
    const message = text.trim();
    if (!consented || !message || inFlight.current) return;
    inFlight.current = true;
    mutation.mutate(message);
  };

  if (!consented) {
    return (
      <View style={[styles.card, elevation.card, { borderRadius: tokens.radius.card }]} testID="assistant-consent">
        <Text accessibilityRole="header" style={[styles.title, tokens.typography.headline, { color: palette.text }]}>{t('assistant.consent.title')}</Text>
        <Text style={[styles.body, { color: palette.text }]}>{t('assistant.consent.body')}</Text>
        {declined ? (
          <>
            <Text style={[styles.body, { color: palette.mutedText }]} testID="assistant-consent-declined">{t('assistant.consent.declined')}</Text>
            <Button label={t('assistant.consent.review')} onPress={() => setDeclined(false)} testID="assistant-consent-review" variant="secondary" />
          </>
        ) : (
          <>
            <Button label={t('assistant.consent.accept')} onPress={accept} testID="assistant-consent-accept" variant="primary" />
            <Button label={t('assistant.consent.decline')} onPress={() => { setConsentFailed(false); setDeclined(true); }} testID="assistant-consent-decline" variant="secondary" />
          </>
        )}
        {consentFailed ? <Text accessibilityRole="alert" style={[styles.body, { color: palette.critical }]} testID="assistant-consent-error">{t('field.more.actionFailed')}</Text> : null}
        {privacyUrl ? (
          <Button
            label={t('assistant.consent.privacy')}
            onPress={() => Linking.openURL(privacyUrl)}
            onError={() => setConsentFailed(true)}
            testID="assistant-consent-privacy"
            variant="tertiary"
          />
        ) : null}
      </View>
    );
  }

  return (
    <View style={[styles.card, elevation.card, { borderRadius: tokens.radius.card }]} testID="assistant-panel">
      <Text accessibilityRole="header" style={[styles.title, tokens.typography.headline, { color: palette.text }]}>{t('assistant.title')}</Text>
      <View accessibilityRole="radiogroup" style={styles.modes}>
        {(['MANUAL', 'HELP'] as const).map((value) => (
          <MotionPressable
            key={value}
            accessibilityRole="radio"
            accessibilityState={{ checked: mode === value }}
            disabled={mutation.isPending}
            onPress={() => switchMode(value)}
            style={[styles.mode, {
              backgroundColor: mode === value ? palette.action : palette.fill,
              borderRadius: tokens.radius.pill,
              minHeight: tokens.size.minimumTouchTarget,
            }]}
            testID={`assistant-mode-${value.toLowerCase()}`}
          >
            <Text style={{ color: mode === value ? palette.onAction : palette.text, fontWeight: '600' }}>{t(value === 'HELP' ? 'assistant.modeHelp' : 'assistant.modeManual')}</Text>
          </MotionPressable>
        ))}
      </View>
      {entries.map((entry, index) => (
        <View
          accessibilityLiveRegion={entry === newest && entry.role === 'assistant' ? 'polite' : 'none'}
          key={index}
          style={[styles.entry, { backgroundColor: entry.role === 'user' ? palette.fill : 'transparent', borderRadius: tokens.radius.control }]}
        >
          <Text
            accessibilityLabel={`${t(entry.role === 'user' ? 'assistant.youSaid' : 'assistant.assistantSaid')}. ${entry.text}`}
            style={[styles.body, { color: palette.text }]}
          >{entry.text}</Text>
          {entry.sources?.some((source) => source.title || source.page !== null) ? (
            <View style={styles.sources}>
              <Text style={[styles.label, { color: palette.mutedText }]}>{t('assistant.sources')}</Text>
              {entry.sources.map((source, sourceIndex) => (
                <Text key={sourceIndex} style={[styles.caption, { color: palette.mutedText }]}>
                  {`[${sourceIndex + 1}] ${[source.title, source.page === null ? null : String(source.page)].filter(Boolean).join(' · ')}`}
                </Text>
              ))}
            </View>
          ) : null}
        </View>
      ))}
      {mutation.isError ? <Text accessibilityRole="alert" style={[styles.body, { color: palette.critical }]} testID="assistant-error">{t(errorKey(mutation.error))}</Text> : null}
      <TextInput
        accessibilityLabel={t('assistant.inputLabel')}
        maxLength={4_000}
        editable={!mutation.isPending}
        multiline
        onChangeText={setText}
        placeholder={t('assistant.placeholder')}
        placeholderTextColor={palette.mutedText}
        style={[styles.input, { borderColor: palette.fieldBorder, borderRadius: tokens.radius.control, color: palette.text }]}
        testID="assistant-input"
        value={text}
      />
      <Button
        busy={mutation.isPending}
        disabled={!snapshot.online || mutation.isPending || !text.trim()}
        label={t(mutation.isPending ? 'assistant.sending' : 'assistant.send')}
        onPress={send}
        testID="assistant-send"
        variant="primary"
      />
      <Text style={[styles.caption, { color: palette.mutedText }]} testID="assistant-provider-notice">{t('assistant.providerNotice')}</Text>
      {snapshot.online ? null : <Text style={[styles.caption, { color: palette.mutedText }]} testID="assistant-offline-hint">{t('assistant.errors.offline')}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { fontSize: 15, lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  caption: { fontSize: 13, lineHeight: 18, textAlign: 'auto', writingDirection: 'auto' },
  card: { gap: 12, padding: 16 },
  entry: { gap: 8, padding: 10 },
  input: { borderWidth: 1, fontSize: 16, minHeight: 96, paddingHorizontal: 12, paddingTop: 12, textAlign: 'auto', textAlignVertical: 'top', writingDirection: 'auto' },
  label: { fontSize: 13, fontWeight: '600', textAlign: 'auto', writingDirection: 'auto' },
  mode: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  modes: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  sources: { gap: 2 },
  title: { fontWeight: '700', textAlign: 'auto', writingDirection: 'auto' },
});
