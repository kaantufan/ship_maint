# Neryth Mobile

Expo SDK 57 development-build foundation for the Neryth CMMS field application.

## Current boundary

This package provides the store configuration, Expo Router shell, responsive design tokens, 11-locale foundation, accessibility primitives, and truthful UI-state fixtures. Authentication, backend connectivity, durable synchronization, and the SQLCipher offline vault are deliberately reserved for later implementation tasks. The presence of the SQLCipher CNG plugin is native build configuration, not a claim that the offline engine exists.

## Runtime

- Node.js 22.13 or newer
- Expo SDK 57, React Native 0.86, React 19.2
- Development Build / CNG only; Expo Go is not validation evidence
- iOS 16.4 or newer
- Android API 29 or newer, target/compile API 36

## Commands

```bash
npm ci
npm run typecheck
npm run lint
npm test
npm run test:contract
npx expo-doctor
npx expo config --type public
npx expo prebuild --clean --no-install
```

The prebuild command creates `ios/` and `android/` only for native configuration inspection. Those generated directories are ignored and must not be committed.

## Development build

```bash
npm start
npm run ios
npm run android
```

`npm start` targets an installed development client. Store credentials, EAS project IDs, API secrets, and signing material do not belong in the repository.
