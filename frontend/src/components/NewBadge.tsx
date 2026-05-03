import { useTranslation } from "react-i18next";

/**
 * NewBadge — small "Yeni" badge next to recently-released features (Audit S3-T33).
 * Caller controls visibility (e.g. via featureRelease date check).
 */
interface NewBadgeProps {
    className?: string;
}

export default function NewBadge({ className = "" }: NewBadgeProps) {
    const { t } = useTranslation();
    return (
        <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide bg-n-accent/15 text-n-accent ${className}`}>
            {t("common.new", "Yeni")}
        </span>
    );
}
