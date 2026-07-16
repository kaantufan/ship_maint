import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { tenantsAPI } from '../../services/adminApi';

interface AdminScopeSelectorProps {
    companyId: string;
    onCompanyChange: (value: string) => void;
}

export default function AdminScopeSelector({ companyId, onCompanyChange }: AdminScopeSelectorProps) {
    const { t } = useTranslation();
    const tenants = useQuery({ queryKey: ['admin', 'activity', 'companies'], queryFn: () => tenantsAPI.getAll({ page: 1, pageSize: 100 }) });
    const companies = tenants.data?.data ?? tenants.data ?? [];
    return (
        <label className="min-w-0 flex-1">
            <span className="label">{t('admin.activity.company')}</span>
            <select className="select mt-2 w-full" value={companyId} onChange={(event) => onCompanyChange(event.target.value)}>
                <option value="">{t('admin.activity.allCompanies')}</option>
                {companies.map((company: { id: string; name: string }) => <option key={company.id} value={company.id}>{company.name}</option>)}
            </select>
        </label>
    );
}
