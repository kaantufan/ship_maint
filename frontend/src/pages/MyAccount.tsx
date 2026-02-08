import { useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { authAPI, maintenanceAPI } from '../services/api';
import { useAuthStore, getRankDisplayName, isAdmin } from '../store/authStore';
import {
    User,
    Mail,
    Shield,
    Ship,
    Lock,
    Loader2,
    CheckCircle,
    XCircle,
    Clock,
    Anchor,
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
            toast.success('Password changed successfully');
            reset();
            setShowPasswordForm(false);
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error || 'Failed to change password');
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
            case 'APPROVED': return 'Approved';
            case 'REJECTED': return 'Rejected';
            default: return 'Pending';
        }
    };

    if (profileLoading) {
        return (
            <div className="flex items-center justify-center h-64">
                <Loader2 className="w-8 h-8 animate-spin text-maritime-600" />
            </div>
        );
    }

    return (
        <div className="max-w-4xl mx-auto space-y-6">
            <h1 className="text-2xl font-bold text-gray-900 dark:text-white">My Account</h1>

            {/* Profile Card */}
            <div className="card p-6">
                <div className="flex items-start gap-6">
                    <div className="w-20 h-20 rounded-full bg-maritime-100 dark:bg-maritime-800 flex items-center justify-center flex-shrink-0">
                        <User className="w-10 h-10 text-maritime-600 dark:text-maritime-300" />
                    </div>
                    <div className="flex-1 min-w-0">
                        <h2 className="text-xl font-semibold text-gray-900 dark:text-white">{user?.name}</h2>
                        <div className="mt-3 space-y-2">
                            <div className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-400">
                                <Mail className="w-4 h-4" />
                                <span>{user?.email}</span>
                            </div>
                            <div className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-400">
                                <Shield className="w-4 h-4" />
                                <span>{user && isAdmin(user) ? 'System Admin' : getRankDisplayName(user?.rank)}</span>
                            </div>
                            <div className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-400">
                                <Anchor className="w-4 h-4" />
                                <span>{user?.companyName}</span>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            {/* Vessel Assignments */}
            <div className="card p-6">
                <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-4 flex items-center gap-2">
                    <Ship className="w-5 h-5" />
                    Assigned Vessels
                </h3>
                {profile?.vesselAssignments && profile.vesselAssignments.length > 0 ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {profile.vesselAssignments.map((a: any) => (
                            <div key={a.vessel.id} className="flex items-center gap-3 p-3 bg-gray-50 dark:bg-gray-700/50 rounded-lg">
                                <Ship className="w-5 h-5 text-maritime-500" />
                                <div>
                                    <p className="font-medium text-gray-900 dark:text-white">{a.vessel.name}</p>
                                    <p className="text-xs text-gray-500">IMO: {a.vessel.imoNumber}</p>
                                </div>
                            </div>
                        ))}
                    </div>
                ) : (
                    <p className="text-sm text-gray-400">No vessel assignments</p>
                )}
            </div>

            {/* Part Assignments */}
            <div className="card p-6">
                <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-4 flex items-center gap-2">
                    <Wrench className="w-5 h-5" />
                    Assigned Parts
                </h3>
                {profile?.partAssignments && profile.partAssignments.length > 0 ? (
                    <div className="flex flex-wrap gap-2">
                        {profile.partAssignments.map((a: any) => (
                            <span key={a.part.id} className="px-3 py-1 bg-gray-100 dark:bg-gray-700 text-sm rounded-full text-gray-700 dark:text-gray-300">
                                {a.part.name}
                            </span>
                        ))}
                    </div>
                ) : (
                    <p className="text-sm text-gray-400">No part assignments</p>
                )}
            </div>

            {/* Change Password */}
            <div className="card p-6">
                <div className="flex items-center justify-between mb-4">
                    <h3 className="text-lg font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                        <Lock className="w-5 h-5" />
                        Password
                    </h3>
                    {!showPasswordForm && (
                        <button
                            onClick={() => setShowPasswordForm(true)}
                            className="btn-secondary text-sm"
                        >
                            Change Password
                        </button>
                    )}
                </div>

                {showPasswordForm && (
                    <form onSubmit={handleSubmit(onPasswordSubmit)} className="space-y-4 max-w-md">
                        <div>
                            <label className="label">Current Password</label>
                            <input
                                type="password"
                                {...register('currentPassword', { required: 'Current password is required' })}
                                className="input"
                                placeholder="Enter current password"
                            />
                            {errors.currentPassword && (
                                <p className="text-sm text-red-500 mt-1">{errors.currentPassword.message}</p>
                            )}
                        </div>
                        <div>
                            <label className="label">New Password</label>
                            <input
                                type="password"
                                {...register('newPassword', {
                                    required: 'New password is required',
                                    minLength: { value: 6, message: 'Minimum 6 characters' }
                                })}
                                className="input"
                                placeholder="Enter new password"
                            />
                            {errors.newPassword && (
                                <p className="text-sm text-red-500 mt-1">{errors.newPassword.message}</p>
                            )}
                        </div>
                        <div>
                            <label className="label">Confirm New Password</label>
                            <input
                                type="password"
                                {...register('confirmPassword', {
                                    required: 'Please confirm your password',
                                    validate: value => value === newPassword || 'Passwords do not match'
                                })}
                                className="input"
                                placeholder="Confirm new password"
                            />
                            {errors.confirmPassword && (
                                <p className="text-sm text-red-500 mt-1">{errors.confirmPassword.message}</p>
                            )}
                        </div>
                        <div className="flex gap-3">
                            <button type="submit" className="btn-primary" disabled={changePasswordMutation.isPending}>
                                {changePasswordMutation.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                                Update Password
                            </button>
                            <button
                                type="button"
                                onClick={() => { setShowPasswordForm(false); reset(); }}
                                className="btn-secondary"
                            >
                                Cancel
                            </button>
                        </div>
                    </form>
                )}
            </div>

            {/* Recent Maintenance Activity */}
            <div className="card p-6">
                <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-4 flex items-center gap-2">
                    <Clock className="w-5 h-5" />
                    My Recent Activity
                </h3>
                {maintenanceLoading ? (
                    <div className="flex justify-center py-8">
                        <Loader2 className="w-6 h-6 animate-spin text-gray-400" />
                    </div>
                ) : myRecords.length === 0 ? (
                    <div className="text-center py-6">
                        <Wrench className="w-8 h-8 mx-auto text-gray-300 mb-2" />
                        <p className="text-gray-500 text-sm">No maintenance records found.</p>
                    </div>
                ) : (
                    <div className="space-y-3">
                        {myRecords.slice(0, 10).map((record: any) => (
                            <div key={record.id} className="flex items-start gap-3 p-3 bg-gray-50 dark:bg-gray-700/50 rounded-lg">
                                {getStatusIcon(record.status)}
                                <div className="flex-1 min-w-0">
                                    <div className="flex items-center gap-2 flex-wrap">
                                        <p className="font-medium text-gray-900 dark:text-white text-sm">
                                            {record.part?.name || 'Unknown Part'}
                                        </p>
                                        <span className={`text-xs px-2 py-0.5 rounded-full ${
                                            record.status === 'APPROVED' ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' :
                                            record.status === 'REJECTED' ? 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400' :
                                            'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400'
                                        }`}>
                                            {getStatusLabel(record.status)}
                                        </span>
                                    </div>
                                    <p className="text-xs text-gray-500 mt-1 truncate">{record.workDescription}</p>
                                    <p className="text-xs text-gray-400 mt-1">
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
