import React, { useState, useEffect } from 'react';
import {
  View,
  StyleSheet,
  ScrollView,
  Switch,
  Alert,
} from 'react-native';
import {
  Text,
  List,
  useTheme,
  Button,
  Divider,
  Portal,
  Dialog,
  ActivityIndicator,
} from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useTranslation } from 'react-i18next';
import * as Updates from 'expo-updates';
import * as Application from 'expo-application';

import { useAuth } from '@hooks/useAuth';
import { useNetworkStatus } from '@hooks/useNetworkStatus';
import { useSync } from '@hooks/useSync';
import { syncService } from '@services/sync';
import {
  isBiometricAvailable,
  setBiometricEnabled as setBiometricEnabledStorage,
  isBiometricEnabled,
  authenticateWithBiometric,
} from '@services/auth';
import type { AppStackParamList } from '@navigation/AppNavigator';

type NavigationProp = NativeStackNavigationProp<AppStackParamList>;

const SettingsScreen: React.FC = () => {
  const theme = useTheme();
  const { t } = useTranslation();
  const navigation = useNavigation<NavigationProp>();
  const { logout, user } = useAuth();
  const { isConnected } = useNetworkStatus();
  const { isSyncing, pendingCount, triggerSync } = useSync();

  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const [biometricEnabled, setBiometricEnabled] = useState(false);
  const [language, setLanguage] = useState('tr');
  const [updateChecking, setUpdateChecking] = useState(false);
  const [showLogoutDialog, setShowLogoutDialog] = useState(false);
  const [appVersion, setAppVersion] = useState('');

  useEffect(() => {
    checkBiometricStatus();
    loadAppVersion();
  }, []);

  const checkBiometricStatus = async () => {
    const available = await isBiometricAvailable();
    setBiometricAvailable(available);

    const enabled = await isBiometricEnabled();
    setBiometricEnabled(enabled);
  };

  const loadAppVersion = async () => {
    const version = Application.nativeApplicationVersion || '2.0.0';
    setAppVersion(version);
  };

  const handleBiometricToggle = async (value: boolean) => {
    if (value) {
      // Authenticate before enabling
      const success = await authenticateWithBiometric(t('settings.biometricSetupPrompt'));
      if (success) {
        await setBiometricEnabledStorage(true);
        setBiometricEnabled(true);
      }
    } else {
      await setBiometricEnabledStorage(false);
      setBiometricEnabled(false);
    }
  };

  const handleLanguageChange = (lang: string) => {
    setLanguage(lang);
    // i18n.changeLanguage(lang);
  };

  const handleManualSync = async () => {
    if (!isConnected) {
      Alert.alert(t('common.error'), t('settings.offlineSyncError'));
      return;
    }

    const result = await triggerSync();
    if (result.success) {
      Alert.alert(t('common.success'), t('settings.syncSuccess', { count: result.syncedItems }));
    } else {
      Alert.alert(t('common.error'), t('settings.syncError'));
    }
  };

  const handleCheckUpdate = async () => {
    setUpdateChecking(true);
    try {
      const update = await Updates.checkForUpdateAsync();
      if (update.isAvailable) {
        await Updates.fetchUpdateAsync();
        Alert.alert(t('settings.updateAvailable'), t('settings.updatePrompt'), [
          { text: t('common.later'), style: 'cancel' },
          { text: t('common.restart'), onPress: () => Updates.reloadAsync() },
        ]);
      } else {
        Alert.alert(t('common.success'), t('settings.upToDate'));
      }
    } catch (error) {
      Alert.alert(t('common.error'), t('settings.updateError'));
    } finally {
      setUpdateChecking(false);
    }
  };

  const handleLogout = async () => {
    setShowLogoutDialog(false);
    await logout();
  };

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <ScrollView contentContainerStyle={styles.content}>
        {/* Account Section */}
        <List.Section>
          <List.Subheader>{t('settings.account')}</List.Subheader>
          <List.Item
            title={user?.name || t('settings.guest')}
            description={user?.email}
            left={(props) => <List.Icon {...props} icon="account-circle" />}
          />
        </List.Section>

        <Divider />

        {/* Sync Section */}
        <List.Section>
          <List.Subheader>{t('settings.sync')}</List.Subheader>
          <List.Item
            title={t('settings.manualSync')}
            description={
              pendingCount > 0
                ? t('settings.pendingItems', { count: pendingCount })
                : t('settings.allSynced')
            }
            left={(props) => <List.Icon {...props} icon="sync" />}
            right={(props) =>
              isSyncing ? (
                <ActivityIndicator {...props} size="small" />
              ) : (
                <List.Icon {...props} icon="chevron-right" />
              )
            }
            onPress={handleManualSync}
            disabled={isSyncing || !isConnected}
          />
          <List.Item
            title={t('settings.offlineMode')}
            description={isConnected ? t('settings.online') : t('settings.offline')}
            left={(props) => (
              <List.Icon {...props} icon={isConnected ? 'wifi' : 'wifi-off'} />
            )}
          />
        </List.Section>

        <Divider />

        {/* Security Section */}
        <List.Section>
          <List.Subheader>{t('settings.security')}</List.Subheader>
          {biometricAvailable && (
            <List.Item
              title={t('settings.biometricAuth')}
              description={t('settings.biometricDescription')}
              left={(props) => <List.Icon {...props} icon="fingerprint" />}
              right={() => (
                <Switch
                  value={biometricEnabled}
                  onValueChange={handleBiometricToggle}
                />
              )}
            />
          )}
          <List.Item
            title={t('settings.changePassword')}
            left={(props) => <List.Icon {...props} icon="lock-reset" />}
            onPress={() => {
              // Navigate to change password
            }}
          />
        </List.Section>

        <Divider />

        {/* Language Section */}
        <List.Section>
          <List.Subheader>{t('settings.language')}</List.Subheader>
          <List.Item
            title={t('settings.turkish')}
            left={(props) => <List.Icon {...props} icon={language === 'tr' ? 'check' : undefined} />}
            onPress={() => handleLanguageChange('tr')}
          />
          <List.Item
            title={t('settings.english')}
            left={(props) => <List.Icon {...props} icon={language === 'en' ? 'check' : undefined} />}
            onPress={() => handleLanguageChange('en')}
          />
        </List.Section>

        <Divider />

        {/* App Info Section */}
        <List.Section>
          <List.Subheader>{t('settings.app')}</List.Subheader>
          <List.Item
            title={t('settings.version')}
            description={appVersion}
            left={(props) => <List.Icon {...props} icon="information" />}
          />
          <List.Item
            title={t('settings.checkUpdate')}
            left={(props) => <List.Icon {...props} icon="update" />}
            onPress={handleCheckUpdate}
            disabled={updateChecking}
          />
          <List.Item
            title={t('settings.privacyPolicy')}
            left={(props) => <List.Icon {...props} icon="shield-account" />}
            onPress={() => {
              // Open privacy policy
            }}
          />
          <List.Item
            title={t('settings.terms')}
            left={(props) => <List.Icon {...props} icon="file-document" />}
            onPress={() => {
              // Open terms
            }}
          />
        </List.Section>

        {/* Logout Button */}
        <Button
          mode="outlined"
          onPress={() => setShowLogoutDialog(true)}
          style={styles.logoutButton}
          textColor={theme.colors.error}
        >
          {t('settings.logout')}
        </Button>

        <Text style={styles.copyright}>© 2024 Neryth CMMS</Text>
      </ScrollView>

      <Portal>
        <Dialog visible={showLogoutDialog} onDismiss={() => setShowLogoutDialog(false)}>
          <Dialog.Title>{t('settings.logoutConfirm')}</Dialog.Title>
          <Dialog.Content>
            <Text>{t('settings.logoutMessage')}</Text>
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={() => setShowLogoutDialog(false)}>{t('common.cancel')}</Button>
            <Button onPress={handleLogout} textColor={theme.colors.error}>
              {t('settings.logout')}
            </Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  content: {
    paddingBottom: 32,
  },
  logoutButton: {
    margin: 16,
    marginTop: 32,
  },
  copyright: {
    textAlign: 'center',
    opacity: 0.5,
    marginTop: 16,
  },
});

export default SettingsScreen;
