import { useState, useRef, useEffect, useLayoutEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { CaretDown as ChevronDown, Buildings, Check, Plus } from '@phosphor-icons/react';
import { AnimatePresence, motion } from 'framer-motion';
import { useFacilityStore, isSelectableFacility, type FacilityInfo, type Sector } from '../store/facilityStore';
import { useAuthStore } from '../store/authStore';
import { facilitiesAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { foldForSearch } from '../lib/format';

function SectorBadge({ sector }: { sector: Sector }) {
  const { t } = useTranslation();
  return (
    <span
      className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium tracking-wide uppercase bg-n-panel-alt text-n-accent"
    >
      {t(`sectors.${sector}`, sector)}
    </span>
  );
}

/** v7.4 A23: show the inline search once the list gets long */
const SEARCH_THRESHOLD = 8;

export default function FacilitySwitcher() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const { t: i18t } = useTranslation();
  const { currentFacility, setCurrentFacility } = useFacilityStore();
  const principalCompanyId = useAuthStore((state) => (
    state.isAuthenticated ? state.user?.companyId ?? null : null
  ));
  const principalUserId = useAuthStore((state) => (
    state.isAuthenticated ? state.user?.id ?? null : null
  ));

  // v7.4 A23: reset + focus search whenever the dropdown opens
  useEffect(() => {
    if (open) {
      setQuery('');
      setTimeout(() => searchRef.current?.focus(), 50);
    }
  }, [open]);

  const { data, isPending, isError } = useQuery({
    queryKey: queryKeys.facilities.all(),
    queryFn: facilitiesAPI.getAll,
    staleTime: 2 * 60 * 1000,
  });
  const [hydratedBoundary, setHydratedBoundary] = useState<{
    data: unknown;
    companyId: string;
    userId: string;
  } | null>(null);

  // B-08: Robust response parsing — missing facilities bug root cause was
  // naive `data?.data ?? data ?? []` — if backend returns { data: {...paginated} }
  // or nested, switcher showed 7/9. Handle all common shapes explicitly.
  const facilities: FacilityInfo[] = (() => {
    if (Array.isArray(data)) return data;
    if (Array.isArray(data?.data)) return data.data;
    if (Array.isArray(data?.facilities)) return data.facilities;
    if (Array.isArray(data?.data?.facilities)) return data.data.facilities;
    return [];
  })();
  const hasAuthorizationBoundary = data !== undefined && principalCompanyId !== null && principalUserId !== null;

  // Close on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // A11Y-08: Escape closes the list and returns focus to the trigger.
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      ref.current?.querySelector<HTMLButtonElement>('[data-testid="facility-switcher-trigger"]')?.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);

  // Restore the persisted ID only after the server's current assignment list is
  // available. This prevents a revoked/deleted/inactive facility from flashing
  // into the store and being sent as X-Facility-ID during bootstrap.
  useLayoutEffect(() => {
    if (!hasAuthorizationBoundary || !principalCompanyId || !principalUserId) {
      setHydratedBoundary(null);
      return;
    }
    useFacilityStore.getState().hydrateForPrincipal({
      companyId: principalCompanyId,
      userId: principalUserId,
    }, facilities);
    setHydratedBoundary({ data, companyId: principalCompanyId, userId: principalUserId });
    // `data` is the query identity; `facilities` is derived from that payload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, hasAuthorizationBoundary, principalCompanyId, principalUserId]);

  const selectorReady = hasAuthorizationBoundary
    && hydratedBoundary?.data === data
    && hydratedBoundary?.companyId === principalCompanyId
    && hydratedBoundary?.userId === principalUserId
    && !isPending
    && !isError;

  const selectableFacilities = facilities.filter(isSelectableFacility);

  const handleSelect = (facility: FacilityInfo) => {
    if (!isSelectableFacility(facility)) return;
    setCurrentFacility({
      id: facility.id,
      name: facility.name,
      sector: facility.sector,
      slaEnabled: facility.slaEnabled === true,
      isActive: facility.isActive,
      isDeleted: facility.isDeleted,
      deletedAt: facility.deletedAt,
    });
    setOpen(false);
  };

  // v7.4 A23: client-side filter (list already in memory)
  const visibleFacilities = query.trim()
    ? selectableFacilities.filter((f) => foldForSearch(f.name).includes(foldForSearch(query.trim())))
    : selectableFacilities;

  return (
    <div className="relative" ref={ref}>
      {/* Trigger button */}
      <button
        data-testid="facility-switcher-trigger"
        data-state={selectorReady ? (open ? 'open' : 'closed') : 'loading'}
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-busy={isPending || (hasAuthorizationBoundary && !selectorReady)}
        disabled={!selectorReady}
        className="min-h-11 flex items-center gap-2 px-2.5 py-1.5 rounded-xl text-sm transition-all duration-200 hover:bg-n-panel-alt/50"
        style={{ background: open ? 'rgb(var(--n-accent) / 0.12)' : 'transparent' }}
      >
        <Buildings className="w-4 h-4 text-n-muted flex-shrink-0" />
        {currentFacility ? (
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-n-text font-medium truncate max-w-[96px] lg:max-w-[140px]">
              {currentFacility.name}
            </span>
            <span className="hidden lg:inline-flex">
              <SectorBadge sector={currentFacility.sector} />
            </span>
          </div>
        ) : (
          <span className="text-n-muted font-medium">{i18t('facilities.selectFacility')}</span>
        )}
        <ChevronDown
          size={14}
          className={`text-n-muted flex-shrink-0 transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {/* Dropdown */}
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            transition={{ duration: 0.16, ease: [0.4, 0, 0.2, 1] }}
            className="absolute left-0 top-full mt-2 w-72 rounded-xl overflow-hidden shadow-dropdown dropdown-glass z-50"
          >
            {/* Search (v7.4 A23 — only for longer lists) */}
            {facilities.length >= SEARCH_THRESHOLD && (
              <div className="p-1.5" style={{ borderBottom: '1px solid rgb(var(--n-border) / 0.24)' }}>
                <input
                  ref={searchRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={i18t('facilities.searchPlaceholder', { entity: '' }).trim()}
                  className="w-full px-3 py-2 rounded-lg bg-n-panel-alt text-sm text-n-text placeholder:text-n-muted outline-none focus:ring-2 focus:ring-n-accent/30"
                />
              </div>
            )}

            {/* Facility list */}
            <div
              id="facility-switcher-listbox"
              role="listbox"
              aria-label={i18t('facilities.selectFacility')}
              className="max-h-80 overflow-y-auto p-1.5"
            >
              {visibleFacilities.length === 0 && (
                <p className="px-3 py-4 text-sm text-n-muted text-center">
                  {i18t('facilities.noResults')}
                </p>
              )}
              {visibleFacilities.map((facility) => {
                const isSelected = currentFacility?.id === facility.id;
                return (
                  <button
                    key={facility.id}
                    data-facility-id={facility.id}
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => handleSelect(facility)}
                    className={`
                      w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-left transition-colors duration-150
                      ${isSelected
                        ? 'bg-n-panel-alt/70 text-n-text font-medium'
                        : 'text-n-text hover:bg-n-panel-alt/50'}
                    `}
                  >
                    <Buildings className="w-4 h-4 text-n-muted flex-shrink-0" />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium truncate">{facility.name}</p>
                      <SectorBadge sector={facility.sector} />
                    </div>
                    {isSelected && (
                      <Check className="w-4 h-4 text-n-accent flex-shrink-0" />
                    )}
                  </button>
                );
              })}
            </div>

            {/* Manage link */}
            <div className="p-1.5" style={{ borderTop: '1px solid rgb(var(--n-border) / 0.24)' }}>
              <button
                onClick={() => {
                  setOpen(false);
                  navigate('/facilities');
                }}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm text-n-accent hover:bg-n-panel-alt/50 transition-colors duration-150"
              >
                <Plus className="w-4 h-4" />
                {i18t('facilities.manageFacilities')}
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
