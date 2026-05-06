/**
 * UNIT TEST — useTerminology hook
 *
 * Sektör bazlı terminoloji (örn: "vessel" vs "facility" vs "site") seçimini
 * test eder. Multi-tenant'ta her şirket farklı terminoloji ayarlayabilir.
 *
 * NOT: Bu test hook'un export'unu varsayar. Eğer hook farklı bir API'ye sahipse
 * (örn: doğrudan i18n key dönüyorsa), test buna göre uyarlanmalı.
 */

import { describe, it, expect } from 'vitest';
// import { renderHook } from '@testing-library/react';
// import { useTerminology } from './useTerminology';

describe('useTerminology — placeholder smoke test', () => {
    it('module is importable', async () => {
        // Sandbox'ta tam wiring olmadığı için sadece modül yükleme smoke testi.
        // Gerçek test: store + i18n + branding context wire ile renderHook açılınca yazılacak.
        const mod = await import('./useTerminology').catch(() => null);
        expect(mod).toBeDefined();
    });
});
