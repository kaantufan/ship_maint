import { useTranslation } from 'react-i18next';
import { activityEventCodes } from '../../lib/activityEventLabels';
import AdminScopeSelector from './AdminScopeSelector';

interface Props { companyId: string; eventCode: string; userId: string; onChange: (key: string, value: string) => void; }

export default function AdminActivityFilters({ companyId, eventCode, userId, onChange }: Props) {
    const { t } = useTranslation();
    return (
        <div className="flex flex-col gap-3 border-b border-n-border p-5 lg:flex-row lg:items-end">
            <AdminScopeSelector companyId={companyId} onCompanyChange={(value) => onChange('companyId', value)} />
            <label className="min-w-0 flex-1"><span className="label">{t('admin.activity.user')}</span><input className="input mt-2 w-full" value={userId} onChange={(event) => onChange('userId', event.target.value)} placeholder={t('admin.activity.userPlaceholder')} /></label>
            <label className="min-w-0 flex-1"><span className="label">{t('admin.activity.eventType')}</span><select className="select mt-2 w-full" value={eventCode} onChange={(event) => onChange('eventCode', event.target.value)}><option value="">{t('admin.activity.allEvents')}</option>{activityEventCodes.map((code) => <option key={code} value={code}>{code}</option>)}</select></label>
        </div>
    );
}
