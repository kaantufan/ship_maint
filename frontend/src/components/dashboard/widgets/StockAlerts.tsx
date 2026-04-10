import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Card, Badge, Button } from '../../ui';
import { WidgetProps } from '../types';
import { useFacilityStore } from '../../../store/facilityStore';
import { inventoryAPI } from '../../../services/api';
import { CircleNotch as Loader2, Package as PackageX, ShoppingCart, ArrowRight } from '@phosphor-icons/react';
import { useNavigate } from 'react-router-dom';

interface StockAlert {
  id: string;
  name: string;
  currentQuantity: number;
  minStock: number;
  recommendedOrder: number;
  location?: string;
}

export default function StockAlerts({ config, className }: WidgetProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const currentFacility = useFacilityStore((s) => s.currentFacility);
  
  const { data, isLoading } = useQuery({
    queryKey: ['lowStock', currentFacility?.id],
    queryFn: () => inventoryAPI.getLowStock(),
    refetchInterval: 300000
  });

  if (isLoading) {
    return (
      <Card variant="elevated" className={`h-full flex items-center justify-center ${className}`}>
        <Loader2 className="w-6 h-6 animate-spin text-[rgb(var(--n-accent))]" />
      </Card>
    );
  }

  const alerts: StockAlert[] = data?.data || [];

  return (
    <Card variant="elevated" className={`h-full flex flex-col ${className}`}>
      <div className="p-4 border-b border-[rgb(var(--n-border))]/30">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <PackageX className="w-5 h-5 text-[rgb(var(--n-warn))]" />
            <div>
              <h3 className="text-sm font-semibold text-[rgb(var(--n-text-0))]">
                {t('dashboard.widgets.stockAlerts.title')}
              </h3>
              <p className="text-xs text-[rgb(var(--n-muted))]">
                {t('dashboard.widgets.stockAlerts.subtitle')}
              </p>
            </div>
          </div>
          {alerts.length > 0 && (
            <Badge variant="warning">{alerts.length}</Badge>
          )}
        </div>
      </div>
      
      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {alerts.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-center">
            <PackageX className="w-10 h-10 text-[rgb(var(--n-ok))] mb-3" />
            <p className="text-sm font-medium text-[rgb(var(--n-text-0))]">
              {t('dashboard.widgets.stockAlerts.allStockGood')}
            </p>
            <p className="text-xs text-[rgb(var(--n-muted))] mt-1">
              {t('dashboard.widgets.stockAlerts.noLowStock')}
            </p>
          </div>
        ) : (
          alerts.map((alert) => (
            <div 
              key={alert.id}
              className="p-3 rounded-lg bg-[rgb(var(--n-crit))]/5 border border-[rgb(var(--n-crit))]/10"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-[rgb(var(--n-text-0))] truncate">
                    {alert.name}
                  </p>
                  <p className="text-xs text-[rgb(var(--n-muted))] mt-0.5">
                    {alert.location}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-sm font-bold text-[rgb(var(--n-crit))]">
                    {alert.currentQuantity}
                  </p>
                  <p className="text-xs text-[rgb(var(--n-muted))]">
                    / {alert.minStock} min
                  </p>
                </div>
              </div>
              
              {config?.showRecommendations && alert.recommendedOrder > 0 && (
                <div className="flex items-center justify-between mt-3 pt-3 border-t border-[rgb(var(--n-border))]/20">
                  <div className="flex items-center gap-1 text-xs text-[rgb(var(--n-muted))]">
                    <ShoppingCart className="w-3 h-3" />
                    {t('dashboard.widgets.stockAlerts.recommended', { qty: alert.recommendedOrder })}
                  </div>
                  <Button 
                    variant="ghost" 
                    size="sm"
                    className="text-xs text-[rgb(var(--n-accent))] hover:text-[rgb(var(--n-accent-light))]"
                    onClick={() => navigate('/purchase-orders/create', { 
                      state: { partId: alert.id, quantity: alert.recommendedOrder } 
                    })}
                  >
                    {t('common.order')}
                    <ArrowRight className="w-3 h-3 ml-1" />
                  </Button>
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </Card>
  );
}
