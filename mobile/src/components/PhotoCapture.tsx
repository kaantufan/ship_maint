import React, { useState, useRef, useCallback } from 'react';
import {
  View,
  StyleSheet,
  FlatList,
  TouchableOpacity,
  Image,
  Dimensions,
} from 'react-native';
import {
  Text,
  IconButton,
  useTheme,
  Modal,
  Portal,
  Button,
  ActivityIndicator,
} from 'react-native-paper';
import { useTranslation } from 'react-i18next';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as MediaLibrary from 'expo-media-library';

import { database, Photo } from '@database/schema';
import { Q } from '@nozbe/watermelondb';
import { withObservables } from '@nozbe/watermelondb/react';

const { width: SCREEN_WIDTH } = Dimensions.get('window');
const PHOTO_SIZE = (SCREEN_WIDTH - 48) / 3;

interface PhotoCaptureProps {
  workOrderId: string;
  commentId?: string;
  visible: boolean;
  onDismiss: () => void;
  photos: Photo[];
}

interface PhotoCaptureComponentProps extends PhotoCaptureProps {}

const PhotoCaptureComponent: React.FC<PhotoCaptureComponentProps> = ({
  workOrderId,
  commentId,
  visible,
  onDismiss,
  photos,
}) => {
  const theme = useTheme();
  const { t } = useTranslation();

  const [permission, requestPermission] = useCameraPermissions();
  const [mediaPermission, requestMediaPermission] = MediaLibrary.usePermissions();
  const [isCameraOpen, setIsCameraOpen] = useState(false);
  const [selectedPhoto, setSelectedPhoto] = useState<Photo | null>(null);
  const [isCapturing, setIsCapturing] = useState(false);
  const cameraRef = useRef<CameraView>(null);

  const pendingPhotos = photos.filter((p) => p.isPending);
  const syncedPhotos = photos.filter((p) => !p.isPending);

  const handleOpenCamera = async () => {
    if (!permission?.granted) {
      const { granted } = await requestPermission();
      if (!granted) return;
    }
    if (!mediaPermission?.granted) {
      const { granted } = await requestMediaPermission();
      if (!granted) return;
    }
    setIsCameraOpen(true);
  };

  const handleCapture = async () => {
    if (!cameraRef.current || isCapturing) return;

    setIsCapturing(true);
    try {
      const photo = await cameraRef.current.takePictureAsync({
        quality: 0.8,
        base64: false,
        skipProcessing: false,
      });

      if (photo) {
        // Save to database
        await database.write(async () => {
          await database.get<Photo>('photos').create((p) => {
            p.workOrderId = workOrderId;
            p.commentId = commentId || null;
            p.localUri = photo.uri;
            p.remoteUrl = null;
            p.fileName = `photo_${Date.now()}.jpg`;
            p.mimeType = 'image/jpeg';
            p.size = null;
            p.width = photo.width;
            p.height = photo.height;
            p.syncStatus = 'pending';
            p.syncError = null;
            p.syncedAt = null;
            p.createdAt = new Date();
          });
        });

        // Save to gallery
        await MediaLibrary.saveToLibraryAsync(photo.uri);
      }
    } catch (error) {
      console.error('Failed to capture photo:', error);
    } finally {
      setIsCapturing(false);
    }
  };

  const handleDeletePhoto = async (photo: Photo) => {
    await database.write(async () => {
      await photo.destroyPermanently();
    });
    setSelectedPhoto(null);
  };

  const renderPhotoItem = useCallback(
    ({ item }: { item: Photo }) => (
      <TouchableOpacity
        style={styles.photoItem}
        onPress={() => setSelectedPhoto(item)}
      >
        <Image source={{ uri: item.displayUri }} style={styles.photoImage} />
        {item.isPending && (
          <View style={styles.pendingOverlay}>
            <ActivityIndicator size="small" color="#fff" />
          </View>
        )}
        {item.hasError && (
          <View style={[styles.pendingOverlay, styles.errorOverlay]}>
            <IconButton icon="alert" size={20} iconColor="#fff" />
          </View>
        )}
      </TouchableOpacity>
    ),
    []
  );

  const keyExtractor = (item: Photo) => item.id;

  if (!visible) return null;

  if (isCameraOpen) {
    return (
      <View style={styles.cameraContainer}>
        <CameraView ref={cameraRef} style={styles.camera} facing="back">
          <View style={styles.cameraControls}>
            <IconButton
              icon="close"
              size={32}
              iconColor="#fff"
              onPress={() => setIsCameraOpen(false)}
              style={styles.cameraButton}
            />

            <TouchableOpacity
              style={styles.captureButton}
              onPress={handleCapture}
              disabled={isCapturing}
            >
              <View style={styles.captureButtonInner} />
            </TouchableOpacity>

            <View style={styles.cameraButton} />
          </View>
        </CameraView>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text variant="titleMedium">{t('workOrder.photos')}</Text>
        <View style={styles.headerActions}>
          <IconButton icon="camera" size={24} onPress={handleOpenCamera} />
          <IconButton icon="close" size={20} onPress={onDismiss} />
        </View>
      </View>

      {pendingPhotos.length > 0 && (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>
            {t('photos.pending')} ({pendingPhotos.length})
          </Text>
        </View>
      )}

      <FlatList
        data={photos}
        renderItem={renderPhotoItem}
        keyExtractor={keyExtractor}
        numColumns={3}
        contentContainerStyle={styles.photoGrid}
        ListEmptyComponent={
          <View style={styles.emptyContainer}>
            <Text style={styles.emptyText}>{t('photos.empty')}</Text>
            <Button mode="contained" onPress={handleOpenCamera} style={styles.captureButtonEmpty}>
              {t('photos.capture')}
            </Button>
          </View>
        }
      />

      <Portal>
        <Modal
          visible={!!selectedPhoto}
          onDismiss={() => setSelectedPhoto(null)}
          contentContainerStyle={styles.modal}
        >
          {selectedPhoto && (
            <View>
              <Image
                source={{ uri: selectedPhoto.displayUri }}
                style={styles.modalImage}
                resizeMode="contain"
              />
              <View style={styles.modalActions}>
                <Button onPress={() => setSelectedPhoto(null)}>{t('common.close')}</Button>
                <Button
                  textColor={theme.colors.error}
                  onPress={() => handleDeletePhoto(selectedPhoto)}
                >
                  {t('common.delete')}
                </Button>
              </View>
            </View>
          )}
        </Modal>
      </Portal>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#e5e7eb',
  },
  headerActions: {
    flexDirection: 'row',
  },
  section: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    backgroundColor: '#fef3c7',
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: '600',
    color: '#d97706',
  },
  photoGrid: {
    padding: 12,
    gap: 12,
  },
  photoItem: {
    width: PHOTO_SIZE,
    height: PHOTO_SIZE,
    margin: 4,
    borderRadius: 8,
    overflow: 'hidden',
  },
  photoImage: {
    width: '100%',
    height: '100%',
  },
  pendingOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  errorOverlay: {
    backgroundColor: 'rgba(220,38,38,0.7)',
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 32,
  },
  emptyText: {
    fontSize: 16,
    opacity: 0.6,
    marginBottom: 16,
    textAlign: 'center',
  },
  captureButtonEmpty: {
    marginTop: 16,
  },
  cameraContainer: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 1000,
  },
  camera: {
    flex: 1,
  },
  cameraControls: {
    position: 'absolute',
    bottom: 40,
    left: 0,
    right: 0,
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'center',
    paddingHorizontal: 20,
  },
  cameraButton: {
    width: 50,
    height: 50,
    justifyContent: 'center',
    alignItems: 'center',
  },
  captureButton: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: '#fff',
    justifyContent: 'center',
    alignItems: 'center',
  },
  captureButtonInner: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: '#fff',
    borderWidth: 3,
    borderColor: '#3b82f6',
  },
  modal: {
    backgroundColor: '#000',
    margin: 20,
    borderRadius: 12,
    overflow: 'hidden',
  },
  modalImage: {
    width: '100%',
    height: 400,
  },
  modalActions: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    padding: 16,
    backgroundColor: '#fff',
  },
});

const enhance = withObservables(['workOrderId'], ({ workOrderId }: { workOrderId: string }) => ({
  photos: database
    .get<Photo>('photos')
    .query(Q.where('work_order_id', workOrderId), Q.sortBy('created_at', Q.desc))
    .observe(),
}));

const PhotoCapture = enhance(PhotoCaptureComponent);

export default PhotoCapture;
