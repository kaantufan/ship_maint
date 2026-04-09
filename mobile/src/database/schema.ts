import { appSchema, tableSchema } from '@nozbe/watermelondb';
import { Database } from '@nozbe/watermelondb';
import SQLiteAdapter from '@nozbe/watermelondb/adapters/sqlite';
import { WorkOrder } from './models/WorkOrder';
import { Comment } from './models/Comment';
import { Photo } from './models/Photo';

export const schema = appSchema({
  version: 1,
  tables: [
    tableSchema({
      name: 'work_orders',
      columns: [
        { name: 'remote_id', type: 'string', isOptional: true },
        { name: 'work_order_number', type: 'string' },
        { name: 'title', type: 'string' },
        { name: 'description', type: 'string', isOptional: true },
        { name: 'status', type: 'string' },
        { name: 'priority', type: 'string' },
        { name: 'facility_id', type: 'string' },
        { name: 'assigned_to_id', type: 'string', isOptional: true },
        { name: 'sync_status', type: 'string' }, // synced, pending, error
        { name: 'sync_error', type: 'string', isOptional: true },
        { name: 'synced_at', type: 'number', isOptional: true },
        { name: 'retry_count', type: 'number', isOptional: true },
        { name: 'created_at', type: 'number' },
        { name: 'updated_at', type: 'number' },
      ],
    }),
    tableSchema({
      name: 'comments',
      columns: [
        { name: 'remote_id', type: 'string', isOptional: true },
        { name: 'work_order_id', type: 'string' },
        { name: 'user_id', type: 'string' },
        { name: 'user_name', type: 'string' },
        { name: 'content', type: 'string' },
        { name: 'attachments', type: 'string', isOptional: true }, // JSON array
        { name: 'sync_status', type: 'string' },
        { name: 'sync_error', type: 'string', isOptional: true },
        { name: 'synced_at', type: 'number', isOptional: true },
        { name: 'created_at', type: 'number' },
        { name: 'updated_at', type: 'number' },
      ],
    }),
    tableSchema({
      name: 'photos',
      columns: [
        { name: 'remote_id', type: 'string', isOptional: true },
        { name: 'work_order_id', type: 'string' },
        { name: 'comment_id', type: 'string', isOptional: true },
        { name: 'local_uri', type: 'string' },
        { name: 'remote_url', type: 'string', isOptional: true },
        { name: 'file_name', type: 'string' },
        { name: 'mime_type', type: 'string' },
        { name: 'size', type: 'number', isOptional: true },
        { name: 'width', type: 'number', isOptional: true },
        { name: 'height', type: 'number', isOptional: true },
        { name: 'sync_status', type: 'string' },
        { name: 'sync_error', type: 'string', isOptional: true },
        { name: 'synced_at', type: 'number', isOptional: true },
        { name: 'created_at', type: 'number' },
      ],
    }),
    tableSchema({
      name: 'equipment',
      columns: [
        { name: 'remote_id', type: 'string', isOptional: true },
        { name: 'name', type: 'string' },
        { name: 'qr_code', type: 'string', isOptional: true },
        { name: 'facility_id', type: 'string' },
        { name: 'system_id', type: 'string', isOptional: true },
        { name: 'location', type: 'string', isOptional: true },
        { name: 'sync_status', type: 'string' },
        { name: 'synced_at', type: 'number', isOptional: true },
        { name: 'created_at', type: 'number' },
        { name: 'updated_at', type: 'number' },
      ],
    }),
  ],
});

const adapter = new SQLiteAdapter({
  schema,
  dbName: 'neryth_mobile',
  jsi: true, // Enable JSI for better performance
  onSetUpError: (error) => {
    console.error('Database setup error:', error);
  },
});

export const database = new Database({
  adapter,
  modelClasses: [WorkOrder, Comment, Photo],
});

export { WorkOrder, Comment, Photo };
