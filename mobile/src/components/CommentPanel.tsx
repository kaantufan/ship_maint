import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View,
  StyleSheet,
  FlatList,
  TextInput as RNTextInput,
  KeyboardAvoidingView,
  Platform,
  TouchableOpacity,
  Image,
} from 'react-native';
import {
  Text,
  IconButton,
  Surface,
  TextInput,
  useTheme,
  ActivityIndicator,
  Chip,
} from 'react-native-paper';
import { useTranslation } from 'react-i18next';
import * as ImagePicker from 'expo-image-picker';

import { database, Comment } from '@database/schema';
import { Q } from '@nozbe/watermelondb';
import { withObservables } from '@nozbe/watermelondb/react';
import { socketService, CommentEvent, TypingEvent } from '@services/socket';
import { useAuthStore } from '@store/authStore';
import { useNetworkStatus } from '@hooks/useNetworkStatus';

interface CommentPanelProps {
  workOrderId: string;
  visible: boolean;
  onDismiss: () => void;
  comments: Comment[];
}

interface TypingUser {
  userId: string;
  userName: string;
  timeoutId: NodeJS.Timeout;
}

const CommentPanelComponent: React.FC<CommentPanelProps> = ({
  workOrderId,
  visible,
  onDismiss,
  comments,
}) => {
  const theme = useTheme();
  const { t } = useTranslation();
  const { user } = useAuthStore();
  const { isConnected } = useNetworkStatus();

  const [newComment, setNewComment] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [selectedImages, setSelectedImages] = useState<string[]>([]);
  const [typingUsers, setTypingUsers] = useState<TypingUser[]>([]);
  const flatListRef = useRef<FlatList>(null);
  const typingTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    if (!visible || !isConnected) return;

    // Setup socket listeners
    const handleNewComment = (data: CommentEvent) => {
      if (data.workOrderId === workOrderId) {
        // Refresh comments from database
      }
    };

    const handleTyping = (data: TypingEvent) => {
      if (data.workOrderId === workOrderId && data.userId !== user?.id) {
        updateTypingUsers(data);
      }
    };

    socketService.onNewComment(handleNewComment);
    socketService.onTyping(handleTyping);

    return () => {
      socketService.offNewComment(handleNewComment);
      socketService.offTyping(handleTyping);
    };
  }, [visible, workOrderId, isConnected, user?.id]);

  const updateTypingUsers = (data: TypingEvent) => {
    setTypingUsers((prev) => {
      // Clear existing timeout for this user
      const existing = prev.find((u) => u.userId === data.userId);
      if (existing) {
        clearTimeout(existing.timeoutId);
      }

      if (!data.isTyping) {
        return prev.filter((u) => u.userId !== data.userId);
      }

      // Add or update user with new timeout
      const timeoutId = setTimeout(() => {
        setTypingUsers((current) => current.filter((u) => u.userId !== data.userId));
      }, 3000);

      const filtered = prev.filter((u) => u.userId !== data.userId);
      return [...filtered, { userId: data.userId, userName: data.userName, timeoutId }];
    });
  };

  const handleSendTyping = () => {
    if (!isConnected) return;
    socketService.sendTyping(workOrderId, true);

    // Clear previous timeout
    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current);
    }

    // Set new timeout to stop typing indicator
    typingTimeoutRef.current = setTimeout(() => {
      socketService.sendTyping(workOrderId, false);
    }, 2000);
  };

  const handleSendComment = async () => {
    if (!newComment.trim() && selectedImages.length === 0) return;

    setIsSending(true);

    try {
      await database.write(async () => {
        await database.get<Comment>('comments').create((comment) => {
          comment.workOrderId = workOrderId;
          comment.userId = user?.id || '';
          comment.userName = user?.name || '';
          comment.content = newComment.trim();
          (comment as unknown as Record<string, string | null>).attachmentsRaw =
            selectedImages.length > 0 ? JSON.stringify(selectedImages) : null;
          comment.syncStatus = isConnected ? 'pending' : 'synced';
          comment.syncError = null;
          comment.syncedAt = null;
          comment.createdAt = new Date();
          comment.updatedAt = new Date();
        });
      });

      // Send via socket if online
      if (isConnected) {
        socketService.sendComment({
          workOrderId,
          content: newComment.trim(),
          attachments: selectedImages.map((uri) => ({
            id: Date.now().toString(),
            type: 'image',
            url: uri,
            name: 'image.jpg',
          })),
        });
      }

      setNewComment('');
      setSelectedImages([]);

      // Scroll to bottom
      flatListRef.current?.scrollToEnd({ animated: true });
    } catch (error) {
      console.error('Failed to send comment:', error);
    } finally {
      setIsSending(false);
    }
  };

  const handlePickImage = async () => {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== 'granted') return;

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      allowsMultipleSelection: true,
      quality: 0.8,
    });

    if (!result.canceled) {
      setSelectedImages((prev) => [
        ...prev,
        ...result.assets.map((asset) => asset.uri),
      ]);
    }
  };

  const handleRemoveImage = (uri: string) => {
    setSelectedImages((prev) => prev.filter((u) => u !== uri));
  };

  const renderComment = useCallback(
    ({ item }: { item: Comment }) => {
      const isMine = item.userId === user?.id;
      const attachments = item.attachments;

      return (
        <Surface
          style={[
            styles.commentBubble,
            isMine
              ? [styles.myComment, { backgroundColor: theme.colors.primary }]
              : [styles.otherComment, { backgroundColor: theme.colors.surface }],
          ]}
        >
          {!isMine && (
            <Text style={[styles.commentAuthor, { color: theme.colors.primary }]}>
              {item.userName}
            </Text>
          )}
          <Text style={[styles.commentText, isMine && styles.myCommentText]}>
            {item.content}
          </Text>
          {attachments.length > 0 && (
            <View style={styles.attachmentsContainer}>
              {attachments.map((att, index) => (
                <Image
                  key={index}
                  source={{ uri: att.url }}
                  style={styles.attachmentImage}
                  resizeMode="cover"
                />
              ))}
            </View>
          )}
          <Text style={[styles.commentTime, isMine && styles.myCommentText]}>
            {item.formattedTime}
            {item.isPending && ' • '}
            {item.isPending && (
              <ActivityIndicator size={10} color={isMine ? '#fff' : theme.colors.primary} />
            )}
          </Text>
        </Surface>
      );
    },
    [user?.id, theme]
  );

  if (!visible) return null;

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      style={styles.container}
    >
      <View style={styles.header}>
        <Text variant="titleMedium">{t('workOrder.comments')}</Text>
        <IconButton icon="close" size={20} onPress={onDismiss} />
      </View>

      <FlatList
        ref={flatListRef}
        data={comments}
        renderItem={renderComment}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.list}
        inverted={false}
        ListFooterComponent={() =>
          typingUsers.length > 0 ? (
            <View style={styles.typingContainer}>
              <ActivityIndicator size="small" />
              <Text style={styles.typingText}>
                {typingUsers.map((u) => u.userName).join(', ')} {t('comments.typing')}
              </Text>
            </View>
          ) : null
        }
      />

      {selectedImages.length > 0 && (
        <View style={styles.selectedImages}>
          {selectedImages.map((uri, index) => (
            <View key={index} style={styles.selectedImageContainer}>
              <Image source={{ uri }} style={styles.selectedImage} />
              <IconButton
                icon="close-circle"
                size={20}
                style={styles.removeImageButton}
                onPress={() => handleRemoveImage(uri)}
              />
            </View>
          ))}
        </View>
      )}

      <View style={styles.inputContainer}>
        <IconButton icon="image" size={24} onPress={handlePickImage} />
        <TextInput
          value={newComment}
          onChangeText={(text) => {
            setNewComment(text);
            handleSendTyping();
          }}
          placeholder={t('comments.placeholder')}
          style={styles.input}
          multiline
          maxLength={1000}
          disabled={isSending}
        />
        <IconButton
          icon="send"
          size={24}
          onPress={handleSendComment}
          disabled={!newComment.trim() && selectedImages.length === 0}
          loading={isSending}
        />
      </View>
    </KeyboardAvoidingView>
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
  list: {
    padding: 16,
    gap: 12,
  },
  commentBubble: {
    padding: 12,
    borderRadius: 16,
    maxWidth: '80%',
  },
  myComment: {
    alignSelf: 'flex-end',
    borderBottomRightRadius: 4,
  },
  otherComment: {
    alignSelf: 'flex-start',
    borderBottomLeftRadius: 4,
  },
  commentAuthor: {
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 4,
  },
  commentText: {
    fontSize: 14,
    lineHeight: 20,
  },
  myCommentText: {
    color: '#fff',
  },
  commentTime: {
    fontSize: 10,
    opacity: 0.7,
    marginTop: 4,
    alignSelf: 'flex-end',
  },
  attachmentsContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 8,
  },
  attachmentImage: {
    width: 100,
    height: 100,
    borderRadius: 8,
  },
  typingContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 8,
  },
  typingText: {
    fontSize: 12,
    opacity: 0.6,
    fontStyle: 'italic',
  },
  selectedImages: {
    flexDirection: 'row',
    padding: 8,
    gap: 8,
    borderTopWidth: 1,
    borderTopColor: '#e5e7eb',
  },
  selectedImageContainer: {
    position: 'relative',
  },
  selectedImage: {
    width: 60,
    height: 60,
    borderRadius: 8,
  },
  removeImageButton: {
    position: 'absolute',
    top: -8,
    right: -8,
    backgroundColor: '#fff',
  },
  inputContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: '#e5e7eb',
  },
  input: {
    flex: 1,
    maxHeight: 100,
    backgroundColor: 'transparent',
  },
});

const enhance = withObservables(['workOrderId'], ({ workOrderId }: { workOrderId: string }) => ({
  comments: database
    .get<Comment>('comments')
    .query(Q.where('work_order_id', workOrderId), Q.sortBy('created_at', Q.desc))
    .observe(),
}));

const CommentPanel = enhance(CommentPanelComponent);

export default CommentPanel;
