import React, { useState, useEffect } from 'react';
import {
  View,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  TouchableOpacity,
} from 'react-native';
import {
  Text,
  TextInput,
  Button,
  Surface,
  HelperText,
  IconButton,
  useTheme,
  ActivityIndicator,
} from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { useTranslation } from 'react-i18next';

import { useAuth } from '@hooks/useAuth';
import {
  isBiometricAvailable,
  authenticateWithBiometric,
  isBiometricEnabled,
} from '@services/auth';

const LoginScreen: React.FC = () => {
  const theme = useTheme();
  const { t } = useTranslation();
  const { login, isLoading, error, clearError } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [companyDomain, setCompanyDomain] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const [biometricEnabled, setBiometricEnabled] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    checkBiometricStatus();
  }, []);

  const checkBiometricStatus = async () => {
    const available = await isBiometricAvailable();
    setBiometricAvailable(available);

    const enabled = await isBiometricEnabled();
    setBiometricEnabled(enabled);
  };

  const handleLogin = async () => {
    clearError();
    setLocalError(null);

    // Validation
    if (!email.trim()) {
      setLocalError(t('login.emailRequired'));
      return;
    }
    if (!password.trim()) {
      setLocalError(t('login.passwordRequired'));
      return;
    }

    try {
      await login(email.trim(), password, companyDomain.trim() || undefined);
    } catch {
      // Error is handled by the store
    }
  };

  const handleBiometricLogin = async () => {
    const success = await authenticateWithBiometric(t('login.biometricPrompt'));
    if (success) {
      // Auto-fill credentials or use stored token
      // This would typically use securely stored credentials
    }
  };

  const displayError = localError || error;

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <StatusBar style={theme.dark ? 'light' : 'dark'} />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.keyboardView}
      >
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
        >
          <Surface style={styles.logoContainer} elevation={0}>
            <View style={styles.logoCircle}>
              <Text style={styles.logoText}>N</Text>
            </View>
            <Text style={styles.appName}>Neryth CMMS</Text>
            <Text style={styles.tagline}>{t('login.tagline')}</Text>
          </Surface>

          <Surface style={styles.formContainer}>
            <TextInput
              label={t('login.email')}
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              keyboardType="email-address"
              autoComplete="email"
              style={styles.input}
              disabled={isLoading}
              left={<TextInput.Icon icon="email" />}
            />

            <TextInput
              label={t('login.password')}
              value={password}
              onChangeText={setPassword}
              secureTextEntry={!showPassword}
              autoComplete="password"
              style={styles.input}
              disabled={isLoading}
              left={<TextInput.Icon icon="lock" />}
              right={
                <TextInput.Icon
                  icon={showPassword ? 'eye-off' : 'eye'}
                  onPress={() => setShowPassword(!showPassword)}
                />
              }
            />

            <TextInput
              label={t('login.companyDomain')}
              value={companyDomain}
              onChangeText={setCompanyDomain}
              autoCapitalize="none"
              style={styles.input}
              disabled={isLoading}
              left={<TextInput.Icon icon="domain" />}
              placeholder="ornek.neryth.app"
            />

            {displayError && (
              <HelperText type="error" visible={!!displayError}>
                {displayError}
              </HelperText>
            )}

            <Button
              mode="contained"
              onPress={handleLogin}
              loading={isLoading}
              disabled={isLoading}
              style={styles.loginButton}
              contentStyle={styles.buttonContent}
            >
              {isLoading ? <ActivityIndicator size="small" color="#fff" /> : t('login.signIn')}
            </Button>

            {biometricAvailable && biometricEnabled && (
              <TouchableOpacity
                style={styles.biometricButton}
                onPress={handleBiometricLogin}
                disabled={isLoading}
              >
                <IconButton
                  icon={Platform.OS === 'ios' ? 'face-recognition' : 'fingerprint'}
                  size={32}
                  iconColor={theme.colors.primary}
                />
                <Text style={{ color: theme.colors.primary }}>
                  {t('login.biometricLogin')}
                </Text>
              </TouchableOpacity>
            )}
          </Surface>

          <Text style={styles.version}>v2.0.0</Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  keyboardView: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    padding: 24,
  },
  logoContainer: {
    alignItems: 'center',
    marginBottom: 32,
  },
  logoCircle: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: '#0f172a',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 16,
  },
  logoText: {
    fontSize: 36,
    fontWeight: 'bold',
    color: '#fff',
  },
  appName: {
    fontSize: 24,
    fontWeight: 'bold',
    marginBottom: 8,
  },
  tagline: {
    fontSize: 14,
    opacity: 0.7,
    textAlign: 'center',
  },
  formContainer: {
    padding: 24,
    borderRadius: 16,
    gap: 16,
  },
  input: {
    backgroundColor: 'transparent',
  },
  loginButton: {
    marginTop: 8,
  },
  buttonContent: {
    height: 48,
  },
  biometricButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 16,
    padding: 8,
  },
  version: {
    textAlign: 'center',
    marginTop: 24,
    opacity: 0.5,
    fontSize: 12,
  },
});

export default LoginScreen;
