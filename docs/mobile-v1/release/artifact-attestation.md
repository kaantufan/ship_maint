# Signed Artifact and Immutable Commit Attestation

Status: **IMPLEMENTATION CONTRACT — NO ARTIFACT ATTESTED IN THIS TASK**

## Release claim

A store candidate is cryptographically identified only by:

`artifact SHA-256 + immutable Git commit + SBOM SHA-256 + artifact/SBOM signed provenance verification`

`platform`, `version`, `buildNumber`, `builderId`, `workflow` and `runId` remain explicit `UNVERIFIED_LABELS` until a commissioned IPA/AAB metadata extractor and GitHub statement mapping compare them to the signed binary and workflow evidence. They are useful inventory, but they do not authorize rollout.

A filename, successful local build, CI badge, or store upload ID is not provenance. An `UNSIGNED_DRAFT` record is inventory only and must never unlock upload or rollout.

## Required pipeline

1. Build from a protected, immutable 40-character commit in a clean, ephemeral runner.
2. Resolve dependencies from the committed root, shared and mobile lockfiles; do not update lockfiles inside the release job.
3. Generate a CycloneDX SBOM and run high/critical dependency and secret gates.
4. Reconcile the expected and generated native privacy manifests; any diff blocks release.
5. Produce the `.ipa` or `.aab` using protected signing credentials.
6. Compute the artifact digest before any upload.
7. Generate GitHub artifact attestations for both the exact signed app subject and the exact CycloneDX SBOM using a workflow with `id-token: write` and `attestations: write`. Pin actions to reviewed commit SHAs.
8. In a separate trusted release-verification job, run the record generator in verified mode. It snapshots artifact/SBOM bytes, invokes `gh attestation verify` for both subjects with the exact repository, signer workflow, source ref, current commit digest, SLSA provenance predicate and self-hosted-runner denial, and rejects pre/post verification byte drift. It never trusts a caller-supplied proof file.
9. Retain the generated GitHub verification output and release record. A later validation invokes `gh attestation verify` again with the policy embedded in the record and refuses a verified claim when GitHub CLI, credentials, network or a matching attestation is unavailable.
10. Independently compare the store-uploaded artifact digest with the record before rollout.

## Fail-closed properties

- A normal or dirty local run can produce only `recordState: UNSIGNED_DRAFT`; verified mode rejects any tracked or unignored change, including untracked source, instead of silently downgrading.
- Missing artifact, any of the three lockfiles, SBOM, privacy manifest, metadata, commit, build label, workflow label, or run ID is fatal.
- `--verified-proof` and other caller-supplied proof shortcuts are rejected. `VERIFIED_SIGNED_ATTESTATION` is reachable only after the helper's own cryptographic GitHub verification succeeds.
- Verification binds the exact artifact and SBOM SHA-256 values, repository, immutable commit, source ref, exact signer workflow, SLSA provenance-v1 predicate and hosted-runner policy. Tracked input digests must also match that commit.
- Repo inputs are recorded with repository-relative paths; SBOM and proof use paths relative to the retained record directory. Absolute ephemeral runner paths and parent-directory escapes fail closed.
- The expected privacy manifest is bound to the attested commit. The ignored CNG-generated native manifest is a separate generated input: verified generation and independent validation both rerun the canonical privacy-diff gate before accepting its digest. Signed-archive manifest reconciliation remains an external store gate.
- Verified output/proof paths must be new non-symlink paths. Artifact/SBOM are copied to read-only temporary snapshots; pre/snapshot/post hashes must remain identical, and the generated record immediately passes the independent live validator.
- The offline validator never treats a proof digest as signature verification. Verified records require a second live `gh attestation verify` pass.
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

Verified release record (runs GitHub verification itself and writes its result):

```bash
scripts/mobile-security/create-artifact-attestation.sh \
  --artifact /secure/build/Neryth.aab \
  --platform android --version 1.0.0 --build-number 1 \
  --builder-id github-actions --workflow mobile-release --run-id 123456789 \
  --sbom /secure/build/mobile.cdx.json \
  --verify-repo KaanTufan/ship_maint \
  --signer-workflow KaanTufan/ship_maint/.github/workflows/mobile-release.yml \
  --source-ref refs/heads/codex/mobile-app-v1 \
  --proof-output /secure/build/proof/verification.json \
  --output /secure/build/Neryth.attestation-record.json
node scripts/mobile-security/validate-artifact-attestation.mjs \
  /secure/build/Neryth.attestation-record.json /secure/build/Neryth.aab \
  --verify-repo KaanTufan/ship_maint \
  --signer-workflow KaanTufan/ship_maint/.github/workflows/mobile-release.yml \
  --source-ref refs/heads/codex/mobile-app-v1
```

## Retention

Retain the artifact, SBOM, attestation bundle, verification proof, release record, store processing receipt, privacy snapshots, and rollback decision record under immutable retention for the legal/security-approved period. Never commit signing keys, refresh tokens, `.p8` files, keystores, store service-account JSON, demo credentials, or attestation OIDC material.

## Official references

- [GitHub artifact attestations](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations)
- [CycloneDX specification overview](https://cyclonedx.org/specification/overview/)
- [SLSA v1.1 terminology](https://slsa.dev/spec/v1.1/terminology)
