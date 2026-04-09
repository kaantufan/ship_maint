import { Platform } from 'react-native';
import * as Device from 'expo-device';

// API URLs
export const API_URL = process.env.EXPO_PUBLIC_API_URL || 'https://api.neryth.app/api/v1';
export const SOCKET_URL = process.env.EXPO_PUBLIC_SOCKET_URL || 'https://api.neryth.app';
export const WEB_URL = process.env.EXPO_PUBLIC_WEB_URL || 'https://app.neryth.app';

// Environment
export const IS_DEV = process.env.EXPO_PUBLIC_ENV === 'development';
export const IS_PROD = !IS_DEV;

// Feature Flags
export const ENABLE_BIOMETRIC = process.env.EXPO_PUBLIC_ENABLE_BIOMETRIC === 'true';
export const ENABLE_OFFLINE_SYNC = process.env.EXPO_PUBLIC_ENABLE_OFFLINE_SYNC !== 'false';
export const ENABLE_PUSH_NOTIFICATIONS = process.env.EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS !== 'false';

// Sync Configuration
export const SYNC_INTERVAL = parseInt(process.env.EXPO_PUBLIC_SYNC_INTERVAL || '30000', 10);
export const MAX_RETRY_ATTEMPTS = parseInt(process.env.EXPO_PUBLIC_MAX_RETRY_ATTEMPTS || '5', 10);

// Pagination
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

// Timeouts
export const API_TIMEOUT = 30000;
export const SOCKET_TIMEOUT = 20000;

// Cache
export const CACHE_DURATION = 5 * 60 * 1000; // 5 minutes

// Date/Time Formats
export const DATE_FORMAT = 'DD.MM.YYYY';
export const DATETIME_FORMAT = 'DD.MM.YYYY HH:mm';
export const TIME_FORMAT = 'HH:mm';

// Device Info
export const getDeviceInfo = () => ({
  platform: Platform.OS,
  version: Platform.Version,
  brand: Device.brand,
  modelName: Device.modelName,
  deviceType: Device.deviceType,
});

// Work Order Status Config
export const WORK_ORDER_STATUS = {
  OPEN: { label: 'Açık', color: '#3b82f6', icon: 'circle' },
  IN_PROGRESS: { label: 'Devam Ediyor', color: '#8b5cf6', icon: 'progress-clock' },
  ON_HOLD: { label: 'Beklemede', color: '#f59e0b', icon: 'pause-circle' },
  COMPLETED: { label: 'Tamamlandı', color: '#22c55e', icon: 'check-circle' },
  CANCELLED: { label: 'İptal Edildi', color: '#6b7280', icon: 'close-circle' },
} as const;

// Priority Config
export const PRIORITY_CONFIG = {
  LOW: { label: 'Düşük', color: '#22c55e' },
  MEDIUM: { label: 'Orta', color: '#eab308' },
  HIGH: { label: 'Yüksek', color: '#f97316' },
  CRITICAL: { label: 'Kritik', color: '#ef4444' },
} as const;

// Error Messages
export const ERROR_MESSAGES = {
  NETWORK_ERROR: 'İnternet bağlantınızı kontrol edin.',
  SESSION_EXPIRED: 'Oturumunuz sona erdi. Lütfen tekrar giriş yapın.',
  ACCESS_DENIED: 'Bu işlem için yetkiniz bulunmamaktadır.',
  NOT_FOUND: 'İstenen kaynak bulunamadı.',
  VALIDATION_ERROR: 'Lütfen bilgilerinizi kontrol edin.',
  RATE_LIMIT: 'Çok fazla istek gönderildi. Lütfen bekleyin.',
  UNKNOWN_ERROR: 'Bir hata oluştu. Lütfen tekrar deneyin.',
  OFFLINE_ERROR: 'Çevrimdışı modda bu işlem yapılamaz.',
  SYNC_ERROR: 'Senkronizasyon hatası. Lütfen tekrar deneyin.',
};

// Storage Keys
export const STORAGE_KEYS = {
  TOKEN: 'access_token',
  REFRESH_TOKEN: 'refresh_token',
  USER: 'user_data',
  BIOMETRIC_ENABLED: 'biometric_enabled',
  LAST_SYNC: 'last_sync_at',
  SETTINGS: 'app_settings',
};

// Animation Constants
export const ANIMATION = {
  DURATION_FAST: 150,
  DURATION_NORMAL: 300,
  DURATION_SLOW: 500,
  EASING: 'ease-in-out',
};

// QR Code Prefix
export const QR_PREFIX = 'neryth://';
