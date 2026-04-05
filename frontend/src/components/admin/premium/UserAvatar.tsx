import { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import ActivityPulse from './ActivityPulse';
import { formatDistanceToNow } from 'date-fns';
import type { FC } from 'react';

interface UserAvatarProps {
    name: string;
    email?: string;
    avatarUrl?: string;
    online?: boolean;
    lastSeen?: Date;
    size?: 'sm' | 'md' | 'lg';
    showStatus?: boolean;
    className?: string;
}

const sizeMap = {
    sm: { avatar: 32, text: 'text-xs', subtext: 'text-[10px]' },
    md: { avatar: 40, text: 'text-sm', subtext: 'text-xs' },
    lg: { avatar: 48, text: 'text-base', subtext: 'text-sm' },
};

function getInitials(name: string): string {
    return name
        .split(' ')
        .map((n) => n[0])
        .join('')
        .toUpperCase()
        .slice(0, 2);
}

function generateAvatarColor(name: string): string {
    const colors = [
        'from-amber-500 to-orange-600',
        'from-emerald-500 to-teal-600',
        'from-blue-500 to-indigo-600',
        'from-purple-500 to-pink-600',
        'from-rose-500 to-red-600',
    ];
    const index = name.charCodeAt(0) % colors.length;
    return colors[index];
}

const UserAvatar: FC<UserAvatarProps> = ({
    name,
    email,
    avatarUrl,
    online = false,
    lastSeen,
    size = 'md',
    showStatus = true,
    className = '',
}) => {
    const [showTooltip, setShowTooltip] = useState(false);
    const [imageError, setImageError] = useState(false);
    const { avatar, text, subtext } = sizeMap[size];
    const gradient = generateAvatarColor(name);
    const initials = getInitials(name);

    const statusText = online
        ? 'Online'
        : lastSeen
            ? `Last seen ${formatDistanceToNow(lastSeen, { addSuffix: true })}`
            : 'Offline';

    return (
        <div
            className={`relative inline-flex items-center gap-3 ${className}`}
            onMouseEnter={() => setShowTooltip(true)}
            onMouseLeave={() => setShowTooltip(false)}
        >
            <div className="relative">
                {avatarUrl && !imageError ? (
                    <img
                        src={avatarUrl}
                        alt={name}
                        className="rounded-full object-cover border-2 border-white/10"
                        style={{ width: avatar, height: avatar }}
                        onError={() => setImageError(true)}
                    />
                ) : (
                    <div
                        className={`rounded-full bg-gradient-to-br ${gradient} flex items-center justify-center text-white font-semibold border-2 border-white/10`}
                        style={{ width: avatar, height: avatar }}
                    >
                        {initials}
                    </div>
                )}

                {/* Status indicator */}
                {showStatus && (
                    <div className="absolute -bottom-0.5 -right-0.5">
                        <ActivityPulse active={online} size={size === 'sm' ? 'sm' : 'md'} />
                    </div>
                )}
            </div>

            {/* Name/Email display */}
            {(name || email) && (
                <div className="flex flex-col">
                    {name && <span className={`${text} font-medium text-zinc-200`}>{name}</span>}
                    {email && <span className={`${subtext} text-zinc-500`}>{email}</span>}
                </div>
            )}

            {/* Tooltip */}
            <AnimatePresence>
                {showTooltip && (lastSeen || online !== undefined) && (
                    <motion.div
                        initial={{ opacity: 0, y: 5, scale: 0.95 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 5, scale: 0.95 }}
                        transition={{ duration: 0.15 }}
                        className="
                            absolute -bottom-10 left-1/2 -translate-x-1/2
                            px-2 py-1 rounded-md
                            bg-zinc-900 border border-white/10
                            text-xs text-zinc-300 whitespace-nowrap
                            z-50
                        "
                    >
                        {statusText}
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};

export default UserAvatar;
export type { UserAvatarProps };
