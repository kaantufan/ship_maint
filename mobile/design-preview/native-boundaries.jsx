import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
function NativeBoundary({ onCancel }) {
  const { t } = useTranslation();
  return <View><Text>Native capture requires the device app. This preview does not create evidence.</Text><Pressable onPress={onCancel}><Text>{t('actions.cancel')}</Text></Pressable></View>;
}
export const EvidenceCamera = NativeBoundary;
export const EvidenceSignature = NativeBoundary;
