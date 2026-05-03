/* Pano S11 mock data — gerçek API entegre edilince bu dosya silinir */

export type Trend = 'up' | 'down' | 'flat';

export interface KPIData {
    label: string;
    value: string | number;
    suffix?: string;
    delta: string;
    trend: Trend;
    sparkline: number[];
    accent: 'cyan' | 'amber' | 'cyan-donut' | 'red-bars';
    deltaColor?: 'cyan' | 'amber' | 'red';
}

export const mockKPIs: KPIData[] = [
    { label: 'AÇIK İŞ EMRİ', value: 47, delta: '+12 son 7 gün', trend: 'up', sparkline: [22, 28, 25, 31, 35, 39, 47], accent: 'cyan', deltaColor: 'cyan' },
    { label: 'SLA PERFORMANSI', value: '%87', delta: '−3 puan', trend: 'down', sparkline: [92, 91, 90, 89, 88, 88, 87], accent: 'amber', deltaColor: 'amber' },
    { label: 'BUGÜN BAKIM', value: '12', suffix: '/ 18', delta: '%67 tamamlandı', trend: 'up', sparkline: [], accent: 'cyan-donut' },
    { label: 'KRİTİK STOK', value: 8, suffix: 'parça', delta: '+2 yeni', trend: 'up', sparkline: [3, 4, 5, 6, 7, 8], accent: 'red-bars', deltaColor: 'red' },
];

export interface CalendarEvent { time: string; title: string; type: 'preventive' | 'predictive' | 'calibration' }
export interface CalendarDay { day: number; inMonth: boolean; isToday?: boolean; events?: CalendarEvent[] }

export const mockCalendar: CalendarDay[][] = [
    [
        { day: 27, inMonth: false }, { day: 28, inMonth: false }, { day: 29, inMonth: false }, { day: 30, inMonth: false },
        { day: 1, inMonth: true, events: [{ time: '09:00', title: 'Konveyör h…', type: 'preventive' }] },
        { day: 2, inMonth: true },
        { day: 3, inMonth: true, isToday: true, events: [
            { time: 'GEÇ', title: 'Sızıntı kontrolü', type: 'predictive' },
            { time: '10:30', title: 'Pompa P-7…', type: 'preventive' },
            { time: '14:00', title: 'Titreşim ölç…', type: 'preventive' },
        ]},
    ],
    [
        { day: 4, inMonth: true, events: [{ time: '08:00', title: 'Trafo TR-1', type: 'preventive' }, { time: '13:00', title: 'PM-0091', type: 'preventive' }] },
        { day: 5, inMonth: true, events: [{ time: '10:00', title: 'Hidrolik test', type: 'preventive' }, { time: '15:00', title: 'PM-0092', type: 'preventive' }] },
        { day: 6, inMonth: true, events: [{ time: '11:00', title: 'Filtre değişimi', type: 'preventive' }] },
        { day: 7, inMonth: true, events: [{ time: '09:30', title: 'Kazan basınç', type: 'preventive' }, { time: '14:30', title: 'Yağ değişimi', type: 'preventive' }, { time: '16:00', title: 'Sıcaklık', type: 'calibration' }] },
        { day: 8, inMonth: true, events: [{ time: '08:00', title: 'Sertifika', type: 'predictive' }, { time: '13:00', title: 'PM-0094', type: 'preventive' }, { time: '16:30', title: 'Vardiya devir', type: 'preventive' }] },
        { day: 9, inMonth: true }, { day: 10, inMonth: true },
    ],
    [
        { day: 11, inMonth: true, events: [{ time: '10:00', title: 'Trafo TR-2', type: 'preventive' }, { time: '14:00', title: 'Konveyör', type: 'preventive' }] },
        { day: 12, inMonth: true, events: [{ time: '09:00', title: 'Pompa P-5', type: 'preventive' }] },
        { day: 13, inMonth: true, events: [{ time: '08:30', title: 'Yangın sis.', type: 'predictive' }, { time: '15:00', title: 'Hidrolik kon.', type: 'preventive' }] },
        { day: 14, inMonth: true, events: [{ time: '11:00', title: 'Kazan kontr.', type: 'predictive' }, { time: '14:00', title: 'Filtre değişimi', type: 'preventive' }] },
        { day: 15, inMonth: true, events: [{ time: '09:00', title: 'Yangın bakımı', type: 'predictive' }, { time: '13:30', title: 'PM-0102 Tr.', type: 'preventive' }] },
        { day: 16, inMonth: true }, { day: 17, inMonth: true },
    ],
    [
        { day: 18, inMonth: true, events: [{ time: '10:00', title: 'Genel temiz.', type: 'preventive' }] },
        { day: 19, inMonth: true, events: [{ time: '09:00', title: 'PM-0107', type: 'preventive' }, { time: '14:00', title: 'Sıcaklık', type: 'calibration' }] },
        { day: 20, inMonth: true, events: [{ time: '11:00', title: 'Vardiya teft.', type: 'preventive' }] },
        { day: 21, inMonth: true, events: [{ time: '09:30', title: 'Kazan ısı', type: 'predictive' }, { time: '15:00', title: 'Konveyör PM', type: 'preventive' }, { time: '17:00', title: 'Vardiya devir', type: 'preventive' }] },
        { day: 22, inMonth: true, events: [{ time: '08:00', title: 'Hidrolik bakımı', type: 'preventive' }, { time: '13:00', title: 'PM-0114 Filo', type: 'preventive' }] },
        { day: 23, inMonth: true }, { day: 24, inMonth: true },
    ],
    [
        { day: 25, inMonth: true, events: [{ time: '10:00', title: 'PM-0117', type: 'preventive' }] },
        { day: 26, inMonth: true, events: [{ time: '09:00', title: 'Pompa P-9', type: 'preventive' }, { time: '14:30', title: 'Yağ analizi', type: 'predictive' }] },
        { day: 27, inMonth: true, events: [{ time: '11:00', title: 'Sertifika tar.', type: 'predictive' }] },
        { day: 28, inMonth: true, events: [{ time: '08:00', title: 'Trafo TR-1 P.', type: 'preventive' }, { time: '15:00', title: 'Filtre 10°', type: 'preventive' }] },
        { day: 29, inMonth: true, events: [{ time: '09:30', title: 'Yangın sis.', type: 'predictive' }, { time: '13:30', title: 'Pompa P-7', type: 'preventive' }, { time: '16:00', title: 'Vardiya devir', type: 'preventive' }] },
        { day: 30, inMonth: true },
        { day: 31, inMonth: true, events: [{ time: '10:00', title: 'Sertifika K.', type: 'predictive' }, { time: '14:00', title: 'Aylık özet', type: 'preventive' }] },
    ],
];

export interface TodayTask { id: string; time: string; isLate?: boolean; title: string; facility: string; assignee: string; statusColor: 'red' | 'cyan' | 'amber' }

export const mockTodayTasks: TodayTask[] = [
    { id: 'WO-2026-0038', time: 'GEÇ', isLate: true, title: 'Kompresör K-201 sızıntı kontrolü', facility: 'Tesis B', assignee: 'Mehmet A.', statusColor: 'red' },
    { id: 'WO-2026-0042', time: '10:30', title: 'Pompa P-7 yatak yağlama', facility: 'Tesis B', assignee: 'Ayşe Y.', statusColor: 'cyan' },
    { id: 'WO-2026-0045', time: '14:00', title: 'Konveyör hattı titreşim ölçümü', facility: 'Üretim Hattı', assignee: 'Ekip Lideri', statusColor: 'amber' },
    { id: 'WO-2026-0049', time: '15:30', title: 'Yangın sensörü aylık testi', facility: 'Tesis B', assignee: 'Hasan T.', statusColor: 'red' },
    { id: 'WO-2026-0052', time: '17:00', title: 'Vardiya devir teslim & loglar', facility: 'Tesis B', assignee: 'Vardiya Lideri', statusColor: 'cyan' },
];

export interface AssetHealth { name: string; score: number; trend: Trend }
export const mockAssetHealth: AssetHealth[] = [
    { name: 'Pompa P-3', score: 62, trend: 'down' },
    { name: 'Kompresör K-201', score: 45, trend: 'down' },
    { name: 'Konveyör B-3', score: 78, trend: 'up' },
    { name: 'Trafo T-1', score: 91, trend: 'flat' },
    { name: 'Klima C-7', score: 88, trend: 'up' },
];

export interface StockLow { sku: string; name: string; current: number; min: number }
export const mockStockLow: StockLow[] = [
    { sku: 'PT-067', name: 'Hidrolik conta 22mm', current: 5, min: 15 },
    { sku: 'BR-104', name: 'Yatak rulmanı 6205-2RS', current: 8, min: 12 },
    { sku: 'FL-012', name: 'Hidrolik filtre HF-6', current: 3, min: 10 },
    { sku: 'OL-201', name: 'Hidrolik yağ ISO 46', current: 12, min: 20 },
    { sku: 'BL-088', name: 'Kayış konveyör B-3', current: 1, min: 4 },
];

export interface BacklogPoint { day: number; open: number }
export const mockBacklog: BacklogPoint[] = [
    { day: 1, open: 32 }, { day: 5, open: 35 }, { day: 10, open: 38 }, { day: 15, open: 41 },
    { day: 20, open: 44 }, { day: 25, open: 46 }, { day: 30, open: 47 },
];

export interface TechUtil { name: string; initials: string; util: number }
export const mockTechUtil: TechUtil[] = [
    { name: 'Mehmet Aksoy', initials: 'MA', util: 92 },
    { name: 'Ayşe Yılmaz', initials: 'AY', util: 84 },
    { name: 'Hasan Toprak', initials: 'HT', util: 76 },
    { name: 'Emre Kaşlan', initials: 'EK', util: 71 },
    { name: 'Selin Özsoy', initials: 'SÖ', util: 68 },
    { name: 'Burak Demir', initials: 'BD', util: 54 },
    { name: 'Zeynep Arık', initials: 'ZA', util: 42 },
    { name: 'Defne Akar', initials: 'DA', util: 18 },
];

export type ActivityKind = 'wo' | 'sla' | 'pm' | 'inv' | 'cert' | 'check' | 'system' | 'stock';
export interface ActivityItem { id: string; when: string; actor: string; action: string; target?: string; facility?: string; icon: ActivityKind }

export const mockActivity: ActivityItem[] = [
    { id: 'a1', when: '12 dk önce', actor: 'Mehmet A.', action: 'yeni iş emri açtı:', target: 'WO-2026-0061 Kompresör K-201 acil müdahale', facility: 'Tesis B', icon: 'wo' },
    { id: 'a2', when: '38 dk önce', actor: 'SLA aşıldı:', action: '', target: 'WO-2026-0038 Sızıntı kontrolü 2 saat geçti', facility: 'Tesis B', icon: 'sla' },
    { id: 'a3', when: '1 sa önce', actor: 'Ayşe Y.', action: 'önleyici bakımı tamamladı:', target: 'PM-0089 Soğutma ünitesi C-04', facility: 'Tesis B', icon: 'pm' },
    { id: 'a4', when: '2 sa önce', actor: 'Hasan T.', action: 'stoğa parça ekledi:', target: 'PT-104 Yatak rulmanı 6205-2RS — +24 adet', facility: 'Depo', icon: 'inv' },
    { id: 'a5', when: '3 sa önce', actor: 'Sertifika yüklendi:', action: '', target: 'Yangın söndürme aylık raporu', facility: 'Tesis B', icon: 'cert' },
    { id: 'a6', when: 'dün 16:42', actor: 'Emre K.', action: 'kontrol listesini imzaladı:', target: 'CL-V12 Vardiya kapanış kontrolleri', facility: 'Üretim Hattı', icon: 'check' },
    { id: 'a7', when: 'dün 14:30', actor: 'Sistem:', action: 'Önleyici bakım planı oluşturuldu', target: '— sonraki 30 gün için 14 PM', icon: 'system' },
    { id: 'a8', when: 'dün 09:15', actor: 'Düşük stok uyarısı:', action: '', target: 'PT-067 Hidrolik conta 22mm — 5/15', facility: 'Depo', icon: 'stock' },
];
