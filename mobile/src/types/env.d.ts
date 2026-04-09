declare module '@env' {
  export const EXPO_PUBLIC_API_URL: string;
  export const EXPO_PUBLIC_SOCKET_URL: string;
  export const EXPO_PUBLIC_WEB_URL: string;
  export const EXPO_PUBLIC_ENV: string;
  export const EXPO_PUBLIC_ENABLE_BIOMETRIC: string;
  export const EXPO_PUBLIC_ENABLE_OFFLINE_SYNC: string;
  export const EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS: string;
  export const EXPO_PUBLIC_SYNC_INTERVAL: string;
  export const EXPO_PUBLIC_MAX_RETRY_ATTEMPTS: string;
}

declare module '*.png' {
  const value: import('react-native').ImageSourcePropType;
  export default value;
}

declare module '*.jpg' {
  const value: import('react-native').ImageSourcePropType;
  export default value;
}

declare module '*.jpeg' {
  const value: import('react-native').ImageSourcePropType;
  export default value;
}

declare module '*.svg' {
  import React from 'react';
  import { SvgProps } from 'react-native-svg';
  const content: React.FC<SvgProps>;
  export default content;
}
