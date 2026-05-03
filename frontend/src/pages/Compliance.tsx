import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { complianceAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useFacilityStore } from '../store/facilityStore';
import {
  Shield,
  Boat as Ship,
  Warning as AlertTriangle,
  CheckCircle as CheckCircle2,
  CaretRight as ChevronRight,
  FileText,
  WarningCircle as AlertCircle,
  BookOpenText as BookOpen,
  Scales as Scale,
  Heartbeat as HeartPulse
} from '@phosphor-icons/react';
import { motion } from 'framer-motion';
import { ComplianceProgressBar, ComplianceBadge } from '../components/compliance/ComplianceProgressBar';
import Modal from '../components/Modal';
import { cn } from '../lib/utils';

const FRAMEWORK_ICONS: Record<string, typeof Shield> = {
  ISM: Ship,
  SOLAS: Shield,
  MARPOL: AlertTriangle,
  MLC: HeartPulse,
  DEFAULT: BookOpen
};

const FRAMEWORK_COLORS: Record<string, string> = {
  ISM: 'from-blue-500/20 to-cyan-500/20 border-blue-500/30',
  SOLAS: 'from-emerald-500/20 to-teal-500/20 border-emerald-500/30',
  MARPOL: 'from-amber-500/20 to-orange-500/20 border-amber-500/30',
  MLC: 'from-rose-500/20 to-pink-500/20 border-rose-500/30',
  DEFAULT: 'from-slate-500/20 to-gray-500/20 border-slate-500/30'
};

interface Framework {
  id: string;
  code: string;
  version: string;
  description: string;
  isActive: boolean;
  totalSections: number;
  totalChecks: number;
  compliantChecks: number;
  compliancePercentage: number;
  createdAt: string;
  updatedAt: string;
}

export default function Compliance() {
  const { t } = useTranslation();
  const currentFacility = useFacilityStore((state) => state.currentFacility);
  const [selectedFramework, setSelectedFramework] = useState<Framework | null>(null);

  // Fetch frameworks
  const { data, isLoading, isError } = useQuery({
    queryKey: queryKeys.compliance.frameworks(currentFacility?.id),
    queryFn: () => complianceAPI.getFrameworks(currentFacility?.id),
    enabled: !!currentFacility
  });

  const frameworks: Framework[] = data?.data || [];

  // Calculate overall stats
  const totalChecks = frameworks.reduce((sum, fw) => sum + fw.totalChecks, 0);
  const totalCompliant = frameworks.reduce((sum, fw) => fw.compliancePercentage > 0 ? sum + (fw.totalChecks * fw.compliancePercentage / 100) : sum, 0);
  const overallPercentage = totalChecks > 0 ? Math.round(totalCompliant / totalChecks) : 0;
  const criticalFrameworks = frameworks.filter(fw => fw.compliancePercentage < 40).length;

  if (isLoading) {
    return (
      <div className="space-y-6">
        <div className="h-8 w-48 skeleton" />
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3].map(i => (
            <div key={i} className="h-52 skeleton rounded-lg" />
          ))}
        </div>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="flex flex-col items-center justify-center h-64 text-center">
        <div className="w-16 h-16 rounded-lg bg-rose-500/10 flex items-center justify-center mb-4">
          <AlertCircle className="w-8 h-8 text-rose-500" />
        </div>
        <p className="text-lg font-semibold text-[rgb(var(--n-text))]">{t('compliance.errorLoad', 'Could not load compliance data')}</p>
        <p className="text-[rgb(var(--n-muted))] mt-1 text-sm">{t('compliance.errorRetry', 'Check your connection and try again.')}</p>
      </div>
    );
  }

  // S0-T7: facility yoksa empty state — sunucu Item-5 key'leri korunur, CTA Link eklenir
  if (!currentFacility) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="page-title flex items-center gap-2">
            <Shield className="w-5 h-5" />
            {t('compliance.title', 'Uyumluluk Durumu')}
          </h1>
        </div>
        <div className="card flex flex-col items-center py-16 text-center">
          <div className="w-16 h-16 rounded-lg bg-[rgb(var(--n-panel-alt))] flex items-center justify-center mb-4">
            <Ship className="w-8 h-8 text-[rgb(var(--n-muted))]" />
          </div>
          <p className="text-lg font-semibold text-[rgb(var(--n-text))]">{t('compliance.selectFacility', 'Select a facility')}</p>
          <p className="text-[rgb(var(--n-muted))] mt-1 text-sm max-w-md">{t('compliance.chooseFacility', 'Choose a facility to view compliance status.')}</p>
          <Link
            to="/facilities"
            className="btn-primary mt-6 inline-flex items-center gap-2"
          >
            <Ship className="w-4 h-4" />
            {t('compliance.manageFacilitiesCta', 'Tesisleri Yönet')}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header — S0-T7: page title i18n */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="page-title flex items-center gap-2">
            <Shield className="w-5 h-5" />
            {t('compliance.title', 'Uyumluluk Durumu')}
          </h1>
          <p className="page-subtitle">{currentFacility.name} — {t('compliance.frameworkCount', '{{count}} çerçeve', { count: frameworks.length })}</p>
        </div>
      </div>

      {/* Overall Stats Card — S1-T18: KPI labels i18n */}
      <div className="card p-6">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div>
            <p className="text-sm text-[rgb(var(--n-muted))]">{t("compliance.overall", "Genel Uyumluluk")}</p>
            <div className="mt-2">
              <ComplianceProgressBar percentage={overallPercentage} size="lg" />
            </div>
            <p className="text-xs text-[rgb(var(--n-muted))] mt-2">
              {t("compliance.checksCompliant", "{{compliant}} / {{total}} kontrol uyumlu", { compliant: Math.round(totalCompliant), total: totalChecks })}
            </p>
          </div>

          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-xl bg-[rgb(var(--n-panel-alt))] flex items-center justify-center">
              <FileText className="w-6 h-6 text-[rgb(var(--n-accent))]" />
            </div>
            <div>
              <p className="text-2xl font-bold text-[rgb(var(--n-text))]">{frameworks.length}</p>
              <p className="text-sm text-[rgb(var(--n-muted))]">{t("compliance.activeFrameworks", "Aktif Çerçeveler")}</p>
            </div>
          </div>

          <div className="flex items-center gap-4">
            <div className={cn(
              'w-12 h-12 rounded-xl flex items-center justify-center',
              criticalFrameworks > 0 ? 'bg-rose-500/10' : 'bg-emerald-500/10'
            )}>
              {criticalFrameworks > 0 ? (
                <AlertTriangle className="w-6 h-6 text-rose-500" />
              ) : (
                <CheckCircle2 className="w-6 h-6 text-emerald-500" />
              )}
            </div>
            <div>
              <p className={cn(
                'text-2xl font-bold',
                criticalFrameworks > 0 ? 'text-rose-500' : 'text-emerald-500'
              )}>
                {criticalFrameworks}
              </p>
              <p className="text-sm text-[rgb(var(--n-muted))]">{t("compliance.criticalIssues", "Kritik Sorunlar")}</p>
            </div>
          </div>
        </div>
      </div>

      {/* Framework Cards */}
      {frameworks.length === 0 ? (
        <div className="card flex flex-col items-center py-16">
          <div className="p-4 rounded-lg bg-[rgb(var(--n-panel-alt))] mb-4">
            <Scale className="w-8 h-8 text-[rgb(var(--n-muted))]" />
          </div>
          <p className="text-base font-semibold text-[rgb(var(--n-text))]">{t("compliance.emptyTitle", "Uyumluluk çerçevesi tanımlı değil")}</p>
          <p className="text-sm text-[rgb(var(--n-muted))] mt-1 mb-6">
            {t("compliance.emptyHint", "Şirketiniz için uyumluluk çerçeveleri yapılandırılmalı. Yönetici hesabınızla iletişime geçin.")}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {frameworks.map((framework, index) => {
            const Icon = FRAMEWORK_ICONS[framework.code] || FRAMEWORK_ICONS.DEFAULT;
            const colorClass = FRAMEWORK_COLORS[framework.code] || FRAMEWORK_COLORS.DEFAULT;
            const isLowCompliance = framework.compliancePercentage < 40;

            return (
              <motion.div
                key={framework.id}
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: index * 0.05 }}
                className="group relative"
              >
                <Link
                  to={`/compliance/${framework.id}?facilityId=${currentFacility.id}`}
                  className={cn(
                    'block rounded-xl overflow-hidden border bg-gradient-to-br transition-all duration-220',
                    'hover:shadow-lg hover:-translate-y-0.5',
                    colorClass
                  )}
                >
                  <div className="p-5">
                    {/* Header */}
                    <div className="flex items-start justify-between">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-lg bg-white/10 flex items-center justify-center">
                          <Icon className="w-5 h-5 text-[rgb(var(--n-text))]" />
                        </div>
                        <div>
                          <h3 className="font-semibold text-[rgb(var(--n-text))] text-sm">
                            {framework.code}
                          </h3>
                          <p className="text-xs text-[rgb(var(--n-muted))]">{framework.version}</p>
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 text-[rgb(var(--n-muted))] opacity-0 group-hover:opacity-100 transition-opacity" />
                    </div>

                    {/* Description */}
                    <p className="mt-3 text-sm text-[rgb(var(--n-text))] line-clamp-2">
                      {framework.description}
                    </p>

                    {/* Stats */}
                    <div className="mt-4 pt-4 border-t border-[rgb(var(--n-stroke-soft))]">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs text-[rgb(var(--n-muted))]">
                          {t("compliance.sectionsAndChecks", "{{sections}} bölüm · {{checks}} kontrol", { sections: framework.totalSections, checks: framework.totalChecks })}
                        </span>
                        <ComplianceBadge percentage={framework.compliancePercentage} size="sm" />
                      </div>
                      <ComplianceProgressBar percentage={framework.compliancePercentage} size="sm" showLabel={false} />
                    </div>
                  </div>

                  {/* Hover overlay for low compliance */}
                  {isLowCompliance && (
                    <div className="absolute top-2 right-2">
                      <span className="px-2 py-1 bg-rose-500 text-white text-xs font-medium rounded-full">
                        Action Required
                      </span>
                    </div>
                  )}
                </Link>
              </motion.div>
            );
          })}
        </div>
      )}

      {/* Framework Detail Modal (for quick preview) */}
      <Modal
        isOpen={!!selectedFramework}
        onClose={() => setSelectedFramework(null)}
        title={selectedFramework?.code || 'Framework'}
      >
        {selectedFramework && (
          <div className="space-y-4">
            <p className="text-sm text-[rgb(var(--n-muted))]">{selectedFramework.description}</p>
            <div className="grid grid-cols-2 gap-4">
              <div className="p-3 rounded-lg bg-[rgb(var(--n-panel-alt))]">
                <p className="text-xs text-[rgb(var(--n-muted))]">Version</p>
                <p className="text-sm font-medium text-[rgb(var(--n-text))]">{selectedFramework.version}</p>
              </div>
              <div className="p-3 rounded-lg bg-[rgb(var(--n-panel-alt))]">
                <p className="text-xs text-[rgb(var(--n-muted))]">Last Updated</p>
                <p className="text-sm font-medium text-[rgb(var(--n-text))]">
                  {new Date(selectedFramework.updatedAt).toLocaleDateString()}
                </p>
              </div>
            </div>
            <Link
              to={`/compliance/${selectedFramework.id}?facilityId=${currentFacility?.id || ''}`}
              className="btn-primary w-full justify-center"
              onClick={() => setSelectedFramework(null)}
            >
              View Details
            </Link>
          </div>
        )}
      </Modal>
    </div>
  );
}
