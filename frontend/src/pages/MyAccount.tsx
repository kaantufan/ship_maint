import { useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { authAPI, maintenanceAPI } from '../services/api';
import { useAuthStore, getRankDisplayName, isAdmin } from '../store/authStore';
import HintButton from '../components/HintButton';
import {
    User,
    Mail,
    Shield,
    Building2,
    Lock,
    Loader2,
    CheckCircle,
    XCircle,
    Clock,
    Briefcase,
    Wrench
} from 'lucide-react';
import { format } from 'date-fns';
import toast from 'react-hot-toast';

interface ChangePasswordForm {
    currentPassword: string;
    newPassword: string;
    confirmPassword: string;
}

export default function MyAccount() {
    const { user } = useAuthStore();
    const [showPasswordForm, setShowPasswordForm] = useState(false);

    const { register, handleSubmit, reset, watch, formState: { errors } } = useForm<ChangePasswordForm>();
    const newPassword = watch('newPassword');

    // Fetch full profile with assignments
    const { data: profileData, isLoading: profileLoading } = useQuery({
        queryKey: ['my-profile'],
        queryFn: () => authAPI.me()
    });

    // Fetch user's recent maintenance records
    const { data: maintenanceData, isLoading: maintenanceLoading } = useQuery({
        queryKey: ['my-maintenance'],
        queryFn: () => maintenanceAPI.getAll({ limit: 20 })
    });

    const changePasswordMutation = useMutation({
        mutationFn: (data: { currentPassword: string; newPassword: string }) =>
            authAPI.changePassword(data.currentPassword, data.newPassword),
        onSuccess: () => {
            toast.success('Şifre başarıyla değiştirildi');
            reset();
            setShowPasswordForm(false);
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error || 'Şifre değiştirme başarısız');
        }
    });

    const onPasswordSubmit = (data: ChangePasswordForm) => {
        changePasswordMutation.mutate({
            currentPassword: data.currentPassword,
            newPassword: data.newPassword
        });
    };

    const profile = profileData?.data;
    const maintenanceRecords = maintenanceData?.data || [];

    // Filter to only current user's records
    const myRecords = maintenanceRecords.filter((r: any) => r.performedById === user?.id);

    const getStatusIcon = (status: string) => {
        switch (status) {
            case 'APPROVED': return <CheckCircle className="w-4 h-4 text-green-500" />;
            case 'REJECTED': return <XCircle className="w-4 h-4 text-red-500" />;
            default: return <Clock className="w-4 h-4 text-yellow-500" />;
        }
    };

    const getStatusLabel = (status: string) => {
        switch (status) {
            case 'APPROVED': return 'Onaylandı';
            case 'REJECTED': return 'Reddedildi';
            default: return 'Beklemede';
        }
    };

    if (profileLoading) {
        return (
            <div className="max-w-4xl mx-auto space-y-6">
                <div className="skeleton h-8 w-48 rounded-lg" />
                <div className="card p-6">
                    <div className="flex items-start gap-6">
                        <div className="skeleton w-20 h-20 rounded-full" />
                        <div className="flex-1 space-y-3">
                            <div className="skeleton h-6 w-48 rounded" />
                            <div className="skeleton h-4 w-64 rounded" />
                            <div className="skeleton h-4 w-40 rounded" />
                        </div>
                    </div>
                </div>
                <div className="card p-6">
                    <div className="skeleton h-6 w-40 rounded mb-4" />
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {[1, 2].map(i => <div key={i} className="skeleton h-16 rounded-lg" />)}
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="max-w-4xl mx-auto space-y-6">
            <div className="flex items-center gap-2">
                <h1 className="page-title">Hesabım</h1>
                <HintButton hint="Profil bilgilerinizi, tesis atamalarınızı ve son aktivitelerinizi buradan görüntüleyebilirsiniz. Şifrenizi de bu sayfadan değiştirebilirsiniz." />
            </div>

            {/* Profile Card */}
            <div className="card p-6">
                <div className="flex items-start gap-6">
                    <div className="w-20 h-20 rounded-full bg-primary-100 dark:bg-primary-900/30 flex items-center justify-center flex-shrink-0">
                        <User className="w-10 h-10 text-primary-700 dark:text-primary-400" />
                    </div>
                    <div className="flex-1 min-w-0">
                        <h2 className="text-xl font-semibold text-stone-900 dark:text-white">{user?.name}</h2>
                        <div className="mt-3 space-y-2">
                            <div className="flex items-center gap-2 text-sm text-stone-600 dark:text-stone-400">
                                <Mail className="w-4 h-4" />
                                <span>{user?.email}</span>
                            </div>
                            <div className="flex items-center gap-2 text-sm text-stone-600 dark:text-stone-400">
                                <Shield className="w-4 h-4" />
                                <span>{user && isAdmin(user) ? 'Sistem Yöneticisi' : getRankDisplayName(user?.rank)}</span>
                            </div>
                            <div className="flex items-center gap-2 text-sm text-stone-600 dark:text-stone-400">
                                <Briefcase className="w-4 h-4" />
                                <span>{user?.companyName}</span>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            {/* Facility Assignments */}
            <div className="card p-6">
                <h3 className="text-lg font-semibold text-stone-900 dark:text-white mb-4 flex items-center gap-2">
                    <Building2 className="w-5 h-5" />
                    Atanmış Tesisler
                </h3>
                {profile?.facilityAssignments && profile.facilityAssignments.length > 0 ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {profile.facilityAssignments.map((a: any) => (
                            <div key={a.facility.id} className="flex items-center gap-3 p-3 bg-stone-50 dark:bg-zinc-700/50 rounded-lg">
                                <Building2 className="w-5 h-5 text-primary-500" />
                                <div>
                                    <p className="font-medium text-stone-900 dark:text-white">{a.facility.name}</p>
                                    <p className="text-xs text-stone-500">{a.facility.identifier || ''}</p>
                                </div>
                            </div>
                        ))}
                    </div>
                ) : (
                    <p className="text-sm text-stone-400">Atanmış tesis yok</p>
                )}
            </div>

            {/* Part Assignments */}
            <div className="card p-6">
                <h3 className="text-lg font-semibold text-stone-900 dark:text-white mb-4 flex items-center gap-2">
                    <Wrench className="w-5 h-5" />
                    Atanmış Parçalar
                </h3>
                {profile?.partAssignments && profile.partAssignments.length > 0 ? (
                    <div className="flex flex-wrap gap-2">
                        {profile.partAssignments.map((a: any) => (
                            <span key={a.part.id} className="px-3 py-1.5 bg-primary-50 dark:bg-primary-900/20 text-sm rounded-full text-primary-700 dark:text-primary-300 border border-primary-200 dark:border-primary-800">
                                {a.part.name}
                            </span>
                        ))}
                    </div>
                ) : (
                    <p className="text-sm text-stone-400">Atanmış parça yok</p>
                )}
            </div>

            {/* Change Password */}
            <div className="card p-6">
                <div className="flex items-center justify-between mb-4">
                    <h3 className="text-lg font-semibold text-stone-900 dark:text-white flex items-center gap-2">
                        <Lock className="w-5 h-5" />
                        Şifre
                    </h3>
                    {!showPasswordForm && (
                        <button
                            onClick={() => setShowPasswordForm(true)}
                            className="btn-secondary text-sm"
                        >
                            Şifre Değiştir
                        </button>
                    )}
                </div>

                {showPasswordForm && (
                    <form onSubmit={handleSubmit(onPasswordSubmit)} className="space-y-4 max-w-md">
                        <div>
                            <label className="label">Mevcut Şifre</label>
                            <input
                                type="password"
                                {...register('currentPassword', { required: 'Mevcut şifre gereklidir' })}
                                className="input"
                                placeholder="Mevcut şifrenizi girin"
                            />
                            {errors.currentPassword && (
                                <p className="text-sm text-red-500 mt-1">{errors.currentPassword.message}</p>
                            )}
                        </div>
                        <div>
                            <label className="label">Yeni Şifre</label>
                            <input
                                type="password"
                                {...register('newPassword', {
                                    required: 'Yeni şifre gereklidir',
                                    minLength: { value: 6, message: 'En az 6 karakter olmalıdır' }
                                })}
                                className="input"
                                placeholder="Yeni şifrenizi girin"
                            />
                            {errors.newPassword && (
                                <p className="text-sm text-red-500 mt-1">{errors.newPassword.message}</p>
                            )}
                        </div>
                        <div>
                            <label className="label">Yeni Şifre (Tekrar)</label>
                            <input
                                type="password"
                                {...register('confirmPassword', {
                                    required: 'Lütfen şifrenizi onaylayın',
                                    validate: value => value === newPassword || 'Şifreler eşleşmiyor'
                                })}
                                className="input"
                                placeholder="Yeni şifrenizi tekrar girin"
                            />
                            {errors.confirmPassword && (
                                <p className="text-sm text-red-500 mt-1">{errors.confirmPassword.message}</p>
                            )}
                        </div>
                        <div className="flex gap-3">
                            <button type="submit" className="btn-primary" disabled={changePasswordMutation.isPending}>
                                {changePasswordMutation.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                                Şifreyi Güncelle
                            </button>
                            <button
                                type="button"
                                onClick={() => { setShowPasswordForm(false); reset(); }}
                                className="btn-secondary"
                            >
                                İptal
                            </button>
                        </div>
                    </form>
                )}
            </div>

            {/* Recent Maintenance Activity */}
            <div className="card p-6">
                <h3 className="text-lg font-semibold text-stone-900 dark:text-white mb-4 flex items-center gap-2">
                    <Clock className="w-5 h-5" />
                    Son Aktivitelerim
                </h3>
                {maintenanceLoading ? (
                    <div className="flex justify-center py-8">
                        <Loader2 className="w-6 h-6 animate-spin text-stone-400" />
                    </div>
                ) : myRecords.length === 0 ? (
                    <div className="text-center py-6">
                        <Wrench className="w-8 h-8 mx-auto text-stone-300 mb-2" />
                        <p className="text-stone-500 text-sm">Bakım kaydı bulunamadı.</p>
                    </div>
                ) : (
                    <div className="space-y-3">
                        {myRecords.slice(0, 10).map((record: any) => (
                            <div key={record.id} className="flex items-start gap-3 p-3 bg-stone-50 dark:bg-zinc-700/50 rounded-lg">
                                {getStatusIcon(record.status)}
                                <div className="flex-1 min-w-0">
                                    <div className="flex items-center gap-2 flex-wrap">
                                        <p className="font-medium text-stone-900 dark:text-white text-sm">
                                            {record.part?.name || 'Bilinmeyen Parça'}
                                        </p>
                                        <span className={`text-xs px-2 py-0.5 ${
                                            record.status === 'APPROVED' ? 'badge-success' :
                                            record.status === 'REJECTED' ? 'badge-danger' :
                                            'badge-warning'
                                        }`}>
                                            {getStatusLabel(record.status)}
                                        </span>
                                    </div>
                                    <p className="text-xs text-stone-500 mt-1 truncate">{record.workDescription}</p>
                                    <p className="text-xs text-stone-400 mt-1">
                                        {format(new Date(record.performedDate), 'MMM d, yyyy')}
                                    </p>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}
