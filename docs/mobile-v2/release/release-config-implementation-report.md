# Release configuration implementation report

## Scope

Implemented the bounded Mobile V2 production-build commissioning gate from Task 2. No production, EAS, Firebase, signing, store or live-user operation was performed.

## Changes

- Added `mobile/scripts/verify-release-config.cjs`: validates only actual EAS `production` and `production-apk` profiles; returns sorted redacted error codes without echoing configuration values.
- Added `mobile/app.config.js`: preserves the complete static Expo config and conditionally injects only supplied EAS project and Android Firebase file fields after production validation.
- Updated `mobile/eas.json`: made the AAB profile explicitly production/non-dev-client and added the inherited internal production APK profile.
- Updated `mobile/package.json`: added a standalone verification command and placed it before the existing EAS pre-install asset check.
- Updated `mobile/.env.example`: documented placeholder EAS project UUID and protected Android provider-file inputs; the provider path stays empty for provider-free local development.
- Added behavioral contract coverage for profile inheritance, URL boundaries, redaction, flags, UUID, Firebase structure/package matching, platform selection and provider-free local development/export behavior.
- Added the store commissioning status and external-gate register.

## Design decisions

- Production enforcement keys off `EAS_BUILD_PROFILE`, so `NODE_ENV=production` source/export tests keep their intentional offline E2E-boundary behavior.
- API configuration accepts only an HTTPS origin. The public privacy URL may include a path, but neither URL may include credentials, query strings, fragments, local/reserved hosts or IP literals.
- Android provider validation checks only file existence/JSON shape/package binding. Real credentials, Firebase registration and delivery remain external evidence.
- Validation failures expose stable codes only. They do not include raw URLs, file paths, UUID inputs or provider JSON values.
- Missing inherited profiles use constant error codes, including when an unknown parent contains private text or line breaks. Profile lookup ignores inherited JavaScript object properties.
- Reserved `.example`, `.test`, `home.arpa`, and the `example.com`, `example.net`, and `example.org` namespaces are rejected for both API and privacy URLs, including subdomains and trailing-dot forms.

## EAS configuration lifecycle

Expo documents that built-in values such as `EAS_BUILD`, `EAS_BUILD_PLATFORM`, and `EAS_BUILD_PROFILE` are supplied on build runners and are unavailable during local `app.config.js` evaluation. Secret variables are also unavailable during EAS CLI build-configuration resolution: [Using environment variables in EAS](https://docs.expo.dev/eas/environment-variables/usage/).

Dynamic configuration therefore defers worker-only platform and Firebase-file requirements when `EAS_BUILD` is absent. If a production profile is manually selected locally, the public URL, UUID, profile and forbidden-flag checks still run. On an EAS production runner, dynamic configuration performs the complete validation. The standalone CLI used by the pre-install hook always defaults to complete validation, independent of `EAS_BUILD`; local-config deferral cannot bypass that hook.

The Firebase input is a secret file variable materialized as a runner path, as described in [Create and manage environment variables in EAS](https://docs.expo.dev/eas/environment-variables/manage/). The existing pre-install hook remains before dependency installation/native generation: [Build lifecycle hooks](https://docs.expo.dev/build-reference/npm-hooks/). This lifecycle check used official documentation and offline Expo configuration evaluation; it did not submit an EAS job or read real provider secrets.

## Verification

The requested versioned runtime exists at `/opt/neryth/owner-mac-recovery/toolchains/v1/bin/node` and reports Node `v22.13.1`; the requested filename ending in `node22.13.1` is absent.

- Current correction: `node --test mobile/tests/contracts/release-config.test.cjs`: PASS, 17/17. Coverage includes reserved hosts, unknown/newline parent redaction, sample development configuration, missing local worker inputs, complete worker validation, and strict CLI enforcement with `EAS_BUILD` absent/false/true.
- Current correction: ESLint on `app.config.js`, `scripts/verify-release-config.cjs`, and `tests/contracts/release-config.test.cjs`: PASS with zero warnings.
- Current correction: the installed Expo CLI `config --type public --json` succeeded offline for initial local configuration and a manually selected production profile without worker platform/provider inputs. The package ID and supplied project UUID were preserved; no Firebase file path was injected.
- Previous implementation snapshot: full mobile contracts 159/159, mobile typecheck and full mobile lint passed. These historical results do not replace the coordinator's final checks after all parallel changes.

## Remaining gates

Native generation/build, signing continuity, Firebase/APNs provisioning, physical-device validation, store disclosure review, signed-artifact inspection and publication approval remain NO-GO external gates.
