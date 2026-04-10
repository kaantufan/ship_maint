import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Card, Badge } from '../../ui';
import { WidgetProps } from '../types';
import { useFacilityStore } from '../../../store/facilityStore';
import { workOrdersAPI } from '../../../services/api';
import { CircleNotch as Loader2, Clock, WarningCircle as AlertCircle, CheckCircle as CheckCircle2 } from '@phosphor-icons/react';
import { formatDistanceToNow } from 'date-fns';
import { enUS } from 'date-fns/locale';
import { useNavigate } from 'react-router-dom';

export default function DailyTasksList({ config, className }: WidgetProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const currentFacility = useFacilityStore((s) => s.currentFacility);
  
  const { data, isLoading } = useQuery({
    queryKey: ['todaysWorkOrders', currentFacility?.id],
    queryFn: () => workOrdersAPI.getAll({ facilityId: currentFacility?.id, dueToday: 'true', status: 'OPEN,IN_PROGRESS' }),
    refetchInterval: 60000
  });

  if (isLoading) {
    return (
      <Card variant="elevated" className={`h-full flex items-center justify-center ${className}`}>
        <Loader2 className="w-6 h-6 animate-spin text-[rgb(var(--n-accent))]" />
      </Card>
    );
  }

  const tasks = data?.data || [];
  const maxItems = config?.maxItems || 10;
  const displayTasks = tasks.slice(0, maxItems);

  const getPriorityIcon = (priority: string) => {
    switch (priority) {
      case 'CRITICAL': return <AlertCircle className="w-4 h-4 text-[rgb(var(--n-crit))]" />;
      case 'HIGH': return <AlertCircle className="w-4 h-4 text-[rgb(var(--n-warn))]" />;
      case 'MEDIUM': return <Clock className="w-4 h-4 text-[rgb(var(--n-accent))]" />;
      default: return <CheckCircle2 className="w-4 h-4 text-[rgb(var(--n-ok))]" />;
    }
  };

  const getPriorityColor = (priority: string) => {
    switch (priority) {
      case 'CRITICAL': return 'danger';
      case 'HIGH': return 'warning';
      case 'MEDIUM': return 'default';
      default: return 'success';
    }
  };

  return (
    <Card variant="elevated" className={`h-full flex flex-col ${className}`}>
      <div className="p-4 border-b border-[rgb(var(--n-border))]/30">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-[rgb(var(--n-text-0))]">
              {t('dashboard.widgets.dailyTasks.title')}
            </h3>
            <p className="text-xs text-[rgb(var(--n-muted))]">
              {t('dashboard.widgets.dailyTasks.subtitle', { count: tasks.length })}
            </p>
          </div>
          <Badge variant="outline">{tasks.length}</Badge>
        </div>
      </div>
      
      <div className="flex-1 overflow-y-auto">
        {displayTasks.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full p-8 text-center">
            <CheckCircle2 className="w-10 h-10 text-[rgb(var(--n-ok))] mb-3" />
            <p className="text-sm font-medium text-[rgb(var(--n-text-0))]">
              {t('dashboard.widgets.dailyTasks.allDone')}
            </p>
            <p className="text-xs text-[rgb(var(--n-muted))] mt-1">
              {t('dashboard.widgets.dailyTasks.noTasksToday')}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[rgb(var(--n-border))]/20">
            {displayTasks.map((task: any) => (
              <div
                key={task.id}
                onClick={() => navigate(`/work-orders/${task.id}`)}
                className="p-4 hover:bg-[rgb(var(--n-panel-alt))]/30 cursor-pointer transition-colors"
              >
                <div className="flex items-start gap-3">
                  {config?.showPriority !== false && getPriorityIcon(task.priority)}
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-[rgb(var(--n-text-0))] truncate">
                      {task.title}
                    </p>
                    <div className="flex items-center gap-2 mt-1">
                      {config?.showPriority !== false && (
                        <Badge 
                          variant={getPriorityColor(task.priority) as any} 
                          size="sm"
                        >
                          {t(`workOrders.priority.${task.priority}`)}
                        </Badge>
                      )}
                      <span className="text-xs text-[rgb(var(--n-muted))]">
                        {task.dueDate && formatDistanceToNow(new Date(task.dueDate), { 
                          addSuffix: true, 
                          locale: enUS 
                        })}
                      </span>
                    </div>
                    {task.assignee && (
                      <p className="text-xs text-[rgb(var(--n-muted))] mt-1">
                        {t('workOrders.assignedTo')}: {task.assignee.name}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </Card>
  );
}
