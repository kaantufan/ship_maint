import { useEffect, useState, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Card, Select } from '../../ui';
import { WidgetProps } from '../types';
import { useFacilityStore } from '../../../store/facilityStore';
import { sensorAPI } from '../../../services/api';
import { CircleNotch as Loader2, Pulse as Activity } from '@phosphor-icons/react';
import { LineChart, Line, XAxis, YAxis, ResponsiveContainer, Tooltip, ReferenceLine } from 'recharts';
import { useSocket } from '../../../hooks/useSocket';

interface SensorPoint {
  timestamp: string;
  value: number;
  status: 'normal' | 'warning' | 'critical';
}

export default function SensorLiveChart({ config, className }: WidgetProps) {
  const { t } = useTranslation();
  const currentFacility = useFacilityStore((s) => s.currentFacility);
  const [selectedSensor, setSelectedSensor] = useState<string>(config?.sensorType || 'TEMPERATURE');
  const [liveData, setLiveData] = useState<SensorPoint[]>([]);
  
  const { socket, isConnected } = useSocket();
  
  const { data: historyData, isLoading } = useQuery({
    queryKey: ['sensorHistory', currentFacility?.id, selectedSensor, config?.timeWindow],
    queryFn: () => sensorAPI.getHistory(currentFacility?.id, selectedSensor, config?.timeWindow || '1h'),
    refetchInterval: 60000
  });

  useEffect(() => {
    if (!socket || !isConnected || !currentFacility) return;
    
    socket.emit('subscribe:sensors', { facilityId: currentFacility.id, sensorType: selectedSensor });
    
    socket.on('sensor:reading', (data: SensorPoint) => {
      setLiveData(prev => {
        const newData = [...prev, data];
        return newData.slice(-50);
      });
    });

    return () => {
      socket.off('sensor:reading');
      socket.emit('unsubscribe:sensors', { facilityId: currentFacility.id });
    };
  }, [socket, isConnected, currentFacility, selectedSensor]);

  useEffect(() => {
    if (historyData?.data) {
      setLiveData(historyData.data);
    }
  }, [historyData]);

  const chartData = useMemo(() => {
    return liveData.map(d => ({
      time: new Date(d.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      value: d.value,
      status: d.status
    }));
  }, [liveData]);

  const stats = useMemo(() => {
    if (liveData.length === 0) return null;
    const values = liveData.map(d => d.value);
    return {
      current: values[values.length - 1],
      min: Math.min(...values),
      max: Math.max(...values),
      avg: values.reduce((a, b) => a + b, 0) / values.length
    };
  }, [liveData]);

  if (isLoading && liveData.length === 0) {
    return (
      <Card variant="elevated" className={`h-full flex items-center justify-center ${className}`}>
        <Loader2 className="w-6 h-6 animate-spin text-[rgb(var(--n-accent))]" />
      </Card>
    );
  }

  return (
    <Card variant="elevated" className={`h-full flex flex-col ${className}`}>
      <div className="p-4 border-b border-[rgb(var(--n-border))]/30">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Activity className={`w-5 h-5 ${isConnected ? 'text-[rgb(var(--n-ok))]' : 'text-[rgb(var(--n-warn))]'}`} />
            <div>
              <h3 className="text-sm font-semibold text-[rgb(var(--n-text-0))]">
                {t('dashboard.widgets.sensorLive.title')}
              </h3>
              <p className="text-xs text-[rgb(var(--n-muted))]">
                {isConnected ? t('common.live') : t('common.disconnected')}
              </p>
            </div>
          </div>
          <Select
            value={selectedSensor}
            onChange={(e) => setSelectedSensor(e.target.value)}
            className="text-xs"
          >
            <option value="TEMPERATURE">{t('sensors.types.TEMPERATURE')}</option>
            <option value="PRESSURE">{t('sensors.types.PRESSURE')}</option>
            <option value="VIBRATION">{t('sensors.types.VIBRATION')}</option>
            <option value="HUMIDITY">{t('sensors.types.HUMIDITY')}</option>
          </Select>
        </div>
      </div>
      
      {stats && (
        <div className="grid grid-cols-4 gap-2 p-4 border-b border-[rgb(var(--n-border))]/20">
          <div className="text-center">
            <p className="text-xs text-[rgb(var(--n-muted))]">{t('common.current')}</p>
            <p className="text-sm font-semibold text-[rgb(var(--n-text-0))]">
              {stats.current.toFixed(1)}
            </p>
          </div>
          <div className="text-center">
            <p className="text-xs text-[rgb(var(--n-muted))]">{t('common.min')}</p>
            <p className="text-sm font-semibold text-[rgb(var(--n-ok))]">
              {stats.min.toFixed(1)}
            </p>
          </div>
          <div className="text-center">
            <p className="text-xs text-[rgb(var(--n-muted))]">{t('common.max')}</p>
            <p className="text-sm font-semibold text-[rgb(var(--n-warn))]">
              {stats.max.toFixed(1)}
            </p>
          </div>
          <div className="text-center">
            <p className="text-xs text-[rgb(var(--n-muted))]">{t('common.avg')}</p>
            <p className="text-sm font-semibold text-[rgb(var(--n-accent))]">
              {stats.avg.toFixed(1)}
            </p>
          </div>
        </div>
      )}
      
      <div className="flex-1 p-4 min-h-0">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={chartData}>
            <XAxis 
              dataKey="time" 
              tick={{ fontSize: 10, fill: 'rgb(var(--n-muted))' }}
              axisLine={false}
              tickLine={false}
              interval="preserveStartEnd"
            />
            <YAxis 
              tick={{ fontSize: 10, fill: 'rgb(var(--n-muted))' }}
              axisLine={false}
              tickLine={false}
              width={40}
            />
            <Tooltip 
              contentStyle={{
                backgroundColor: 'rgb(var(--n-panel))',
                border: '1px solid rgb(var(--n-border))',
                borderRadius: '8px',
                fontSize: '12px'
              }}
            />
            <ReferenceLine y={stats?.avg} stroke="rgb(var(--n-border))" strokeDasharray="3 3" />
            <Line 
              type="monotone" 
              dataKey="value" 
              stroke="rgb(var(--n-accent))" 
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 4, fill: 'rgb(var(--n-accent))' }}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </Card>
  );
}
