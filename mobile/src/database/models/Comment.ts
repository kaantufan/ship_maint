import { Model, field, date, readonly, relation } from '@nozbe/watermelondb/decorators';
import { Q } from '@nozbe/watermelondb';
import { WorkOrder } from './WorkOrder';
import { Photo } from './Photo';

export interface Attachment {
  id: string;
  type: 'image' | 'file';
  url: string;
  name: string;
  size?: number;
}

export class Comment extends Model {
  static table = 'comments';

  @field('remote_id') remoteId!: string | null;
  @field('work_order_id') workOrderId!: string;
  @field('user_id') userId!: string;
  @field('user_name') userName!: string;
  @field('content') content!: string;
  @field('attachments') attachmentsRaw!: string | null;
  @field('sync_status') syncStatus!: 'synced' | 'pending' | 'error';
  @field('sync_error') syncError!: string | null;
  @field('synced_at') syncedAt!: Date | null;
  @readonly @date('created_at') createdAt!: Date;
  @readonly @date('updated_at') updatedAt!: Date;

  @relation('work_orders', 'work_order_id') workOrder!: WorkOrder;
  @relation('photos', 'comment_id') photos!: Photo[];

  get attachments(): Attachment[] {
    if (!this.attachmentsRaw) return [];
    try {
      return JSON.parse(this.attachmentsRaw) as Attachment[];
    } catch {
      return [];
    }
  }

  set attachments(value: Attachment[]) {
    this.prepareUpdate((comment) => {
      (comment as unknown as Record<string, string | null>).attachmentsRaw =
        value.length > 0 ? JSON.stringify(value) : null;
    });
  }

  async getPhotos(): Promise<Photo[]> {
    return this.collections
      .get<Photo>('photos')
      .query(Q.where('comment_id', this.id))
      .fetch();
  }

  get isPending(): boolean {
    return this.syncStatus === 'pending';
  }

  get hasError(): boolean {
    return this.syncStatus === 'error';
  }

  get isMine(userId: string): boolean {
    return this.userId === userId;
  }

  get formattedTime(): string {
    return this.createdAt.toLocaleString('tr-TR', {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
}
