# Mobile Task 7 CI evidence

## Scope

Commit `87bffae` adds the mobile package to the root command surface and makes
the lockfile-cached Expo quality job a dependency of the repository build job.
The job installs `shared/` and `mobile/` independently because the repository
does not use npm workspaces.

Mandatory pull-request gates now cover:

- TypeScript and ESLint for `mobile/`.
- Unit, offline-kernel, component, runtime-contract, locale, RTL, and native
  configuration contracts exposed by the mobile package.
- Expo Doctor `1.20.1` and public Expo config evaluation.
- A production-dependency audit that fails at HIGH or CRITICAL severity.
- A reproducible CycloneDX 1.6 SBOM generated from `mobile/package-lock.json`
  with `@cyclonedx/cyclonedx-npm@6.0.0` and retained against the immutable CI
  commit SHA.

## Fresh local evidence

- `npm run build:mobile:contracts`: PASS.
- `npm run quality:mobile`: PASS at `419f5b6` with 2 unit, 100 kernel, 25
  component, and 33 contract tests.
- `npx --yes @cyclonedx/cyclonedx-npm@6.0.0 --package-lock-only
  --output-reproducible ... mobile`: PASS; CycloneDX 1.6, 134 components.
- CI YAML parsed successfully; `git diff --check` passed.
- `npm audit --prefix mobile --omit=dev`: zero HIGH/CRITICAL and 11 MODERATE
  transitive advisories in the Expo toolchain dependency graph.

The stock `npm sbom --prefix mobile` command was deliberately not used: npm
reports `ESBOMPROBLEMS` for the local `file:../shared` dependency because its
independent dependency graph is not hoisted into `mobile/node_modules`. The
pinned CycloneDX generator resolves the lockfile without suppressing that npm
error or inventing components.

## Explicitly outside this evidence

This is source/contract CI evidence only. It does not prove an EAS build, a
signed AAB or IPA, Apple privacy-report acceptance, Google Data Safety review,
physical-device behavior, production push delivery, or store submission.
Those gates require separate credentials, accounts, devices, and release
approval.
