/* Pano S11 mock data — WorkOrders */

export type WOStatus = 'OPEN' | 'IN_PROGRESS' | 'COMPLETED' | 'LATE';
export type WOPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface WORow {
    id: string;
    title: string;
    status: WOStatus;
    priority: WOPriority;
    assigneeName: string;
    assigneeInitials: string;
    facility: string;
    openedAt: string;
    dueAt: string;
    slaPct: number;
    slaState: 'ok' | 'risk' | 'breach';
}

export interface WOFilter {
    key: 'all' | WOStatus;
    label: string;
    count: number;
    dot?: 'red' | 'amber' | 'cyan' | 'green';
}

export const mockWOFilters: WOFilter[] = [
    { key: 'all', label: 'Hepsi', count: 47 },
    { key: 'OPEN', label: 'Açık', count: 32, dot: 'cyan' },
    { key: 'IN_PROGRESS', label: 'Devam', count: 8, dot: 'amber' },
    { key: 'COMPLETED', label: 'Tamamlandı', count: 7, dot: 'green' },
    { key: 'LATE', label: 'Geç', count: 4, dot: 'red' },
];

export const mockWORows: WORow[] = [
    { id: 'WO-2026-0035', title: 'Konveyör B-3 hat-1 motor titreşim ölçümü', status: 'OPEN', priority: 'HIGH', assigneeName: 'Mehmet Aksoy', assigneeInitials: 'MA', facility: 'Tesis B', openedAt: '02 May 09:14', dueAt: '04 May 17:00', slaPct: 78, slaState: 'ok' },
    { id: 'WO-2026-0036', title: 'Kompresör K-201 yağ değişimi', status: 'IN_PROGRESS', priority: 'MEDIUM', assigneeName: 'Ayşe Yılmaz', assigneeInitials: 'AY', facility: 'Tesis B', openedAt: '02 May 11:30', dueAt: '05 May 12:00', slaPct: 62, slaState: 'ok' },
    { id: 'WO-2026-0037', title: 'Hidrolik filtre değişimi — Pres 4', status: 'OPEN', priority: 'LOW', assigneeName: 'Hasan Toprak', assigneeInitials: 'HT', facility: 'Üretim Hattı', openedAt: '02 May 14:00', dueAt: '08 May 16:00', slaPct: 90, slaState: 'ok' },
    { id: 'WO-2026-0038', title: 'Pompa P-3 mil titreşim sınırı aşıldı — acil bakım', status: 'LATE', priority: 'CRITICAL', assigneeName: 'Mehmet Aksoy', assigneeInitials: 'MA', facility: 'Tesis B · Atölye 2', openedAt: '01 May 09:42', dueAt: '04 May 17:00', slaPct: 0, slaState: 'breach' },
    { id: 'WO-2026-0042', title: 'Pompa P-7 yatak yağlama', status: 'OPEN', priority: 'MEDIUM', assigneeName: 'Ayşe Yılmaz', assigneeInitials: 'AY', facility: 'Tesis B', openedAt: '03 May 08:00', dueAt: '03 May 10:30', slaPct: 45, slaState: 'risk' },
    { id: 'WO-2026-0043', title: 'Trafo TR-1 6 aylık topraklama testi', status: 'COMPLETED', priority: 'HIGH', assigneeName: 'Emre Kaşlan', assigneeInitials: 'EK', facility: 'Üretim Hattı', openedAt: '30 Nis 13:00', dueAt: '02 May 17:00', slaPct: 100, slaState: 'ok' },
    { id: 'WO-2026-0045', title: 'Konveyör hattı titreşim ölçümü', status: 'IN_PROGRESS', priority: 'MEDIUM', assigneeName: 'Ekip Lideri', assigneeInitials: 'EL', facility: 'Üretim Hattı', openedAt: '03 May 10:00', dueAt: '03 May 14:00', slaPct: 30, slaState: 'risk' },
    { id: 'WO-2026-0049', title: 'Yangın sensörü aylık testi', status: 'LATE', priority: 'HIGH', assigneeName: 'Hasan Toprak', assigneeInitials: 'HT', facility: 'Tesis B', openedAt: '02 May 09:00', dueAt: '03 May 15:30', slaPct: 0, slaState: 'breach' },
    { id: 'WO-2026-0050', title: 'Pompa P-2 cıvanıtık mil arıza onarımı', status: 'OPEN', priority: 'CRITICAL', assigneeName: 'Mehmet Aksoy', assigneeInitials: 'MA', facility: 'Tesis B', openedAt: '03 May 11:00', dueAt: '04 May 12:00', slaPct: 70, slaState: 'ok' },
    { id: 'WO-2026-0051', title: 'Kazan basınç sensörü kalibrasyon', status: 'OPEN', priority: 'MEDIUM', assigneeName: 'Selin Özsoy', assigneeInitials: 'SÖ', facility: 'Tesis B · Kazan Dairesi', openedAt: '03 May 12:30', dueAt: '06 May 17:00', slaPct: 88, slaState: 'ok' },
    { id: 'WO-2026-0052', title: 'Vardiya devir teslim & loglar', status: 'OPEN', priority: 'LOW', assigneeName: 'Vardiya Lideri', assigneeInitials: 'VL', facility: 'Tesis B', openedAt: '03 May 16:00', dueAt: '03 May 17:00', slaPct: 95, slaState: 'ok' },
    { id: 'WO-2026-0053', title: 'Hidrolik conta sızıntı kontrolü — Pres 6', status: 'COMPLETED', priority: 'MEDIUM', assigneeName: 'Burak Demir', assigneeInitials: 'BD', facility: 'Üretim Hattı', openedAt: '01 May 10:00', dueAt: '03 May 12:00', slaPct: 100, slaState: 'ok' },
];

export const STATUS_LABEL: Record<WOStatus, { label: string; bg: string; text: string }> = {
    OPEN: { label: 'Açık', bg: 'bg-n-accent/15', text: 'text-n-accent' },
    IN_PROGRESS: { label: 'Devam ediyor', bg: 'bg-n-warn/15', text: 'text-n-warn' },
    COMPLETED: { label: 'Tamamlandı', bg: 'bg-n-ok/15', text: 'text-n-ok' },
    LATE: { label: 'Geç', bg: 'bg-n-crit/15', text: 'text-n-crit' },
};

export const PRIORITY_DOT: Record<WOPriority, string> = {
    LOW: 'bg-slate-400',
    MEDIUM: 'bg-n-accent',
    HIGH: 'bg-n-warn',
    CRITICAL: 'bg-n-crit',
};

export const PRIORITY_LABEL: Record<WOPriority, string> = {
    LOW: 'Düşük',
    MEDIUM: 'Orta',
    HIGH: 'Yüksek',
    CRITICAL: 'Kritik',
};
