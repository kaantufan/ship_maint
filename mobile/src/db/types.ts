export type SqlValue = null | number | string | Uint8Array;

export interface SqlDatabase {
  execAsync(sql: string): Promise<void>;
  runAsync(sql: string, ...params: SqlValue[]): Promise<{ changes: number; lastInsertRowId: number }>;
  getFirstAsync<T>(sql: string, ...params: SqlValue[]): Promise<T | null>;
  getAllAsync<T>(sql: string, ...params: SqlValue[]): Promise<T[]>;
  withExclusiveTransactionAsync(task: (database: SqlDatabase) => Promise<void>): Promise<void>;
  closeAsync(): Promise<void>;
}

export interface SqlDatabaseOpener {
  exists(databaseName: string): Promise<boolean>;
  open(databaseName: string): Promise<SqlDatabase>;
}
