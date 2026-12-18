/**
 * User-Agent parser for device session tracking.
 * Extracts browser, OS, device type, and generates a device name.
 * No external dependencies — uses regex-based parsing.
 */

import net from 'node:net';

export interface DeviceInfo {
    browser: string;
    os: string;
    deviceType: 'desktop' | 'mobile' | 'tablet' | 'unknown';
    deviceName: string; // e.g. "Chrome on Windows"
}

export function parseUserAgent(ua?: string | null): DeviceInfo {
    if (!ua) {
        return { browser: 'Unknown', os: 'Unknown', deviceType: 'unknown', deviceName: 'Unknown Device' };
    }

    const browser = detectBrowser(ua);
    const os = detectOS(ua);
    const deviceType = detectDeviceType(ua);
    const deviceName = `${browser} on ${os}`;

    return { browser, os, deviceType, deviceName };
}

function detectBrowser(ua: string): string {
    // Order matters — check more specific browsers first
    if (/Edg\/(\d+)/i.test(ua)) return `Edge ${RegExp.$1}`;
    if (/OPR\/(\d+)/i.test(ua) || /Opera\/(\d+)/i.test(ua)) return `Opera ${RegExp.$1}`;
    if (/SamsungBrowser\/(\d+)/i.test(ua)) return `Samsung Browser ${RegExp.$1}`;
    if (/YaBrowser\/(\d+)/i.test(ua)) return `Yandex ${RegExp.$1}`;
    if (/Brave/i.test(ua)) return 'Brave';
    if (/Vivaldi\/(\d+)/i.test(ua)) return `Vivaldi ${RegExp.$1}`;
    if (/Chrome\/(\d+)/i.test(ua) && !/Chromium/i.test(ua)) return `Chrome ${RegExp.$1}`;
    if (/Firefox\/(\d+)/i.test(ua)) return `Firefox ${RegExp.$1}`;
    if (/Safari\/(\d+)/i.test(ua) && /Version\/(\d+)/i.test(ua)) return `Safari ${RegExp.$1}`;
    if (/MSIE (\d+)/i.test(ua) || /Trident.*rv:(\d+)/i.test(ua)) return `IE ${RegExp.$1}`;
    return 'Unknown Browser';
}

function detectOS(ua: string): string {
    if (/Windows NT 10/i.test(ua)) return 'Windows';
    if (/Windows NT 6\.3/i.test(ua)) return 'Windows 8.1';
    if (/Windows NT 6\.2/i.test(ua)) return 'Windows 8';
    if (/Windows NT 6\.1/i.test(ua)) return 'Windows 7';
    if (/Windows/i.test(ua)) return 'Windows';
    if (/Mac OS X (\d+[._]\d+)/i.test(ua)) return `macOS ${RegExp.$1.replace(/_/g, '.')}`;
    if (/Macintosh/i.test(ua)) return 'macOS';
    if (/CrOS/i.test(ua)) return 'Chrome OS';
    if (/Android (\d+)/i.test(ua)) return `Android ${RegExp.$1}`;
    if (/iPhone OS (\d+)/i.test(ua) || /iPad.*OS (\d+)/i.test(ua)) return `iOS ${RegExp.$1}`;
    if (/Linux/i.test(ua)) return 'Linux';
    return 'Unknown OS';
}

function detectDeviceType(ua: string): DeviceInfo['deviceType'] {
    if (/iPad|tablet/i.test(ua) && !/Mobile/i.test(ua)) return 'tablet';
    if (/iPhone|Android.*Mobile|webOS|BlackBerry|Opera Mini|IEMobile/i.test(ua)) return 'mobile';
    if (/Android/i.test(ua) && !/Mobile/i.test(ua)) return 'tablet';
    if (/Mobi/i.test(ua)) return 'mobile';
    return 'desktop';
}

/**
 * Check if two user agents likely represent the same device.
 * Compares browser family + OS, ignoring version differences.
 */
export function isSameDevice(ua1: string, ua2: string): boolean {
    const d1 = parseUserAgent(ua1);
    const d2 = parseUserAgent(ua2);
    // Same browser family (ignoring version) and same OS
    const browser1 = d1.browser.split(' ')[0];
    const browser2 = d2.browser.split(' ')[0];
    const os1 = d1.os.split(' ')[0];
    const os2 = d2.os.split(' ')[0];
    return browser1 === browser2 && os1 === os2;
}

/** The network part of an address: IPv4 /24, IPv6 /48. Undefined for anything that is not an IP. */
export function ipNetwork(address: string | null | undefined): string | undefined {
    const ip = (address ?? '').trim().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '');
    if (net.isIPv4(ip)) return ip.split('.').slice(0, 3).join('.');
    if (!net.isIPv6(ip)) return undefined;
    const [head, tail = ''] = ip.toLowerCase().split('::');
    const left = head ? head.split(':') : [];
    const right = ip.includes('::') && tail ? tail.split(':') : [];
    const groups = ip.includes('::') ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
    return groups.slice(0, 3).map((group) => Number.parseInt(group, 16).toString(16)).join(':');
}
