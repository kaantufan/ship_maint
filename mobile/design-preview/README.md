# Neryth presentation preview

Run `npm run preview:design` from `mobile/`, then open the loopback URL printed by Vite. `/` opens the work home (date header, summary tiles, grouped list with an overdue row and a draft with progress, all synthetic and dated relative to now); `/?screen=guided` opens the step runner on step 3 of 6; `/?screen=signin` opens sign-in. `?lang=en` or any supported locale changes the UI language. `npm run build:design-preview` builds a local review artifact.

This review harness renders the actual React Native AppScaffold, OperationalContext, AssignedWorkList, WorkExecutionRunner, MobileSignIn, NavigationTab, design tokens and locale resources through React Native Web. It uses the exact bundled brand PNG and Ionicons font/glyph map. It is outside Expo Router and the production source entry graph.

## Boundaries

- All work/principal/facility examples are synthetic. Draft changes exist only in preview memory and reset on reload.
- Sign-in always rejects locally. No credentials, production API, secure storage, SQLite, sync, camera, signature or real evidence generation are connected.
- Only the assigned-work journey is interactive. Other tab icons are presentation samples, explicitly disabled; their production routes remain in Expo Router.
- Native capture buttons explain that the device app is required. They never create a fake successful evidence record.
- The browser has zero system-bar insets. Native safe area, keyboard, biometric, screen protection, VoiceOver/TalkBack and OS text scaling require device evidence.
- Preview-only adapters are resolved by this Vite config, never Metro. The production bundle guard rejects the preview runtime/font markers.

The preview is design evidence, not an installable native package or a release attestation. Do not deploy this harness as the product.
