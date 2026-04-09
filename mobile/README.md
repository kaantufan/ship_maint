# Neryth Mobile

React Native mobile app for Neryth CMMS - Maintenance Management System

## Features

- **Authentication**: Email/password login with JWT tokens and biometric authentication support
- **Work Order Management**: View, create, and update work orders with offline support
- **Real-time Messaging**: Socket.io integration for live comments and notifications
- **QR Code Scanner**: Scan equipment QR codes for quick access
- **Photo Capture**: Take photos and attach to work orders
- **Offline Support**: Full offline functionality with WatermelonDB
- **Push Notifications**: FCM integration for work order updates
- **Multi-language**: Turkish and English support

## Tech Stack

- Expo SDK 50+
- React Navigation 6
- WatermelonDB (offline-first database)
- Socket.io-client
- Axios with interceptors
- Zustand (state management)
- React Native Paper (UI components)
- expo-camera (QR/photo)
- expo-notifications (push notifications)

## Getting Started

### Prerequisites

- Node.js 18+
- npm or yarn
- Expo CLI
- iOS Simulator (macOS) or Android Emulator

### Installation

```bash
# Navigate to mobile directory
cd mobile

# Install dependencies
npm install

# Start development server
npm start
```

### Environment Setup

Copy `.env.example` to `.env` and configure:

```bash
EXPO_PUBLIC_API_URL=https://api.neryth.app/api/v1
EXPO_PUBLIC_SOCKET_URL=https://api.neryth.app
EXPO_PUBLIC_WEB_URL=https://app.neryth.app
```

### Running on Device

```bash
# iOS
npm run ios

# Android
npm run android
```

## Building for Production

### Using EAS Build

```bash
# Preview build
npm run build:preview

# Production build
npm run build:android
npm run build:ios
```

## Project Structure

```
src/
├── screens/           # Screen components
├── components/        # Reusable components
├── services/          # API, auth, socket, sync
├── database/          # WatermelonDB schema and models
├── navigation/        # Navigation configuration
├── hooks/             # Custom React hooks
├── store/             # Zustand stores
├── utils/             # Utilities and constants
└── i18n/              # Translations
```

## Offline Support

The app uses WatermelonDB for offline-first architecture:

- All changes are stored locally first
- Background sync when online
- Conflict resolution with last-write-wins strategy
- Visual indicators for pending changes

## Contributing

1. Follow the existing code style
2. Write tests for new features
3. Update documentation as needed
4. Ensure TypeScript types are correct

## License

Proprietary - Neryth CMMS
