import { describe, expect, it } from 'vitest';
import { parseInitialAdminArgs } from '../services/initialAdminBootstrapCli';
import backendPackage from '../../package.json';

describe('bootstrap platform-admin CLI arguments', () => {
    it('accepts only non-secret identity arguments', () => {
        expect(parseInitialAdminArgs(['--email', 'owner@neryth.com', '--name', 'Owner'])).toEqual({
            email: 'owner@neryth.com',
            name: 'Owner',
        });
        expect(parseInitialAdminArgs(['--email', 'password-owner@neryth.com', '--name', 'Password Custodian'])).toEqual({
            email: 'password-owner@neryth.com',
            name: 'Password Custodian',
        });
    });

    it.each(['--password', '--password-stdin', '--password-env'])('forbids password exposure through %s', (flag) => {
        expect(() => parseInitialAdminArgs([
            '--email', 'owner@neryth.com', '--name', 'Owner', flag, 'secret',
        ])).toThrow('forbidden');
    });

    it('rejects duplicate and unknown arguments', () => {
        expect(() => parseInitialAdminArgs(['--email', 'a@b.co', '--email', 'c@d.co', '--name', 'Owner'])).toThrow('Duplicate');
        expect(() => parseInitialAdminArgs(['--email', 'a@b.co', '--name', 'Owner', '--role', 'SUPER_ADMIN'])).toThrow('Unknown');
        expect(() => parseInitialAdminArgs(['--help', '--password', 'secret'])).toThrow('forbidden');
    });

    it('runs the compiled entrypoint that exists in the production image', () => {
        expect(backendPackage.scripts['bootstrap:platform-admin']).toBe(
            'node dist/scripts/bootstrapPlatformAdmin.js',
        );
    });
});
