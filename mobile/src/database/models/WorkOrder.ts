import { Model, field, date, readonly, relation, immutableRelation } from '@nozbe/watermelondb/decorators';
import { Q } from '@nozbe/watermelondb';
import { Comment } from './Comment';
import { Photo } from './Photo';

export class WorkOrder extends Model {
  static table = 'work_orders';

  @field('remote_id') remoteId!: string | null;
  @field('work_order_number') workOrderNumber!: string;
  @field('title') title!: string;
  @field('description') description!: string | null;
  @field('status') status!: 'OPEN' | 'IN_PROGRESS' | 'ON_HOLD' | 'COMPLETED' | 'CANCELLED';
  @field('priority') priority!: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  @field('facility_id') facilityId!: string;
  @field('assigned_to_id') assignedToId!: string | null;
  @field('sync_status') syncStatus!: 'synced' | 'pending' | 'error';
  @field('sync_error') syncError!: string | null;
  @field('synced_at') syncedAt!: Date | null;
  @field('retry_count') retryCount!: number | null;
  @readonly @date('created_at') createdAt!: Date;
  @readonly @date('updated_at') updatedAt!: Date;

  @relation('comments', 'work_order_id') comments!: Comment[];
  @relation('photos', 'work_order_id') photos!: Photo[];

  async getComments(): Promise<Comment[]> {
    return this.collections
      .get<Comment>('comments')
      .query(Q.where('work_order_id', this.id), Q.sortBy('created_at', Q.desc))
      .fetch();
  }

  async getPhotos(): Promise<Photo[]> {
    return this.collections
      .get<Photo>('photos')
      .query(Q.where('work_order_id', this.id))
      .fetch();
  }

  get isPending(): boolean {
    return this.syncStatus === 'pending';
  }

  get hasError(): boolean {
    return this.syncStatus === 'error';
  }

  get displayStatus(): string {
    const statusMap: Record<string, string> = {
      OPEN: 'Açık',
      IN_PROGRESS: 'Devam Ediyor',
      ON_HOLD: 'Beklemede',
      COMPLETED: 'Tamamlandı',
      CANCELLED: 'İptal Edildi',
    };
    return statusMap[this.status] || this.status;
  }

  get displayPriority(): string {
    const priorityMap: Record<string, string> = {
      LOW: 'Düşük',
      MEDIUM: 'Orta',
      HIGH: 'Yüksek',
      CRITICAL: 'Kritik',
    };
    return priorityMap[this.priority] || this.priority;
  }

  get priorityColor(): string {
    const colorMap: Record<string, string> = {
      LOW: '#22c55e',
      MEDIUM: '#eab308',
      HIGH: '#f97316',
      CRITICAL: '#ef4444',
    };
    return colorMap[this.priority] || '#6b7280';
  }

  get statusColor(): string {
    const colorMap: Record<string, string> = {
      OPEN: '#3b82f6',
      IN_PROGRESS: '#8b5cf6',
      ON_HOLD: '#f59e0b',
      COMPLETED: '#22c55e',
      CANCELLED: '#6b7280',
    };
    return colorMap[this.status] || '#6b7280';
  }
}
