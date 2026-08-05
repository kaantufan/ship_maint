# Signed Artifact and Immutable Commit Attestation

Status: **IMPLEMENTATION CONTRACT — NO ARTIFACT ATTESTED IN THIS TASK**

## Release claim

A store candidate is identifiable only by the tuple:

`platform + version/build + artifact SHA-256 + immutable Git commit + SBOM SHA-256 + signed provenance verification`

A filename, successful local build, CI badge, or store upload ID is not provenance. An `UNSIGNED_DRAFT` record is inventory only and must never unlock upload or rollout.

## Required pipeline

1. Build from a protected, immutable 40-character commit in a clean, ephemeral runner.
2. Resolve dependencies from committed lockfiles; do not update lockfiles inside the release job.
3. Generate a CycloneDX SBOM and run high/critical dependency and secret gates.
4. Reconcile the expected and generated native privacy manifests; any diff blocks release.
5. Produce the `.ipa` or `.aab` using protected signing credentials.
6. Compute the artifact digest before any upload.
7. Generate a GitHub artifact attestation for the exact subject path using a workflow with `id-token: write` and `attestations: write`. Pin actions to reviewed commit SHAs.
8. Download/retain the verification proof and run `gh attestation verify <artifact> --repo KaanTufan/ship_maint` in a separate release-verification job or trusted operator workstation.
9. Generate the release record with `scripts/mobile-security/create-artifact-attestation.sh`. Pass a proof file only after step 8 succeeds; the helper records the proof digest but does not forge or infer signature validity.
10. Run `validate-artifact-attestation.mjs` and independently compare the store-uploaded artifact digest with the record.

## Fail-closed properties

- A dirty worktree produces `recordState: UNSIGNED_DRAFT`.
- Missing artifact, lockfile, SBOM, privacy manifest, metadata, commit, build identity, workflow identity, or run ID is fatal.
- A proof file is required for `VERIFIED_SIGNED_ATTESTATION`; merely naming GitHub as provider is insufficient.
- The verification proof must name the expected repository/workflow/subject digest; review it before recording its SHA-256.
- Attestation does not prove the application is secure, private, or operationally ready. It proves who/what built a byte-identical subject under the attested workflow claim.

## Example commands

Unsigned local inventory (never upload-authorizing):

```bash
scripts/mobile-security/create-artifact-attestation.sh \
  --artifact /secure/build/Neryth.ipa \
  --platform ios --version 1.0.0 --build-number 1 \
  --builder-id local-security-review --workflow local-inventory --run-id local-20260805 \
  --sbom /secure/build/mobile.cdx.json \
  --output /secure/build/Neryth.attestation-record.json
```

After independent GitHub verification has produced `/secure/proof/verification.json`:

```bash
scripts/mobile-security/create-artifact-attestation.sh \
  --artifact /secure/build/Neryth.aab \
  --platform android --version 1.0.0 --build-number 1 \
  --builder-id github-actions --workflow mobile-release --run-id 123456789 \
  --sbom /secure/build/mobile.cdx.json \
  --verified-proof /secure/proof/verification.json \
  --output /secure/build/Neryth.attestation-record.json
node scripts/mobile-security/validate-artifact-attestation.mjs \
  /secure/build/Neryth.attestation-record.json /secure/build/Neryth.aab
```

## Retention

Retain the artifact, SBOM, attestation bundle, verification proof, release record, store processing receipt, privacy snapshots, and rollback decision record under immutable retention for the legal/security-approved period. Never commit signing keys, refresh tokens, `.p8` files, keystores, store service-account JSON, demo credentials, or attestation OIDC material.

## Official references

- [GitHub artifact attestations](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations)
- [CycloneDX specification overview](https://cyclonedx.org/specification/overview/)
- [SLSA v1.1 terminology](https://slsa.dev/spec/v1.1/terminology)
