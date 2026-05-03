import { useMemo } from "react";
import { Link } from "react-router-dom";
import { CheckCircle, Circle, ArrowRight } from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";
import { useTerminology } from "../hooks/useTerminology";

/**
 * SetupChecklist — Onboarding progress widget for new tenants (Audit S3-T27).
 * Shows up to 5 setup tasks with completion status. Auto-hides when all done.
 * Caller passes counts; component decides which steps are complete.
 */
interface SetupChecklistProps {
    facilityCount: number;
    personnelCount: number;
    partsCount: number;
    workOrderCount: number;
    slaCount: number;
}

export default function SetupChecklist({ facilityCount, personnelCount, partsCount, workOrderCount, slaCount }: SetupChecklistProps) {
    const { t } = useTranslation();
    const term = useTerminology();

    const steps = useMemo(() => [
        { key: "facility", done: facilityCount > 0, label: t("onboarding.setup.firstFacility", { defaultValue: "İlk {{facility}}", facility: term.facility }), to: "/facilities", duration: t("onboarding.setup.duration1m", "1 dk") },
        { key: "personnel", done: personnelCount > 0, label: t("onboarding.setup.firstPersonnel", "İlk personeli davet et"), to: "/personnel", duration: t("onboarding.setup.duration30s", "30 sn") },
        { key: "parts", done: partsCount > 0, label: t("onboarding.setup.firstPart", { defaultValue: "İlk {{part}}", part: term.part }), to: "/inventory", duration: t("onboarding.setup.duration30s", "30 sn") },
        { key: "wo", done: workOrderCount > 0, label: t("onboarding.setup.firstWO", "İlk iş emrini oluştur"), to: "/work-orders", duration: t("onboarding.setup.duration1m", "1 dk") },
        { key: "sla", done: slaCount > 0, label: t("onboarding.setup.firstSLA", "İlk SLA yapılandır"), to: "/slas", duration: t("onboarding.setup.duration1m", "1 dk") },
    ], [t, term.facility, term.part, facilityCount, personnelCount, partsCount, workOrderCount, slaCount]);

    const completedCount = steps.filter((s) => s.done).length;
    const total = steps.length;
    const progress = Math.round((completedCount / total) * 100);

    if (completedCount === total) return null;

    return (
        <div className="card p-5">
            <div className="flex items-center justify-between mb-4">
                <div>
                    <h3 className="text-base font-semibold text-n-text">{t("onboarding.setup.title", "Kurulumu Tamamla")}</h3>
                    <p className="text-xs text-n-muted mt-0.5">{t("onboarding.setup.progress", "{{done}}/{{total}} adım tamamlandı", { done: completedCount, total })}</p>
                </div>
                <div className="flex items-center gap-2">
                    <span className="text-2xl font-bold text-n-accent tabular-nums">{progress}%</span>
                </div>
            </div>
            <div className="w-full h-1.5 bg-n-panel-alt rounded-full overflow-hidden mb-4">
                <div className="h-full bg-n-accent transition-all duration-300" style={{ width: `${progress}%` }} />
            </div>
            <ul className="space-y-2">
                {steps.map((s) => (
                    <li key={s.key}>
                        <Link
                            to={s.to}
                            className={`flex items-center gap-3 px-3 py-2 rounded-lg transition-colors min-h-[44px] ${s.done ? "text-n-muted/60" : "hover:bg-n-panel-alt"}`}
                        >
                            {s.done ? <CheckCircle weight="fill" className="w-5 h-5 text-n-ok flex-shrink-0" /> : <Circle className="w-5 h-5 text-n-muted flex-shrink-0" />}
                            <span className={`flex-1 text-sm ${s.done ? "line-through" : "text-n-text"}`}>{s.label}</span>
                            <span className="text-xs text-n-muted/60">{s.duration}</span>
                            {!s.done && <ArrowRight className="w-4 h-4 text-n-muted flex-shrink-0" />}
                        </Link>
                    </li>
                ))}
            </ul>
        </div>
    );
}
