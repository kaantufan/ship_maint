import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { motion, AnimatePresence } from 'framer-motion';
import { WifiSlash as WifiOff, WifiHigh as Wifi, ArrowsClockwise as RefreshCw } from '@phosphor-icons/react';
import { useNetworkStatus } from '../hooks/useNetworkStatus';
import { Card } from './ui';
import { triggerManualSync, getOfflineStats } from '../db/syncEngine';
import { useAuthStore } from '../store/authStore';

export default function OfflineBanner() {
  const { t } = useTranslation();
  const { isOnline, wasOffline } = useNetworkStatus();
  const user = useAuthStore((s) => s.user);
  
  const [pendingCount, setPendingCount] = useState(0);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [failedCount, setFailedCount] = useState(0);

  // Reserved for expanded offline details view
  void showDetails;
  void setShowDetails;
  void failedCount;

  useEffect(() => {
    if (!user?.companyId) return;

    const checkPending = async () => {
      const stats = await getOfflineStats(user.companyId);
      setPendingCount(stats.pending);
      setFailedCount(stats.failed);
    };

    checkPending();
    const interval = setInterval(checkPending, 5000);

    return () => clearInterval(interval);
  }, [user?.companyId]);

  useEffect(() => {
    if (isOnline && wasOffline && user?.companyId && pendingCount > 0) {
      handleSync();
    }
  }, [isOnline, wasOffline, user?.companyId, pendingCount]);

  const handleSync = useCallback(async () => {
    if (!user?.companyId || isSyncing) return;
    
    setIsSyncing(true);
    setSyncMessage(null);
    
    const result = await triggerManualSync(user.companyId);
    
    setSyncMessage(result.message);
    setIsSyncing(false);
    
    const stats = await getOfflineStats(user.companyId);
    setPendingCount(stats.pending);
    setFailedCount(stats.failed);
    
    setTimeout(() => setSyncMessage(null), 3000);
  }, [user?.companyId, isSyncing]);

  const showBanner = !isOnline || pendingCount > 0 || syncMessage;
  const showReconnected = wasOffline && isOnline && !syncMessage && !pendingCount;

  if (!showBanner && !showReconnected) return null;

  return (
    <AnimatePresence>
      {showBanner && (
        <motion.div
          className="fixed bottom-4 left-4 right-4 md:left-auto md:right-4 md:w-96 z-[60]"
          initial={{ y: 100, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: 100, opacity: 0 }}
        >
          <Card 
            variant="elevated" 
            className={`border-l-4 ${
              isOnline 
                ? pendingCount > 0 
                  ? 'border-l-[rgb(var(--n-warn))]' 
                  : 'border-l-[rgb(var(--n-ok))]' 
                : 'border-l-[rgb(var(--n-crit))]'
            }`}
          >
            <div className="p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  {isOnline ? (
                    <Wifi className={`w-5 h-5 ${pendingCount > 0 ? 'text-[rgb(var(--n-warn))]' : 'text-[rgb(var(--n-ok))]'}`} />
                  ) : (
                    <WifiOff className="w-5 h-5 text-[rgb(var(--n-crit))]" />
                  )}
                  <span className={`font-medium ${
                    isOnline 
                      ? pendingCount > 0 ? 'text-[rgb(var(--n-warn))]' : 'text-[rgb(var(--n-ok))]' 
                      : 'text-[rgb(var(--n-crit))]'
                  }`}>
                    {isOnline 
                      ? pendingCount > 0 ? t('offline.syncPending') : t('offline.online') 
                      : t('offline.offline')
                    }
                  </span>
                </div>
              </div>
              {pendingCount > 0 && (
                <p className="text-xs text-n-muted">
                  {t('offline.pendingActions', { count: pendingCount })}
                </p>
              )}
              {syncMessage && (
                <p className="text-xs text-n-muted">{syncMessage}</p>
              )}
            </div>
          </Card>
        </motion.div>
      )}
      {showReconnected && (
        <motion.div
          className="fixed top-0 left-0 right-0 z-[60] flex items-center justify-center gap-2 py-2 bg-[rgb(var(--n-ok))] text-white text-sm font-medium"
          initial={{ y: -50, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: -50, opacity: 0 }}
          transition={{ type: 'spring', damping: 25, stiffness: 300 }}
          style={{ paddingTop: 'max(env(safe-area-inset-top, 0px), 0.625rem)' }}
        >
          <Wifi className="w-4 h-4 flex-shrink-0" />
          <span>Connection re-established</span>
          <RefreshCw className="w-3.5 h-3.5 animate-spin ml-1" />
        </motion.div>
      )}
    </AnimatePresence>
  );
}