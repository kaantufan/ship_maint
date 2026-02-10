import { useState, useRef, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { notificationsAPI } from '../services/api';
import { Bell, Check, CheckCheck, Trash2, AlertTriangle, Clock, CheckCircle, XCircle, Info } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { motion, AnimatePresence } from 'framer-motion';

const NOTIFICATION_ICONS: Record<string, typeof Bell> = {
    MAINTENANCE_DUE: Clock,
    MAINTENANCE_OVERDUE: AlertTriangle,
    MAINTENANCE_APPROVED: CheckCircle,
    MAINTENANCE_REJECTED: XCircle,
    SYSTEM_ALERT: Info
};

const NOTIFICATION_COLORS: Record<string, string> = {
    MAINTENANCE_DUE: 'text-amber-500 bg-stone-100 dark:bg-zinc-700/40',
    MAINTENANCE_OVERDUE: 'text-red-500 bg-stone-100 dark:bg-zinc-700/40',
    MAINTENANCE_APPROVED: 'text-green-500 bg-stone-100 dark:bg-zinc-700/40',
    MAINTENANCE_REJECTED: 'text-red-500 bg-stone-100 dark:bg-zinc-700/40',
    SYSTEM_ALERT: 'text-blue-500 bg-stone-100 dark:bg-zinc-700/40'
};

export default function NotificationBell() {
    const [isOpen, setIsOpen] = useState(false);
    const dropdownRef = useRef<HTMLDivElement>(null);
    const queryClient = useQueryClient();

    // Queries
    const { data: unreadData } = useQuery({
        queryKey: ['notifications-unread-count'],
        queryFn: () => notificationsAPI.getUnreadCount(),
        refetchInterval: 30000 // Check every 30 seconds
    });

    const { data: notificationsData, isLoading } = useQuery({
        queryKey: ['notifications'],
        queryFn: () => notificationsAPI.getAll({ limit: 15 }),
        enabled: isOpen, // Only fetch when dropdown is open
        refetchInterval: isOpen ? 15000 : false
    });

    // Mutations
    const markReadMutation = useMutation({
        mutationFn: (id: string) => notificationsAPI.markAsRead(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['notifications'] });
            queryClient.invalidateQueries({ queryKey: ['notifications-unread-count'] });
        }
    });

    const markAllReadMutation = useMutation({
        mutationFn: () => notificationsAPI.markAllRead(),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['notifications'] });
            queryClient.invalidateQueries({ queryKey: ['notifications-unread-count'] });
        }
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => notificationsAPI.delete(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['notifications'] });
            queryClient.invalidateQueries({ queryKey: ['notifications-unread-count'] });
        }
    });

    // Close dropdown on outside click
    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
                setIsOpen(false);
            }
        };
        if (isOpen) {
            document.addEventListener('mousedown', handleClickOutside);
        }
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, [isOpen]);

    const unreadCount = unreadData?.data?.count || 0;
    const notifications = notificationsData?.data || [];

    return (
        <div className="relative" ref={dropdownRef}>
            {/* Bell Button */}
            <button
                onClick={() => setIsOpen(!isOpen)}
                className="relative p-2 text-stone-500 hover:text-zinc-800 dark:hover:text-stone-200 hover:bg-stone-100/80 dark:hover:bg-zinc-700/50 rounded-lg transition-all duration-200"
            >
                <Bell className="w-5 h-5" />
                {unreadCount > 0 && (
                    <span className="absolute -top-0.5 -right-0.5 w-5 h-5 bg-accent-500 text-white text-[10px] font-bold rounded-full flex items-center justify-center shadow-sm animate-pulse">
                        {unreadCount > 9 ? '9+' : unreadCount}
                    </span>
                )}
            </button>

            {/* Dropdown */}
            <AnimatePresence>
                {isOpen && (
                    <motion.div
                        initial={{ opacity: 0, y: 8, scale: 0.96 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 8, scale: 0.96 }}
                        transition={{ duration: 0.15 }}
                        className="absolute right-0 mt-2 w-96 max-h-[480px] bg-white dark:bg-zinc-800 rounded-lg shadow-elevated border border-stone-200 dark:border-zinc-700 overflow-hidden z-50"
                    >
                        {/* Header */}
                        <div className="flex items-center justify-between px-4 py-3 border-b border-stone-100 dark:border-zinc-700">
                            <h3 className="font-semibold text-stone-900 dark:text-white text-sm">
                                Bildirimler
                                {unreadCount > 0 && (
                                    <span className="ml-2 text-xs bg-red-100 dark:bg-red-900/30 text-red-600 dark:text-red-400 px-2 py-0.5 rounded-full">
                                        {unreadCount} yeni
                                    </span>
                                )}
                            </h3>
                            {unreadCount > 0 && (
                                <button
                                    onClick={() => markAllReadMutation.mutate()}
                                    className="text-xs text-primary-700 hover:text-primary-700 font-medium flex items-center gap-1"
                                >
                                    <CheckCheck className="w-3.5 h-3.5" />
                                    Tümünü okundu işaretle
                                </button>
                            )}
                        </div>

                        {/* Notification List */}
                        <div className="overflow-y-auto max-h-[380px] divide-y divide-stone-100 dark:divide-zinc-700/50">
                            {isLoading ? (
                                <div className="p-8 text-center text-sm text-stone-400">
                                    Yükleniyor...
                                </div>
                            ) : notifications.length === 0 ? (
                                <div className="p-8 text-center">
                                    <Bell className="w-8 h-8 mx-auto text-stone-300 mb-2" />
                                    <p className="text-sm text-stone-400">Bildirim yok</p>
                                </div>
                            ) : (
                                notifications.map((notif: any) => {
                                    const IconComponent = NOTIFICATION_ICONS[notif.type] || Bell;
                                    const colorClass = NOTIFICATION_COLORS[notif.type] || 'text-stone-500 bg-stone-50';

                                    return (
                                        <div
                                            key={notif.id}
                                            className={`px-4 py-3 hover:bg-stone-50 dark:hover:bg-zinc-700/30 transition-colors ${
                                                !notif.isRead ? 'bg-primary-50/30 dark:bg-primary-900/10' : ''
                                            }`}
                                        >
                                            <div className="flex gap-3">
                                                <div className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${colorClass}`}>
                                                    <IconComponent className="w-4 h-4" />
                                                </div>
                                                <div className="flex-1 min-w-0">
                                                    <p className={`text-sm ${!notif.isRead ? 'font-semibold text-stone-900 dark:text-white' : 'text-stone-700 dark:text-stone-300'}`}>
                                                        {notif.title}
                                                    </p>
                                                    <p className="text-xs text-stone-500 mt-0.5 line-clamp-2">
                                                        {notif.message}
                                                    </p>
                                                    <p className="text-[11px] text-stone-400 mt-1">
                                                        {formatDistanceToNow(new Date(notif.createdAt), { addSuffix: true })}
                                                    </p>
                                                </div>
                                                <div className="flex items-start gap-1 flex-shrink-0">
                                                    {!notif.isRead && (
                                                        <button
                                                            onClick={(e) => { e.stopPropagation(); markReadMutation.mutate(notif.id); }}
                                                            className="p-1 text-stone-400 hover:text-green-600 rounded"
                                                            title="Okundu işaretle"
                                                        >
                                                            <Check className="w-3.5 h-3.5" />
                                                        </button>
                                                    )}
                                                    <button
                                                        onClick={(e) => { e.stopPropagation(); deleteMutation.mutate(notif.id); }}
                                                        className="p-1 text-stone-400 hover:text-red-500 rounded"
                                                        title="Sil"
                                                    >
                                                        <Trash2 className="w-3.5 h-3.5" />
                                                    </button>
                                                </div>
                                            </div>
                                        </div>
                                    );
                                })
                            )}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
}
