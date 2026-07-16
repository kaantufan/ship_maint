export interface AdminActivityEvent {
    id: string;
    eventCode: string;
    category: string;
    occurredAt: string;
    outcome: 'SUCCESS' | 'FAILURE';
    actor: { id: string | null; name: string; role: string | null };
    company: { id: string; name: string };
    facility: { id: string; name: string } | null;
    entity: { type: string; id: string | null; label: string | null };
    variables: Record<string, string | number | boolean | null>;
}

export interface AdminActivityPage {
    items: AdminActivityEvent[];
    nextCursor: string | null;
}
