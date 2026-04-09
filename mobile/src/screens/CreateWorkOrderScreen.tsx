import React, { useState } from 'react';
import {
  View,
  StyleSheet,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import {
  Text,
  TextInput,
  Button,
  Menu,
  useTheme,
  HelperText,
  Appbar,
  ActivityIndicator,
} from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation, useRoute, RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useTranslation } from 'react-i18next';

import { database } from '@database/schema';
import { WorkOrder } from '@database/models/WorkOrder';
import { useAuthStore } from '@store/authStore';
import type { AppStackParamList } from '@navigation/AppNavigator';

type NavigationProp = NativeStackNavigationProp<AppStackParamList, 'CreateWorkOrder'>;
type RoutePropType = RouteProp<AppStackParamList, 'CreateWorkOrder'>;

const CreateWorkOrderScreen: React.FC = () => {
  const theme = useTheme();
  const { t } = useTranslation();
  const navigation = useNavigation<NavigationProp>();
  const route = useRoute<RoutePropType>();
  const { user } = useAuthStore();

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'>('MEDIUM');
  const [facilityId, setFacilityId] = useState(route.params?.facilityId || user?.facilityIds[0] || '');
  const [priorityMenuVisible, setPriorityMenuVisible] = useState(false);
  const [facilityMenuVisible, setFacilityMenuVisible] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const validate = (): boolean => {
    const newErrors: Record<string, string> = {};

    if (!title.trim()) {
      newErrors.title = t('validation.titleRequired');
    }
    if (!facilityId) {
      newErrors.facility = t('validation.facilityRequired');
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async () => {
    if (!validate()) return;

    setIsSubmitting(true);

    try {
      await database.write(async () => {
        await database.get<WorkOrder>('work_orders').create((wo) => {
          (wo as unknown as Record<string, string>).workOrderNumber = `WO-${Date.now()}`;
          wo.title = title.trim();
          wo.description = description.trim() || null;
          wo.status = 'OPEN';
          (wo as unknown as Record<string, string>).priority = priority;
          wo.facilityId = facilityId;
          wo.assignedToId = user?.id || null;
          wo.syncStatus = 'pending';
          wo.syncError = null;
          wo.syncedAt = null;
          wo.retryCount = 0;
          wo.createdAt = new Date();
          wo.updatedAt = new Date();
        });
      });

      navigation.goBack();
    } catch (error) {
      setErrors({ submit: error instanceof Error ? error.message : 'Failed to create work order' });
    } finally {
      setIsSubmitting(false);
    }
  };

  const priorityOptions: Array<{ value: WorkOrder['priority']; label: string }> = [
    { value: 'LOW', label: t('workOrders.priority.LOW') },
    { value: 'MEDIUM', label: t('workOrders.priority.MEDIUM') },
    { value: 'HIGH', label: t('workOrders.priority.HIGH') },
    { value: 'CRITICAL', label: t('workOrders.priority.CRITICAL') },
  ];

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <Appbar.Header>
        <Appbar.BackAction onPress={() => navigation.goBack()} />
        <Appbar.Content title={t('workOrders.create')} />
        <Appbar.Action icon="check" onPress={handleSubmit} disabled={isSubmitting} />
      </Appbar.Header>

      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.keyboardView}
      >
        <ScrollView contentContainerStyle={styles.content}>
          <TextInput
            label={t('workOrder.title')}
            value={title}
            onChangeText={setTitle}
            style={styles.input}
            error={!!errors.title}
            disabled={isSubmitting}
          />
          {errors.title && <HelperText type="error">{errors.title}</HelperText>}

          <TextInput
            label={t('workOrder.description')}
            value={description}
            onChangeText={setDescription}
            multiline
            numberOfLines={4}
            style={styles.input}
            disabled={isSubmitting}
          />

          <Menu
            visible={priorityMenuVisible}
            onDismiss={() => setPriorityMenuVisible(false)}
            anchor={
              <TextInput
                label={t('workOrder.priority')}
                value={priorityOptions.find((p) => p.value === priority)?.label}
                right={<TextInput.Icon icon="chevron-down" />}
                onFocus={() => setPriorityMenuVisible(true)}
                showSoftInputOnFocus={false}
                style={styles.input}
                disabled={isSubmitting}
              />
            }
          >
            {priorityOptions.map((option) => (
              <Menu.Item
                key={option.value}
                title={option.label}
                leadingIcon={priority === option.value ? 'check' : undefined}
                onPress={() => {
                  setPriority(option.value);
                  setPriorityMenuVisible(false);
                }}
              />
            ))}
          </Menu>

          {user?.facilityIds.length > 1 && (
            <Menu
              visible={facilityMenuVisible}
              onDismiss={() => setFacilityMenuVisible(false)}
              anchor={
                <TextInput
                  label={t('workOrder.facility')}
                  value={facilityId}
                  right={<TextInput.Icon icon="chevron-down" />}
                  onFocus={() => setFacilityMenuVisible(true)}
                  showSoftInputOnFocus={false}
                  style={styles.input}
                  error={!!errors.facility}
                  disabled={isSubmitting}
                />
              }
            >
              {user.facilityIds.map((id) => (
                <Menu.Item
                  key={id}
                  title={id}
                  leadingIcon={facilityId === id ? 'check' : undefined}
                  onPress={() => {
                    setFacilityId(id);
                    setFacilityMenuVisible(false);
                  }}
                />
              ))}
            </Menu>
          )}
          {errors.facility && <HelperText type="error">{errors.facility}</HelperText>}

          {errors.submit && (
            <HelperText type="error" visible={!!errors.submit}>
              {errors.submit}
            </HelperText>
          )}

          <Button
            mode="contained"
            onPress={handleSubmit}
            loading={isSubmitting}
            disabled={isSubmitting}
            style={styles.submitButton}
            contentStyle={styles.buttonContent}
          >
            {isSubmitting ? (
              <ActivityIndicator size="small" color="#fff" />
            ) : (
              t('common.create')
            )}
          </Button>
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
  content: {
    padding: 16,
    gap: 8,
  },
  input: {
    backgroundColor: 'transparent',
  },
  submitButton: {
    marginTop: 16,
  },
  buttonContent: {
    height: 48,
  },
});

export default CreateWorkOrderScreen;
