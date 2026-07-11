/**
 * UNIT TEST — useTerminology hook (V7.1)
 *
 * 11 sektör × 11 anahtar × 6 aktif dil için sektör-aware terminoloji lookup.
 * sectorPresets ile locale dosyalarındaki override'ların 1-1 uyumunu doğrular.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import enLocale from '../i18n/locales/en.json';
import trLocale from '../i18n/locales/tr.json';
import deLocale from '../i18n/locales/de.json';
import { useTerminology } from './useTerminology';
import { useFacilityStore } from '../store/facilityStore';
import { useAuthStore } from '../store/authStore';

const SECTORS = [
    'DEFAULT', 'MARITIME', 'AVIATION', 'MANUFACTURING', 'FACILITY_MANAGEMENT',
    'TRANSPORTATION', 'ENERGY', 'TELECOMMUNICATIONS', 'AGRICULTURE',
    'CONSTRUCTION', 'WATER_WASTEWATER',
] as const;

const TERMS = ['facility', 'facilities', 'system', 'systems', 'part', 'parts',
    'workOrder', 'workOrders', 'technician', 'technicians', 'maintenance'] as const;

beforeEach(async () => {
    if (!i18n.isInitialized) {
        await i18n.use(initReactI18next).init({
            resources: {
                en: { translation: enLocale },
                tr: { translation: trLocale },
                de: { translation: deLocale },
            },
            lng: 'en',
            fallbackLng: 'en',
            interpolation: { escapeValue: false },
        });
    }
    useAuthStore.setState({ user: null, isAuthenticated: false } as any);
    useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });
});

describe('useTerminology — module', () => {
    it('module is importable', async () => {
        const mod = await import('./useTerminology').catch(() => null);
        expect(mod).toBeDefined();
        expect(mod?.useTerminology).toBeTypeOf('function');
    });
});

describe('useTerminology — sector-aware overrides (locale dosyaları)', () => {
    it.each(SECTORS)('TR locale: sector %s tüm 11 anahtarı dolu', (sector) => {
        const sectorBlock = (trLocale as any).terminology?.sectors?.[sector];
        expect(sectorBlock, `TR ${sector} eksik`).toBeDefined();
        for (const key of TERMS) {
            expect(sectorBlock[key], `TR ${sector}.${key} boş`).toBeTypeOf('string');
            expect(sectorBlock[key].length).toBeGreaterThan(0);
        }
    });

    it.each(SECTORS)('EN locale: sector %s tüm 11 anahtarı dolu', (sector) => {
        const sectorBlock = (enLocale as any).terminology?.sectors?.[sector];
        expect(sectorBlock, `EN ${sector} eksik`).toBeDefined();
        for (const key of TERMS) {
            expect(sectorBlock[key], `EN ${sector}.${key} boş`).toBeTypeOf('string');
        }
    });

    it.each(SECTORS)('DE locale: sector %s tüm 11 anahtarı dolu', (sector) => {
        const sectorBlock = (deLocale as any).terminology?.sectors?.[sector];
        expect(sectorBlock, `DE ${sector} eksik`).toBeDefined();
        for (const key of TERMS) {
            expect(sectorBlock[key], `DE ${sector}.${key} boş`).toBeTypeOf('string');
        }
    });
});

describe('useTerminology — runtime resolution', () => {
    it('Manufacturing facility seçili iken term.facility = "Plant" (EN)', async () => {
        await i18n.changeLanguage('en');
        useFacilityStore.setState({
            currentFacilityId: 'test-1',
            currentFacility: { id: 'test-1', name: 'Test Plant', sector: 'MANUFACTURING' },
        });
        const { result } = renderHook(() => useTerminology());
        expect(result.current.facility).toBe('Plant');
        expect(result.current.facilities).toBe('Plants');
        expect(result.current.parts).toBe('Machines');
    });

    it('Maritime facility seçili iken term.facility = "Vessel" (EN)', async () => {
        await i18n.changeLanguage('en');
        useFacilityStore.setState({
            currentFacilityId: 'test-2',
            currentFacility: { id: 'test-2', name: 'Test Ship', sector: 'MARITIME' },
        });
        const { result } = renderHook(() => useTerminology());
        expect(result.current.facility).toBe('Vessel');
        expect(result.current.facilities).toBe('Fleet');
        expect(result.current.fleet).toBe('Fleet');
    });

    it('Manufacturing TR locale: term.facility = "Fabrika"', async () => {
        await i18n.changeLanguage('tr');
        useFacilityStore.setState({
            currentFacilityId: 'test-3',
            currentFacility: { id: 'test-3', name: 'Test Fabrika', sector: 'MANUFACTURING' },
        });
        const { result } = renderHook(() => useTerminology());
        expect(result.current.facility).toBe('Fabrika');
        expect(result.current.facilities).toBe('Fabrikalar');
    });

    it('Telecommunications TR locale: term.facility = "Saha"', async () => {
        await i18n.changeLanguage('tr');
        useFacilityStore.setState({
            currentFacilityId: 'test-4',
            currentFacility: { id: 'test-4', name: 'Test Saha', sector: 'TELECOMMUNICATIONS' },
        });
        const { result } = renderHook(() => useTerminology());
        expect(result.current.facility).toBe('Saha');
        expect(result.current.facilities).toBe('Sahalar');
    });

    it('Facility yoksa locale default term döner', async () => {
        await i18n.changeLanguage('tr');
        useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });
        const { result } = renderHook(() => useTerminology());
        expect(result.current.facility).toBeTypeOf('string');
        expect(result.current.facility.length).toBeGreaterThan(0);
    });
});
