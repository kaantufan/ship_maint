import {
    authorizeSecurityStagingK6Target,
    securityStagingPreflightFromEnvironment,
} from '../../tests/security/securityLab';

const target = process.env.NERYTH_BASE_URL?.trim();
if (!target) {
    throw new Error('Security k6 preflight refused: NERYTH_BASE_URL is required.');
}

const preflight = securityStagingPreflightFromEnvironment(process.env);
if (!preflight) {
    throw new Error('Security k6 preflight refused: signed staging attestation is required.');
}
if (process.env.NERYTH_SECURITY_RUN_ID?.trim() !== preflight.runId) {
    throw new Error('Security k6 preflight refused: run id does not match signed staging attestation.');
}

authorizeSecurityStagingK6Target(target, preflight);
process.stdout.write('Security staging k6 preflight verified.\n');
