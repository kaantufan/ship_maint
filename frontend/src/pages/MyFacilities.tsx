import { useQuery } from '@tanstack/react-query';
import { useNavigate, Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import {
  Buildings as Building2,
  Plus,
  Wrench,
  ClipboardText as ClipboardList,
  ArrowRight,
} from '@phosphor-icons/react';
import { facilitiesAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { isSelectableFacility, useFacilityStore, type FacilityInfo } from '../store/facilityStore';
import { useAuthStore, isAdmin } from '../store/authStore';
import { useTerminology } from '../hooks/useTerminology';
import { cn } from '../lib/utils';

function formatSectorName(i18t: (key: string) => string, key: string | undefined): string {
  return i18t(`sector.${key || 'DEFAULT'}`);
}

export default function MyFacilities() {
  const navigate = useNavigate();
  const { t: i18t } = useTranslation();
  const t = useTerminology();
  const user = useAuthStore((s) => s.user);
  const setCurrentFacility = useFacilityStore((s) => s.setCurrentFacility);
  const canCreate = isAdmin(user);

  const { data, isLoading, isError } = useQuery({
    queryKey: queryKeys.facilities.all(),
    queryFn: () => facilitiesAPI.getAll(),
  });

  const handleSelect = (facility: FacilityInfo) => {
    if (!isSelectableFacility(facility)) return;
    setCurrentFacility({
      id: facility.id,
      name: facility.name,
      sector: facility.sector ?? 'DEFAULT',
      slaEnabled: facility.slaEnabled === true,
      isActive: facility.isActive,
      isDeleted: facility.isDeleted,
      deletedAt: facility.deletedAt,
    });
    navigate('/');
  };

  if (isLoading) {
    return (
      <div className="space-y-6">
        <div className="h-8 w-48 skeleton" />
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-52 skeleton rounded-lg" />
          ))}
        </div>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="flex flex-col items-center justify-center h-64 text-center">
        <div className="w-16 h-16 rounded-lg bg-n-crit/10 flex items-center justify-center mb-4">
          <Building2 className="w-8 h-8 text-n-crit" />
        </div>
        <p className="text-lg font-semibold text-n-text">{i18t('facilities.loadError', { facilities: t.facilities })}</p>
        <p className="text-n-muted mt-1 text-sm">{i18t('common.connectionError')}</p>
      </div>
    );
  }

  const facilities = ((data?.data || []) as FacilityInfo[]).filter(isSelectableFacility);

  if (facilities.length === 0) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <h1 className="page-title">{i18t('welcome.actions.myFacilities')}</h1>
        </div>
        <div className="card flex flex-col items-center py-16">
          <div className="p-4 rounded-lg bg-n-panel-alt mb-4">
            <Building2 size={32} className="text-n-muted" />
          </div>
          <p className="text-base font-semibold text-n-text">{i18t('facilities.noFacilities', { facility: t.facility })}</p>
          <p className="text-sm text-n-muted mt-1 mb-6">
            {i18t('facilities.startAdding', { facility: t.facility })}
          </p>
          {canCreate && (
            <Link to="/facilities?create=true" className="btn-accent inline-flex items-center gap-2">
              <Plus size={16} />
              {i18t('facilities.create')}
            </Link>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="page-title">{i18t('welcome.actions.myFacilities')}</h1>
          <p className="page-subtitle">{i18t('facilities.registeredCount', { count: facilities.length, facility: t.facility })}</p>
        </div>
        {canCreate && (
          <Link
            to="/facilities?create=true"
            className="btn-accent inline-flex items-center gap-2 whitespace-nowrap"
          >
            <Plus size={16} />
            {i18t('dashboard.quickActions.newFacility', { facility: t.facility })}
          </Link>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {facilities.map((facility: any, i: number) => (
          <motion.div
            key={facility.id}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: i * 0.05 }}
            className={cn(
              'group relative rounded-[var(--n-radius-card)] overflow-hidden transition-shadow duration-220',
              'bg-n-panel border border-n-border hover:shadow-dropdown'
            )}
          >
            <div className="p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className="w-11 h-11 rounded-[var(--n-radius-card)] flex items-center justify-center flex-shrink-0"
                    style={{
                      background: 'rgb(var(--n-accent) / 0.12)',
                      border: '1px solid rgb(var(--n-accent) / 0.18)',
                    }}
                  >
                    <Building2 size={20} className="text-n-accent" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="font-semibold text-n-text text-base truncate">
                      {facility.name}
                    </h3>
                    {facility.identifier && (
                      <span className="inline-block text-xs bg-n-panel-alt text-n-muted px-2 py-0.5 rounded mt-1">
                        {facility.identifier}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div>
                <span
                  className={cn(
                    'inline-block text-xs font-medium px-2.5 py-1 rounded-full',
                    'bg-[rgb(var(--n-accent))]/10 text-[rgb(var(--n-accent))]'
                  )}
                >
                  {formatSectorName(i18t, facility.sector)}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg px-3 py-2 bg-n-panel-alt">
                  <div className="flex items-center gap-1.5">
                    <Wrench size={12} className="text-n-muted" />
                    <p className="text-[10px] text-n-muted uppercase tracking-wider font-semibold">
                      {t.systems}
                    </p>
                  </div>
                  <p className="text-lg font-bold text-n-text tabular-nums mt-0.5">
                    {facility._count?.systems ?? 0}
                  </p>
                </div>
                <div className="rounded-lg px-3 py-2 bg-n-panel-alt">
                  <div className="flex items-center gap-1.5">
                    <ClipboardList size={12} className="text-n-muted" />
                    <p className="text-[10px] text-n-muted uppercase tracking-wider font-semibold">
                      {i18t('nav.workOrders')}
                    </p>
                  </div>
                  <p className="text-lg font-bold text-n-text tabular-nums mt-0.5">
                    {facility._count?.workOrders ?? 0}
                  </p>
                </div>
              </div>

              <button
                onClick={() => handleSelect(facility)}
                className={cn(
                  'w-full flex items-center justify-center gap-2 py-2.5 rounded-lg text-sm font-semibold transition-all',
                  'bg-[rgb(var(--n-accent))]/10 text-[rgb(var(--n-accent))] hover:bg-[rgb(var(--n-accent))]/20'
                )}
              >
                {i18t('common.select')}
                <ArrowRight size={14} />
              </button>
            </div>
          </motion.div>
        ))}
      </div>
    </div>
  );
}
