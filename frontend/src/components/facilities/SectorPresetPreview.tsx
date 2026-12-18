import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { Icon as LucideIcon } from '@phosphor-icons/react';
import { useQuery } from '@tanstack/react-query';
import { facilitiesAPI } from '../../services/api';
import { isModuleHidden } from '../../config/capabilityRegistry';
import {
  Check,
  File as FileCheck,
  Notepad as ClipboardCheck,
  ShieldCheck,
  Buildings as Building2,
  Clock,
  Package,
  Wrench,
  Cube as Boxes,
  FileText,
  BookOpenText as BookOpen,
  Bell,
  ChartBar as BarChart3,
} from '@phosphor-icons/react';

const FEATURE_ICONS: Record<string, LucideIcon> = {
  CHECKLIST: ClipboardCheck,
  RANKS: Building2,
  SLA: Clock,
  FLEET: Building2,
  RUNNING_HOURS: Clock,
  BOM: Boxes,
  WORK_ORDERS: Wrench,
  INVENTORY: Package,
  DOCUMENTS: FileText,
  MANUALS: BookOpen,
  NOTIFICATIONS: Bell,
  ANALYTICS: BarChart3,
  CERTIFICATES: FileCheck,
  SURVEYS: ClipboardCheck,
  COMPLIANCE: ShieldCheck,
};

/** Preset feature codes whose module may be hidden; a hidden module is not advertised. */
const FEATURE_MODULES: Record<string, string> = { CHECKLIST: 'checklists', SLA: 'sla', COMPLIANCE: 'compliance' };
const isAdvertised = (feature: string) => !isModuleHidden(FEATURE_MODULES[feature] ?? feature);

interface SectorPresetPreviewProps {
  sector: string | null;
  variant?: 'compact' | 'full';
}

export default function SectorPresetPreview({ sector, variant = 'full' }: SectorPresetPreviewProps) {
  const { t } = useTranslation();

  const { data, isLoading } = useQuery({
    queryKey: ['sectors-meta'],
    queryFn: () => facilitiesAPI.getSectors(),
    staleTime: Infinity,
  });

  const preset = useMemo(() => {
    if (!sector) return null;
    const sectors = data?.data ?? [];
    return sectors.find((s: any) => s.code === sector) ?? sectors.find((s: any) => s.code === 'DEFAULT') ?? null;
  }, [data, sector]);

  if (isLoading || !preset) {
    return (
      <div className="bg-n-panel-alt/50 border border-dashed border-n-border rounded-lg p-6 text-center">
        <p className="text-sm text-n-muted">{t('facilitySetup.selectSectorToPreview')}</p>
      </div>
    );
  }

  const universalFeatures: string[] = (preset.universalFeatures ?? []).filter(isAdvertised);
  const sectorSpecificFeatures: string[] = (preset.sectorFeatures ?? []).filter(isAdvertised);

  if (variant === 'compact') {
    return (
      <div className="bg-n-panel-alt rounded-lg p-4 border border-n-border">
        <h4 className="text-sm font-semibold text-n-text mb-2">
          {t('facilitySetup.activeModules')}
        </h4>
        <div className="flex flex-wrap gap-2">
          {sectorSpecificFeatures.map((feature: string) => {
            const Icon = FEATURE_ICONS[feature] || Check;
            return (
              <div
                key={feature}
                className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-n-ok/10 text-n-ok text-xs"
              >
                <Icon size={12} />
                <span>{t(`modules.${feature.toLowerCase()}`)}</span>
              </div>
            );
          })}
        </div>
        {sectorSpecificFeatures.length === 0 && (
          <p className="text-xs text-n-muted">{t('facilitySetup.standardModules')}</p>
        )}
      </div>
    );
  }

  return (
    <div className="bg-n-panel-alt rounded-lg p-4 border border-n-border space-y-4">
      {/* Header */}
      <div>
        <h4 className="text-sm font-semibold text-n-text flex items-center gap-2">
          <Check size={16} className="text-n-ok" />
          {t('facilitySetup.activeModules')}
        </h4>
      </div>

      {/* Sector-Specific Features */}
      {sectorSpecificFeatures.length > 0 && (
        <div>
          <p className="text-xs font-medium text-n-muted uppercase tracking-wider mb-2">
            {t('facilitySetup.sectorSpecific')}
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {sectorSpecificFeatures.map((feature: string) => {
              const Icon = FEATURE_ICONS[feature] || Check;
              return (
                <div
                  key={feature}
                  className="flex items-center gap-2 p-2 rounded-md bg-n-panel border border-n-border"
                >
                  <div className="p-1.5 rounded-md bg-[rgb(var(--n-accent))]/10">
                    <Icon size={14} className="text-[rgb(var(--n-accent))]" />
                  </div>
                  <span className="text-sm text-n-text">
                    {t(`modules.${feature.toLowerCase()}`, feature.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()))}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Universal Features */}
      <div>
        <p className="text-xs font-medium text-n-muted uppercase tracking-wider mb-2">
          {t('facilitySetup.universalModules')}
        </p>
        <div className="flex flex-wrap gap-2">
          {universalFeatures.slice(0, 6).map((feature: string) => (
            <span
              key={feature}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-n-panel border border-n-border text-xs text-n-muted"
            >
              <Check size={10} className="text-n-ok" />
              {t(`modules.${feature.toLowerCase()}`, feature.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()))}
            </span>
          ))}
          {universalFeatures.length > 6 && (
            <span className="text-xs text-n-muted px-2 py-1">
              +{universalFeatures.length - 6} {t('common.more')}
            </span>
          )}
        </div>
      </div>

      {/* Terminology Note */}
      {preset.code !== 'DEFAULT' && (
        <div className="border-t border-n-border pt-3">
          <p className="text-xs font-medium text-n-muted uppercase tracking-wider mb-2">
            {t('facilitySetup.terminologyNote')}
          </p>
          <div className="bg-n-panel rounded-md p-3 border border-n-border">
            <p className="text-sm text-n-text">
              {t('facilitySetup.terminologyPreview', {
                facility: preset.terminology.facility,
                facilities: preset.terminology.facilities,
                default: t('facilitySetup.defaultFacility'),
              })}
            </p>
          </div>
        </div>
      )}

      {/* Default Facility Types */}
      <div className="border-t border-n-border pt-3">
        <p className="text-xs font-medium text-n-muted uppercase tracking-wider mb-2">
          {t('facilitySetup.defaultTemplates')}
        </p>
        <div className="flex flex-wrap gap-1.5">
          {preset.defaultFacilityTypes.slice(0, 4).map((type: string) => (
            <span
              key={type}
              className="text-xs px-2 py-1 rounded-md bg-[rgb(var(--n-accent))]/5 text-n-text border border-[rgb(var(--n-accent))]/10"
            >
              {type}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

