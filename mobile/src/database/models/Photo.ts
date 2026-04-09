import { Model, field, date, readonly, relation } from '@nozbe/watermelondb/decorators';
import { WorkOrder } from './WorkOrder';
import { Comment } from './Comment';

export class Photo extends Model {
  static table = 'photos';

  @field('remote_id') remoteId!: string | null;
  @field('work_order_id') workOrderId!: string;
  @field('comment_id') commentId!: string | null;
  @field('local_uri') localUri!: string;
  @field('remote_url') remoteUrl!: string | null;
  @field('file_name') fileName!: string;
  @field('mime_type') mimeType!: string;
  @field('size') size!: number | null;
  @field('width') width!: number | null;
  @field('height') height!: number | null;
  @field('sync_status') syncStatus!: 'synced' | 'pending' | 'error';
  @field('sync_error') syncError!: string | null;
  @field('synced_at') syncedAt!: Date | null;
  @readonly @date('created_at') createdAt!: Date;

  @relation('work_orders', 'work_order_id') workOrder!: WorkOrder;
  @relation('comments', 'comment_id') comment!: Comment | null;

  get displayUri(): string {
    return this.remoteUrl || this.localUri;
  }

  get isPending(): boolean {
    return this.syncStatus === 'pending';
  }

  get hasError(): boolean {
    return this.syncStatus === 'error';
  }

  get isImage(): boolean {
    return this.mimeType.startsWith('image/');
  }

  get dimensions(): { width: number; height: number } | null {
    if (this.width && this.height) {
      return { width: this.width, height: this.height };
    }
    return null;
  }

  get formattedSize(): string {
    if (!this.size) return '';
    const kb = this.size / 1024;
    if (kb < 1024) {
      return `${Math.round(kb)} KB`;
    }
    const mb = kb / 1024;
    return `${mb.toFixed(2)} MB`;
  }
}
