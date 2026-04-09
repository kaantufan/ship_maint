import React, { useState, useEffect } from 'react';
import {
  View,
  StyleSheet,
  TouchableOpacity,
  Alert,
} from 'react-native';
import {
  Text,
  useTheme,
  ActivityIndicator,
  Button,
  IconButton,
} from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CameraView, useCameraPermissions, BarcodeScanningResult } from 'expo-camera';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useTranslation } from 'react-i18next';

import type { AppStackParamList } from '@navigation/AppNavigator';
import { useNetworkStatus } from '@hooks/useNetworkStatus';
import { api } from '@services/api';

type NavigationProp = NativeStackNavigationProp<AppStackParamList>;

const QRScannerScreen: React.FC = () => {
  const theme = useTheme();
  const { t } = useTranslation();
  const navigation = useNavigation<NavigationProp>();
  const { isConnected } = useNetworkStatus();

  const [permission, requestPermission] = useCameraPermissions();
  const [scanned, setScanned] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [torchOn, setTorchOn] = useState(false);

  useEffect(() => {
    if (!permission?.granted) {
      requestPermission();
    }
  }, [permission, requestPermission]);

  if (!permission) {
    return (
      <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
        <ActivityIndicator size="large" />
        <Text style={styles.loadingText}>{t('qr.requestingPermission')}</Text>
      </SafeAreaView>
    );
  }

  if (!permission.granted) {
    return (
      <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
        <Text style={styles.errorText}>{t('qr.permissionDenied')}</Text>
        <Button mode="contained" onPress={requestPermission} style={styles.retryButton}>
          {t('common.retry')}
        </Button>
      </SafeAreaView>
    );
  }

  const handleBarCodeScanned = async (result: BarcodeScanningResult) => {
    if (scanned || isProcessing) return;

    const { data } = result;
    setScanned(true);
    setIsProcessing(true);

    try {
      if (!isConnected) {
        Alert.alert(
          t('qr.offlineTitle'),
          t('qr.offlineMessage'),
          [
            { text: t('common.cancel'), style: 'cancel', onPress: () => setScanned(false) },
            {
              text: t('qr.createOffline'),
              onPress: () => {
                navigation.navigate('CreateWorkOrder', { equipmentId: data });
              },
            },
          ]
        );
        return;
      }

      // Try to fetch equipment info
      const response = await api.get(`/scan/qr`, { params: { code: data } });

      if (response.equipment) {
        Alert.alert(
          response.equipment.name,
          t('qr.equipmentFound'),
          [
            { text: t('common.cancel'), style: 'cancel', onPress: () => setScanned(false) },
            {
              text: t('qr.createWorkOrder'),
              onPress: () => {
                navigation.navigate('CreateWorkOrder', {
                  equipmentId: response.equipment.id,
                  facilityId: response.equipment.facilityId,
                });
              },
            },
          ]
        );
      } else {
        Alert.alert(
          t('qr.notFound'),
          t('qr.notFoundMessage'),
          [
            { text: t('common.cancel'), style: 'cancel', onPress: () => setScanned(false) },
            {
              text: t('qr.createWorkOrder'),
              onPress: () => {
                navigation.navigate('CreateWorkOrder', { equipmentId: data });
              },
            },
          ]
        );
      }
    } catch (error) {
      Alert.alert(
        t('qr.error'),
        error instanceof Error ? error.message : t('qr.scanError'),
        [{ text: t('common.ok'), onPress: () => setScanned(false) }]
      );
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <CameraView
        style={styles.camera}
        facing="back"
        barcodeScannerSettings={{
          barcodeTypes: ['qr'],
        }}
        onBarcodeScanned={scanned ? undefined : handleBarCodeScanned}
        enableTorch={torchOn}
      >
        <View style={styles.overlay}>
          <View style={styles.scanArea}>
            <View style={[styles.corner, styles.cornerTL]} />
            <View style={[styles.corner, styles.cornerTR]} />
            <View style={[styles.corner, styles.cornerBL]} />
            <View style={[styles.corner, styles.cornerBR]} />
          </View>

          <Text style={styles.hintText}>{t('qr.scanHint')}</Text>

          <View style={styles.controls}>
            <IconButton
              icon={torchOn ? 'flashlight-off' : 'flashlight'}
              size={28}
              iconColor="#fff"
              onPress={() => setTorchOn(!torchOn)}
              style={styles.controlButton}
            />

            {scanned && (
              <Button
                mode="contained"
                onPress={() => setScanned(false)}
                style={styles.scanAgainButton}
              >
                {t('qr.scanAgain')}
              </Button>
            )}

            <IconButton
              icon="close"
              size={28}
              iconColor="#fff"
              onPress={() => navigation.goBack()}
              style={styles.controlButton}
            />
          </View>
        </View>
      </CameraView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#000',
  },
  camera: {
    flex: 1,
  },
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  scanArea: {
    width: 250,
    height: 250,
    position: 'relative',
  },
  corner: {
    position: 'absolute',
    width: 40,
    height: 40,
    borderColor: '#fff',
    borderWidth: 4,
  },
  cornerTL: {
    top: 0,
    left: 0,
    borderRightWidth: 0,
    borderBottomWidth: 0,
  },
  cornerTR: {
    top: 0,
    right: 0,
    borderLeftWidth: 0,
    borderBottomWidth: 0,
  },
  cornerBL: {
    bottom: 0,
    left: 0,
    borderRightWidth: 0,
    borderTopWidth: 0,
  },
  cornerBR: {
    bottom: 0,
    right: 0,
    borderLeftWidth: 0,
    borderTopWidth: 0,
  },
  hintText: {
    color: '#fff',
    fontSize: 16,
    marginTop: 24,
    textAlign: 'center',
  },
  controls: {
    position: 'absolute',
    bottom: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 24,
  },
  controlButton: {
    backgroundColor: 'rgba(255,255,255,0.2)',
  },
  scanAgainButton: {
    backgroundColor: '#3b82f6',
  },
  loadingText: {
    marginTop: 16,
  },
  errorText: {
    fontSize: 16,
    textAlign: 'center',
    marginBottom: 16,
  },
  retryButton: {
    marginTop: 16,
  },
});

export default QRScannerScreen;
