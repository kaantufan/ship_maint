import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { CheckCircle, Circle, ArrowRight, CaretDown, X } from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";
import { useTerminology } from "../hooks/useTerminology";

/**
 * SetupChecklist — Onboarding progress widget for new tenants (Audit S3-T27).
 * Shows up to 5 setup tasks with completion status. Auto-hides when all done.
 * v7.4 A10: collapsible + dismissible (persisted), caller passes REAL counts.
 */
interface SetupChecklistProps {
    facilityCount: number;
    personnelCount: number;
    partsCount: number;
    workOrderCount: number;
    slaCount: number;
}

const COLLAPSED_KEY = "neryth-setup-collapsed";
const DISMISSED_KEY = "neryth-setup-dismissed";

export default function SetupChecklist({ facilityCount, personnelCount, partsCount, workOrderCount, slaCount }: SetupChecklistProps) {
    const { t } = useTranslation();
    const term = useTerminology();
    const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSED_KEY) === "true");
    const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISSED_KEY) === "true");
    const [confirmingDismiss, setConfirmingDismiss] = useState(false);

    const steps = useMemo(() => [
        { key: "facility", done: facilityCount > 0, label: t("onboarding.setup.firstFacility", { defaultValue: "Add your first {{facility}}", facility: term.facility }), to: "/facilities", duration: t("onboarding.setup.duration1m", "1 min") },
        { key: "personnel", done: personnelCount > 0, label: t("onboarding.setup.firstPersonnel", "Invite your first team member"), to: "/personnel", duration: t("onboarding.setup.duration30s", "30 sec") },
        { key: "parts", done: partsCount > 0, label: t("onboarding.setup.firstPart", { defaultValue: "Add your first {{part}}", part: term.part }), to: "/inventory", duration: t("onboarding.setup.duration30s", "30 sec") },
        { key: "wo", done: workOrderCount > 0, label: t("onboarding.setup.firstWO", "Create your first work order"), to: "/work-orders?create=true", duration: t("onboarding.setup.duration1m", "1 min") },
        { key: "sla", done: slaCount > 0, label: t("onboarding.setup.firstSLA", "Configure your first SLA"), to: "/slas", duration: t("onboarding.setup.duration1m", "1 min") },
    ], [t, term.facility, term.part, facilityCount, personnelCount, partsCount, workOrderCount, slaCount]);

    const completedCount = steps.filter((s) => s.done).length;
    const total = steps.length;
    const progress = Math.round((completedCount / total) * 100);

    if (dismissed || completedCount === total) return null;

    const toggleCollapsed = () => {
        setCollapsed((prev) => {
            localStorage.setItem(COLLAPSED_KEY, String(!prev));
            return !prev;
        });
    };

    const dismiss = () => {
        localStorage.setItem(DISMISSED_KEY, "true");
        setDismissed(true);
    };

    return (
        <div className="card p-5">
            <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                    <h3 className="text-base font-semibold text-n-text">{t("onboarding.setup.title", "Complete your setup")}</h3>
                    <p className="text-xs text-n-muted mt-0.5">{t("onboarding.setup.progress", "{{done}}/{{total}} steps completed", { done: completedCount, total })}</p>
                </div>
                <div className="flex items-center gap-1.5 flex-shrink-0">
                    <span className="text-2xl font-bold text-n-accent tabular-nums mr-1">{progress}%</span>
                    <button
                        onClick={toggleCollapsed}
                        aria-label={collapsed ? t("onboarding.setup.expand", "Expand setup guide") : t("onboarding.setup.collapse", "Collapse setup guide")}
                        aria-expanded={!collapsed}
                        className="p-2 rounded-lg text-n-muted hover:text-n-text hover:bg-n-panel-alt transition-colors"
                    >
                        <CaretDown className={`w-4 h-4 transition-transform ${collapsed ? "" : "rotate-180"}`} />
                    </button>
                    {confirmingDismiss ? (
                        <span className="flex items-center gap-1.5 text-xs">
                            <button onClick={dismiss} className="px-2 py-1.5 rounded-lg bg-n-crit/10 text-n-crit font-medium hover:bg-n-crit/20 transition-colors">
                                {t("onboarding.setup.dismissConfirm", "Hide")}
                            </button>
                            <button onClick={() => setConfirmingDismiss(false)} className="px-2 py-1.5 rounded-lg text-n-muted hover:bg-n-panel-alt transition-colors">
                                {t("common.cancel", "Cancel")}
                            </button>
                        </span>
                    ) : (
                        <button
                            onClick={() => setConfirmingDismiss(true)}
                            aria-label={t("onboarding.setup.dismiss", "Hide setup guide")}
                            className="p-2 rounded-lg text-n-muted hover:text-n-text hover:bg-n-panel-alt transition-colors"
                        >
                            <X className="w-4 h-4" />
                        </button>
                    )}
                </div>
            </div>
            <div className="w-full h-1.5 bg-n-panel-alt rounded-full overflow-hidden mt-4">
                <div className="h-full bg-n-accent transition-all duration-300" style={{ width: `${progress}%` }} />
            </div>
            {!collapsed && (
                <ul className="space-y-2 mt-4">
                    {steps.map((s) => (
                        <li key={s.key}>
                            <Link
                                to={s.to}
                                className={`flex items-center gap-3 px-3 py-2 rounded-lg transition-colors min-h-[44px] ${s.done ? "" : "hover:bg-n-panel-alt"}`}
                            >
                                {s.done ? <CheckCircle weight="fill" className="w-5 h-5 text-n-ok flex-shrink-0" /> : <Circle className="w-5 h-5 text-n-muted flex-shrink-0" />}
                                <span className={`flex-1 text-sm ${s.done ? "text-n-muted" : "text-n-text"}`}>{s.label}</span>
                                {!s.done && <span className="text-xs text-n-muted">{s.duration}</span>}
                                {!s.done && <ArrowRight className="w-4 h-4 text-n-muted flex-shrink-0" />}
                            </Link>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
