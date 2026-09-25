# Disposable public iOS startup probe

## Goal and rejected hypothesis

Isolate embedded startup at normal and large text before spending time on authenticated scenarios. An initial hypothesis blamed the default most-recent launch mode. Direct inspection of installed `expo-dev-launcher/ios/EXDevLauncherController.m:223-230` disproved its relevance here: when `main.jsbundle` exists the controller enters the launcher and returns before reading that preference. `DevLauncherViewController.swift:8-11` builds its UI, and `DevLauncherViewModel.swift:101-105` does not autoload the embedded bundle. The experimental plist override was removed before any native run or commit. No application configuration, dependency, or generated-plist modification remains.

Installed Maestro2.8.0 bytecode also confirms selector-plus-point taps are element-relative, while `centerElement` can return once a target is near center without exact repositioning. Neither static fact alone proves the intermittent native touch failure's cause.

## Bounded experiment

Before loading fixture credentials, a mandatory public probe cold-launches the owned app twice at standard `large` text and twice at the maximum accessibility size. Each launch must show and activate the embedded-bundle control and reach the normal, blank production sign-in screen. It never enters credentials, follows an external project URL, or clears Keychain/app state. Both attempts must pass; a failure stops the run, not a retry. The exact standard size is restored and read back before the normal ten scenarios. Only fixed outcome metadata and safe hierarchy categories are retained in `ios-startup-probe.redacted.log`; probe success alone is not native acceptance.

The two credential-free Maestro probe summaries are also retained through normal redaction as `ios-startup-large.redacted.log` and `ios-startup-accessibility.redacted.log`. Raw command/hierarchy debug files remain private and are removed with the owned run root. Exact public launcher labels may emit fixed category names, never arbitrary UI text.

## Validation

The new source contract first failed because the runner did not execute the probe. The public-label projection test first failed with an empty state array. Tests then require the four real startup transitions, explicit font readbacks/restoration, unchanged credential boundaries, strict JUnit interpretation, and no arbitrary text emission. Native execution remains the decisive next step; source-test success is not startup reliability evidence.
