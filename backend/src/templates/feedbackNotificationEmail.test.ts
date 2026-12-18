import { describe, expect, it } from 'vitest';
import { renderFeedbackNotificationEmail } from './feedbackNotificationEmail';

describe('renderFeedbackNotificationEmail', () => {
    it('renders hostile feedback fields as inert HTML and strips header controls', () => {
        const result = renderFeedbackNotificationEmail({
            adminName: '<img src=x onerror=alert(1)>',
            submitterName: '\"><script>alert(2)</script>',
            feedbackType: '<svg/onload=alert(3)>',
            title: 'Broken\r\nBcc: attacker@example.test<script>alert(4)</script>',
            description: '<a href="javascript:alert(5)">click</a>',
            appName: 'Neryth\r\nX-Injected: yes',
            appUrl: 'javascript:alert(6)',
        });

        expect(result.subject).not.toMatch(/[\r\n]/);
        expect(result.subject).not.toContain('<script>');
        expect(result.html).not.toContain('<script>');
        expect(result.html).not.toContain('<img');
        expect(result.html).not.toContain('<svg');
        expect(result.html).not.toContain('<a href="javascript:');
        expect(result.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
        expect(result.html).toContain('&lt;a href=&quot;javascript:alert(5)&quot;&gt;');
        expect(result.html).not.toContain('View Feedback</a>');
        expect(result.html).toMatch(/^<!DOCTYPE html>\n<html lang="en">\n<head><meta charset="utf-8" \/>/);
    });

    it('allows only HTTPS or loopback HTTP application links and rewrites the path', () => {
        const production = renderFeedbackNotificationEmail({
            adminName: 'Admin',
            submitterName: 'User',
            feedbackType: 'BUG',
            title: 'Title',
            description: 'Description',
            appName: 'Neryth',
            appUrl: 'https://app.neryth.com/untrusted?x=1#fragment',
        });
        const loopback = renderFeedbackNotificationEmail({
            adminName: 'Admin',
            submitterName: 'User',
            feedbackType: 'BUG',
            title: 'Title',
            description: 'Description',
            appName: 'Neryth',
            appUrl: 'http://localhost:5173/anything',
        });
        const remoteHttp = renderFeedbackNotificationEmail({
            adminName: 'Admin',
            submitterName: 'User',
            feedbackType: 'BUG',
            title: 'Title',
            description: 'Description',
            appName: 'Neryth',
            appUrl: 'http://evil.example/anything',
        });

        expect(production.html).toContain('href="https://app.neryth.com/settings?tab=feedback"');
        expect(production.text).toContain('https://app.neryth.com/settings?tab=feedback');
        expect(loopback.text).toContain('http://localhost:5173/settings?tab=feedback');
        expect(remoteHttp.html).not.toContain('View Feedback</a>');
        expect(remoteHttp.text).not.toContain('http://evil.example');
    });
});
