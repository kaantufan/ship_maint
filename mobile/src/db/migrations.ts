import { sha256 } from '@noble/hashes/sha256';
import type { SqlDatabase } from './types';
import { VaultError } from './errors';

type Migration = { id: number; statements: readonly string[] };

export const VAULT_MIGRATIONS: readonly Migration[] = [
  {
    id: 1,
    statements: [
      `CREATE TABLE IF NOT EXISTS vault_meta (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        vault_id TEXT NOT NULL UNIQUE,
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        schema_version INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS authorization_snapshot (
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        authz_version INTEGER NOT NULL,
        role TEXT NOT NULL,
        snapshot_json TEXT NOT NULL,
        trusted_issued_at TEXT NOT NULL,
        received_monotonic_ms INTEGER NOT NULL,
        PRIMARY KEY (company_id, principal_id)
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS offline_lease (
        lease_id TEXT PRIMARY KEY,
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        facility_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        authz_version INTEGER NOT NULL,
        issued_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        lease_token TEXT NOT NULL,
        allowed_operations_json TEXT NOT NULL,
        quarantined_at TEXT
      ) STRICT`,
    ],
  },
  {
    id: 2,
    statements: [
      ...['work_item', 'checklist_item', 'measurement', 'evidence_metadata'].map((table) => `CREATE TABLE IF NOT EXISTS ${table} (
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        facility_id TEXT NOT NULL,
        local_id TEXT NOT NULL,
        server_id TEXT,
        base_version TEXT,
        server_version TEXT,
        tombstone INTEGER NOT NULL DEFAULT 0 CHECK (tombstone IN (0, 1)),
        sync_state TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (company_id, principal_id, facility_id, local_id)
      ) STRICT`),
      `CREATE INDEX IF NOT EXISTS work_item_server_scope_idx
       ON work_item(company_id, principal_id, facility_id, server_id)`,
      `CREATE INDEX IF NOT EXISTS checklist_item_server_scope_idx
       ON checklist_item(company_id, principal_id, facility_id, server_id)`,
    ],
  },
  {
    id: 3,
    statements: [
      `CREATE TABLE IF NOT EXISTS operation_envelope (
        op_id TEXT PRIMARY KEY,
        batch_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        company_id TEXT NOT NULL,
        facility_id TEXT NOT NULL,
        authz_version INTEGER NOT NULL,
        protocol_version INTEGER NOT NULL,
        schema_version INTEGER NOT NULL,
        operation_type TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        base_version TEXT,
        client_timestamp TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        device_signature TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        sealed_at TEXT
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS operation_dependency (
        op_id TEXT NOT NULL REFERENCES operation_envelope(op_id) ON DELETE RESTRICT,
        dependency_op_id TEXT NOT NULL REFERENCES operation_envelope(op_id) ON DELETE RESTRICT,
        PRIMARY KEY (op_id, dependency_op_id),
        CHECK (op_id <> dependency_op_id)
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS operation_status (
        op_id TEXT PRIMARY KEY REFERENCES operation_envelope(op_id) ON DELETE RESTRICT,
        state TEXT NOT NULL CHECK (state IN ('QUEUED','ACCEPTED','APPLIED','RETRYABLE','CONFLICT','REJECTED','QUARANTINED')),
        attempt_count INTEGER NOT NULL DEFAULT 0,
        retry_at TEXT,
        last_error_code TEXT,
        updated_at TEXT NOT NULL
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS sync_batch (
        batch_id TEXT PRIMARY KEY,
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        facility_id TEXT NOT NULL,
        offline_lease_token TEXT NOT NULL,
        envelope_digest TEXT NOT NULL,
        operation_count INTEGER NOT NULL CHECK (operation_count BETWEEN 1 AND 50),
        sealed_at TEXT NOT NULL,
        accepted_at TEXT
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS operation_receipt (
        op_id TEXT PRIMARY KEY REFERENCES operation_envelope(op_id) ON DELETE RESTRICT,
        receipt_id TEXT,
        state TEXT NOT NULL,
        server_version TEXT,
        result_json TEXT NOT NULL,
        received_at TEXT NOT NULL
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS change_cursor (
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        facility_id TEXT NOT NULL,
        cursor TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (company_id, principal_id, facility_id)
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS server_shadow (
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        facility_id TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        server_version TEXT NOT NULL,
        tombstone INTEGER NOT NULL CHECK (tombstone IN (0, 1)),
        payload_json TEXT NOT NULL,
        changed_at TEXT NOT NULL,
        PRIMARY KEY (company_id, principal_id, facility_id, entity_type, entity_id)
      ) STRICT`,
      `CREATE TRIGGER IF NOT EXISTS operation_envelope_immutable
       BEFORE UPDATE ON operation_envelope
       BEGIN SELECT RAISE(ABORT, 'operation envelope is immutable'); END`,
      `CREATE INDEX IF NOT EXISTS operation_queue_scope_idx
       ON operation_envelope(company_id, principal_id, facility_id, batch_id, client_timestamp)`,
    ],
  },
  {
    id: 4,
    statements: [
      `CREATE TABLE IF NOT EXISTS sync_batch_wire (
        batch_id TEXT PRIMARY KEY REFERENCES sync_batch(batch_id) ON DELETE RESTRICT,
        client_timestamp TEXT NOT NULL,
        operation_order_json TEXT NOT NULL,
        wire_batch_json TEXT NOT NULL,
        wire_sha256 TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS sync_batch_runtime (
        batch_id TEXT PRIMARY KEY REFERENCES sync_batch(batch_id) ON DELETE RESTRICT,
        state TEXT NOT NULL CHECK (state IN ('QUEUED','ACCEPTED','RETRYABLE','TERMINAL','QUARANTINED','FROZEN')),
        attempt_count INTEGER NOT NULL DEFAULT 0,
        retry_at TEXT,
        last_error_code TEXT,
        updated_at TEXT NOT NULL
      ) STRICT`,
      `ALTER TABLE operation_receipt ADD COLUMN facts_hash TEXT`,
      `CREATE TRIGGER IF NOT EXISTS sync_batch_wire_immutable_update
       BEFORE UPDATE ON sync_batch_wire
       BEGIN SELECT RAISE(ABORT, 'sync batch wire is immutable'); END`,
      `CREATE TRIGGER IF NOT EXISTS sync_batch_wire_immutable_delete
       BEFORE DELETE ON sync_batch_wire
       BEGIN SELECT RAISE(ABORT, 'sync batch wire is immutable'); END`,
      `INSERT OR IGNORE INTO sync_batch_runtime(batch_id,state,attempt_count,last_error_code,updated_at)
       SELECT batch_id,'QUARANTINED',0,'WIRE_BATCH_UNAVAILABLE',sealed_at FROM sync_batch`,
      `UPDATE operation_status SET state='QUARANTINED',last_error_code='WIRE_BATCH_UNAVAILABLE',updated_at=CURRENT_TIMESTAMP
       WHERE state IN ('QUEUED','ACCEPTED','RETRYABLE')
         AND op_id IN (SELECT op_id FROM operation_envelope WHERE batch_id NOT IN (SELECT batch_id FROM sync_batch_wire))`,
      `CREATE INDEX IF NOT EXISTS sync_batch_runtime_ready_idx ON sync_batch_runtime(state,retry_at,updated_at)`,
    ],
  },
  {
    id: 5,
    statements: [
      `CREATE TABLE IF NOT EXISTS sync_change_convergence (
        batch_id TEXT PRIMARY KEY REFERENCES sync_batch(batch_id) ON DELETE RESTRICT,
        state TEXT NOT NULL CHECK (state IN ('PENDING','CONVERGED','NEEDS_ACTION')),
        attempt_count INTEGER NOT NULL DEFAULT 0,
        retry_at TEXT,
        last_error_code TEXT,
        updated_at TEXT NOT NULL
      ) STRICT`,
      `CREATE INDEX IF NOT EXISTS sync_change_convergence_ready_idx
       ON sync_change_convergence(state,retry_at,updated_at)`,
      `INSERT OR IGNORE INTO sync_change_convergence(batch_id,state,attempt_count,updated_at)
       SELECT batch_id,'PENDING',0,updated_at FROM sync_batch_runtime WHERE state='TERMINAL'`,
    ],
  },
  {
    id: 6,
    statements: [
      'ALTER TABLE work_item ADD COLUMN quarantine_reason TEXT',
      `CREATE TABLE IF NOT EXISTS runtime_bootstrap_cache (
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        authz_version INTEGER NOT NULL,
        bootstrap_json TEXT NOT NULL,
        received_monotonic_ms INTEGER NOT NULL,
        cached_at TEXT NOT NULL,
        quarantined_at TEXT,
        quarantine_reason TEXT,
        PRIMARY KEY (company_id, principal_id)
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS my_work_cursor (
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        facility_id TEXT NOT NULL,
        cursor TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (company_id, principal_id, facility_id)
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS evidence_upload_attempt (
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        facility_id TEXT NOT NULL,
        local_id TEXT NOT NULL,
        attachment_id TEXT NOT NULL,
        upload_id TEXT NOT NULL,
        completion_json TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('PARTS_UPLOADED','COMPLETING','RETRYABLE','COMPLETE')),
        retry_at TEXT,
        last_error_code TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (company_id, principal_id, facility_id, local_id)
      ) STRICT`,
      `CREATE INDEX IF NOT EXISTS evidence_upload_attempt_attachment_idx
       ON evidence_upload_attempt(company_id,principal_id,facility_id,attachment_id)`,
      `CREATE TABLE IF NOT EXISTS work_submission_stage (
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        facility_id TEXT NOT NULL,
        local_id TEXT NOT NULL,
        stage_index INTEGER NOT NULL CHECK (stage_index >= 0),
        state TEXT NOT NULL CHECK (state IN ('QUEUED','SEALED','APPLIED','QUARANTINED')),
        operation_ids_json TEXT NOT NULL,
        batch_id TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (company_id, principal_id, facility_id, local_id, stage_index),
        FOREIGN KEY (company_id, principal_id, facility_id, local_id)
          REFERENCES work_item(company_id, principal_id, facility_id, local_id) ON DELETE CASCADE
      ) STRICT`,
      `CREATE UNIQUE INDEX IF NOT EXISTS work_submission_stage_batch_idx
       ON work_submission_stage(company_id,principal_id,facility_id,batch_id) WHERE batch_id IS NOT NULL`,
    ],
  },
  {
    id: 7,
    statements: [
      `ALTER TABLE authorization_snapshot ADD COLUMN account_access_mode TEXT NOT NULL DEFAULT 'BLOCKED'
       CHECK (account_access_mode IN ('FULL','READ_ONLY','BLOCKED'))`,
      'ALTER TABLE authorization_snapshot ADD COLUMN account_access_revision TEXT',
      `ALTER TABLE runtime_bootstrap_cache ADD COLUMN account_access_mode TEXT NOT NULL DEFAULT 'BLOCKED'
       CHECK (account_access_mode IN ('FULL','READ_ONLY','BLOCKED'))`,
      'ALTER TABLE runtime_bootstrap_cache ADD COLUMN account_access_revision TEXT',
      'ALTER TABLE offline_lease ADD COLUMN account_access_revision TEXT',
      'ALTER TABLE evidence_upload_attempt ADD COLUMN quarantined_at TEXT',
      'ALTER TABLE evidence_upload_attempt ADD COLUMN quarantine_reason TEXT',
      `UPDATE offline_lease SET quarantined_at=COALESCE(quarantined_at,CURRENT_TIMESTAMP)
       WHERE account_access_revision IS NULL`,
      `UPDATE operation_status SET state='QUARANTINED',last_error_code='ACCOUNT_AUTHORITY_MIGRATION_REQUIRED',
         updated_at=CURRENT_TIMESTAMP WHERE state IN ('QUEUED','RETRYABLE','ACCEPTED')`,
      `UPDATE sync_batch_runtime SET state='QUARANTINED',last_error_code='ACCOUNT_AUTHORITY_MIGRATION_REQUIRED',
         updated_at=CURRENT_TIMESTAMP WHERE state IN ('QUEUED','RETRYABLE','ACCEPTED')`,
      `UPDATE work_item SET sync_state='FROZEN',quarantine_reason='ACCOUNT_AUTHORITY_MIGRATION_REQUIRED',
         updated_at=CURRENT_TIMESTAMP WHERE tombstone=0 AND sync_state<>'CACHED'
         AND sync_state NOT IN ('FROZEN','QUARANTINED','APPLIED','REJECTED','CONFLICT')`,
      `UPDATE work_submission_stage SET state='QUARANTINED',updated_at=CURRENT_TIMESTAMP
       WHERE state IN ('QUEUED','SEALED')`,
      `UPDATE evidence_metadata SET sync_state='FROZEN',updated_at=CURRENT_TIMESTAMP
       WHERE tombstone=0 AND sync_state NOT IN ('REMOTE_AVAILABLE','REJECTED','QUARANTINED','FROZEN','DELETED')`,
      `UPDATE evidence_upload_attempt SET quarantined_at=CURRENT_TIMESTAMP,
         quarantine_reason='ACCOUNT_AUTHORITY_MIGRATION_REQUIRED'
       WHERE state<>'COMPLETE' AND quarantined_at IS NULL`,
      `CREATE TRIGGER IF NOT EXISTS evidence_upload_attempt_quarantine_update_guard
       BEFORE UPDATE ON evidence_upload_attempt
       WHEN OLD.quarantined_at IS NOT NULL
       BEGIN SELECT RAISE(ABORT, 'evidence upload authority quarantined'); END`,
      `CREATE TRIGGER IF NOT EXISTS evidence_upload_attempt_quarantine_insert_guard
       BEFORE INSERT ON evidence_upload_attempt
       WHEN EXISTS (
         SELECT 1 FROM evidence_metadata
         WHERE company_id=NEW.company_id AND principal_id=NEW.principal_id
           AND facility_id=NEW.facility_id AND local_id=NEW.local_id
           AND tombstone=0 AND sync_state IN ('FROZEN','QUARANTINED')
       )
       BEGIN SELECT RAISE(ABORT, 'evidence upload authority quarantined'); END`,
      `CREATE INDEX IF NOT EXISTS offline_lease_authority_scope_idx
       ON offline_lease(company_id,principal_id,facility_id,device_id,account_access_revision,expires_at)`,
    ],
  },
  {
    id: 8,
    statements: [
      `CREATE TRIGGER IF NOT EXISTS offline_lease_monotonic_quarantine_guard
       BEFORE UPDATE ON offline_lease
       WHEN OLD.quarantined_at IS NOT NULL
       BEGIN SELECT RAISE(ABORT, 'offline lease authority quarantined'); END`,
      `CREATE TRIGGER IF NOT EXISTS operation_status_monotonic_quarantine_guard
       BEFORE UPDATE OF state ON operation_status
       WHEN OLD.state='QUARANTINED' AND NEW.state<>'QUARANTINED'
       BEGIN SELECT RAISE(ABORT, 'operation authority quarantined'); END`,
      `CREATE TRIGGER IF NOT EXISTS sync_batch_runtime_monotonic_quarantine_guard
       BEFORE UPDATE OF state ON sync_batch_runtime
       WHEN OLD.state IN ('QUARANTINED','FROZEN') AND NEW.state<>OLD.state
       BEGIN SELECT RAISE(ABORT, 'sync batch authority quarantined'); END`,
    ],
  },
  {
    id: 9,
    statements: [
      `CREATE TABLE IF NOT EXISTS facility_selection (
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        authz_version INTEGER NOT NULL CHECK (authz_version > 0),
        facility_id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK (revision > 0),
        updated_at TEXT NOT NULL,
        PRIMARY KEY (company_id, principal_id)
      ) STRICT`,
      `CREATE INDEX IF NOT EXISTS facility_selection_authority_idx
       ON facility_selection(company_id, principal_id, authz_version, facility_id, revision)`,
    ],
  },
  {
    id: 10,
    statements: [
      `ALTER TABLE work_submission_stage RENAME TO work_submission_stage_v9`,
      `ALTER TABLE work_item RENAME TO work_item_v9`,
      `ALTER TABLE my_work_cursor RENAME TO my_work_cursor_v9`,
      `DROP INDEX work_submission_stage_batch_idx`,
      `DROP INDEX work_item_server_scope_idx`,
      `CREATE TABLE work_item (
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        authz_version INTEGER NOT NULL CHECK (authz_version >= 0),
        facility_id TEXT NOT NULL,
        local_id TEXT NOT NULL,
        server_id TEXT,
        base_version TEXT,
        server_version TEXT,
        tombstone INTEGER NOT NULL DEFAULT 0 CHECK (tombstone IN (0, 1)),
        sync_state TEXT NOT NULL,
        quarantine_reason TEXT,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (company_id, principal_id, authz_version, facility_id, local_id)
      ) STRICT`,
      `INSERT INTO work_item(
        company_id,principal_id,authz_version,facility_id,local_id,server_id,base_version,server_version,
        tombstone,sync_state,quarantine_reason,payload_json,updated_at
      )
      SELECT company_id,principal_id,
        CASE WHEN sync_state='CACHED' AND authority_exact=1 THEN current_authz_version ELSE 0 END,
        facility_id,local_id,server_id,base_version,server_version,tombstone,
        CASE WHEN sync_state='CACHED' AND authority_exact=1 THEN 'CACHED' ELSE 'FROZEN' END,
        CASE WHEN sync_state='CACHED' AND authority_exact=1
          THEN NULL ELSE 'AUTHORIZATION_MIGRATION_REQUIRED' END,
        CASE WHEN sync_state='CACHED' AND authority_exact=1
          THEN json_set(payload_json,'$.authzVersion',current_authz_version) ELSE payload_json END,
        updated_at
      FROM (
        SELECT w.*,a.authz_version AS current_authz_version,
          CASE WHEN a.authz_version IS NOT NULL AND json_valid(w.payload_json)=1
            AND CASE WHEN json_valid(a.snapshot_json)=1 THEN
              json_extract(a.snapshot_json,'$.companyId')=w.company_id
              AND json_extract(a.snapshot_json,'$.principalId')=w.principal_id
              AND json_extract(a.snapshot_json,'$.authzVersion')=a.authz_version
            ELSE 0 END
          THEN 1 ELSE 0 END AS authority_exact
        FROM work_item_v9 w
        LEFT JOIN authorization_snapshot a
          ON a.company_id=w.company_id AND a.principal_id=w.principal_id
      )`,
      `CREATE INDEX work_item_server_scope_idx
       ON work_item(company_id, principal_id, authz_version, facility_id, server_id)`,
      `CREATE TABLE work_submission_stage (
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        authz_version INTEGER NOT NULL CHECK (authz_version >= 0),
        facility_id TEXT NOT NULL,
        local_id TEXT NOT NULL,
        stage_index INTEGER NOT NULL CHECK (stage_index >= 0),
        state TEXT NOT NULL CHECK (state IN ('QUEUED','SEALED','APPLIED','QUARANTINED')),
        operation_ids_json TEXT NOT NULL,
        batch_id TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (company_id, principal_id, authz_version, facility_id, local_id, stage_index),
        FOREIGN KEY (company_id, principal_id, authz_version, facility_id, local_id)
          REFERENCES work_item(company_id, principal_id, authz_version, facility_id, local_id) ON DELETE CASCADE
      ) STRICT`,
      `INSERT INTO work_submission_stage(
        company_id,principal_id,authz_version,facility_id,local_id,stage_index,state,
        operation_ids_json,batch_id,updated_at
      )
      SELECT s.company_id,s.principal_id,w.authz_version,s.facility_id,s.local_id,s.stage_index,
        CASE WHEN w.authz_version=0 AND s.state IN ('QUEUED','SEALED') THEN 'QUARANTINED' ELSE s.state END,
        s.operation_ids_json,s.batch_id,s.updated_at
      FROM work_submission_stage_v9 s
      JOIN work_item w ON w.company_id=s.company_id AND w.principal_id=s.principal_id
        AND w.facility_id=s.facility_id AND w.local_id=s.local_id`,
      `CREATE UNIQUE INDEX work_submission_stage_batch_idx
       ON work_submission_stage(company_id,principal_id,authz_version,facility_id,batch_id)
       WHERE batch_id IS NOT NULL`,
      `CREATE TRIGGER work_item_monotonic_authority_guard
       BEFORE UPDATE OF authz_version,sync_state ON work_item
       WHEN NEW.authz_version<>OLD.authz_version
         OR (OLD.sync_state IN ('FROZEN','QUARANTINED') AND NEW.sync_state<>OLD.sync_state)
       BEGIN SELECT RAISE(ABORT, 'work authority is immutable'); END`,
      `CREATE TRIGGER work_item_monotonic_authority_delete_guard
       BEFORE DELETE ON work_item
       WHEN OLD.authz_version=0 OR OLD.sync_state IN ('FROZEN','QUARANTINED')
       BEGIN SELECT RAISE(ABORT, 'work authority is immutable'); END`,
      `CREATE TRIGGER work_submission_stage_monotonic_authority_guard
       BEFORE UPDATE OF authz_version,state ON work_submission_stage
       WHEN NEW.authz_version<>OLD.authz_version
         OR (OLD.state='QUARANTINED' AND NEW.state<>'QUARANTINED')
       BEGIN SELECT RAISE(ABORT, 'work submission authority is immutable'); END`,
      `CREATE TRIGGER work_submission_stage_monotonic_authority_delete_guard
       BEFORE DELETE ON work_submission_stage
       WHEN OLD.authz_version=0 OR OLD.state='QUARANTINED'
       BEGIN SELECT RAISE(ABORT, 'work submission authority is immutable'); END`,
      `CREATE TABLE work_selection (
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        authz_version INTEGER NOT NULL CHECK (authz_version > 0),
        facility_id TEXT NOT NULL,
        selected_work_local_id TEXT,
        revision INTEGER NOT NULL CHECK (revision > 0),
        updated_at TEXT NOT NULL,
        PRIMARY KEY (company_id, principal_id, authz_version, facility_id)
      ) STRICT`,
      `CREATE INDEX work_selection_target_idx
       ON work_selection(company_id,principal_id,authz_version,facility_id,selected_work_local_id,revision)`,
      `CREATE TABLE my_work_cursor (
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        authz_version INTEGER NOT NULL CHECK (authz_version >= 0),
        facility_id TEXT NOT NULL,
        cursor TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (company_id, principal_id, authz_version, facility_id)
      ) STRICT`,
      `INSERT INTO my_work_cursor(company_id,principal_id,authz_version,facility_id,cursor,updated_at)
       SELECT company_id,principal_id,0,facility_id,cursor,updated_at FROM my_work_cursor_v9`,
      `CREATE INDEX my_work_cursor_authority_idx
       ON my_work_cursor(company_id,principal_id,authz_version,facility_id,updated_at)`,
      `DROP TABLE work_submission_stage_v9`,
      `DROP TABLE work_item_v9`,
      `DROP TABLE my_work_cursor_v9`,
    ],
  },
  {
    id: 11,
    statements: [
      `CREATE TABLE evidence_multipart_manifest (
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        facility_id TEXT NOT NULL,
        local_id TEXT NOT NULL,
        generation INTEGER NOT NULL CHECK (generation > 0),
        attachment_id TEXT NOT NULL,
        upload_id TEXT NOT NULL,
        protocol_version INTEGER NOT NULL CHECK (protocol_version >= 2),
        expires_at TEXT NOT NULL,
        byte_size INTEGER NOT NULL CHECK (byte_size > 0),
        part_count INTEGER NOT NULL CHECK (part_count > 0 AND part_count <= 10000),
        manifest_json TEXT NOT NULL CHECK (json_valid(manifest_json) = 1),
        created_at TEXT NOT NULL,
        PRIMARY KEY (company_id, principal_id, facility_id, local_id, generation),
        FOREIGN KEY (company_id, principal_id, facility_id, local_id)
          REFERENCES evidence_metadata(company_id, principal_id, facility_id, local_id) ON DELETE RESTRICT
      ) STRICT`,
      `CREATE INDEX evidence_multipart_manifest_current_idx
       ON evidence_multipart_manifest(company_id,principal_id,facility_id,local_id,generation DESC)`,
      `CREATE TABLE evidence_multipart_part (
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        facility_id TEXT NOT NULL,
        local_id TEXT NOT NULL,
        generation INTEGER NOT NULL CHECK (generation > 0),
        part_number INTEGER NOT NULL CHECK (part_number > 0 AND part_number <= 10000),
        byte_start INTEGER NOT NULL CHECK (byte_start >= 0),
        byte_end_exclusive INTEGER NOT NULL CHECK (byte_end_exclusive > byte_start),
        byte_length INTEGER NOT NULL CHECK (byte_length = byte_end_exclusive - byte_start),
        etag TEXT NOT NULL CHECK (
          length(etag) > 0 AND length(etag) <= 1024
          AND instr(etag,char(10))=0 AND instr(etag,char(13))=0
        ),
        updated_at TEXT NOT NULL,
        PRIMARY KEY (company_id, principal_id, facility_id, local_id, generation, part_number),
        FOREIGN KEY (company_id, principal_id, facility_id, local_id, generation)
          REFERENCES evidence_multipart_manifest(company_id, principal_id, facility_id, local_id, generation)
          ON DELETE RESTRICT
      ) STRICT`,
      `CREATE TRIGGER evidence_multipart_manifest_authority_insert_guard
       BEFORE INSERT ON evidence_multipart_manifest
       WHEN NOT EXISTS (
         SELECT 1 FROM evidence_metadata e
         WHERE e.company_id=NEW.company_id AND e.principal_id=NEW.principal_id
           AND e.facility_id=NEW.facility_id AND e.local_id=NEW.local_id
           AND e.tombstone=0 AND e.sync_state NOT IN ('FROZEN','QUARANTINED')
       ) OR EXISTS (
         SELECT 1 FROM evidence_upload_attempt a
         WHERE a.company_id=NEW.company_id AND a.principal_id=NEW.principal_id
           AND a.facility_id=NEW.facility_id AND a.local_id=NEW.local_id
           AND a.quarantined_at IS NOT NULL
       )
       BEGIN SELECT RAISE(ABORT, 'evidence multipart authority is frozen'); END`,
      `CREATE TRIGGER evidence_multipart_part_authority_insert_guard
       BEFORE INSERT ON evidence_multipart_part
       WHEN NOT EXISTS (
         SELECT 1 FROM evidence_metadata e
         WHERE e.company_id=NEW.company_id AND e.principal_id=NEW.principal_id
           AND e.facility_id=NEW.facility_id AND e.local_id=NEW.local_id
           AND e.tombstone=0 AND e.sync_state NOT IN ('FROZEN','QUARANTINED')
       ) OR EXISTS (
         SELECT 1 FROM evidence_upload_attempt a
         WHERE a.company_id=NEW.company_id AND a.principal_id=NEW.principal_id
           AND a.facility_id=NEW.facility_id AND a.local_id=NEW.local_id
           AND a.quarantined_at IS NOT NULL
       )
       BEGIN SELECT RAISE(ABORT, 'evidence multipart authority is frozen'); END`,
      `CREATE TRIGGER evidence_multipart_part_range_insert_guard
       BEFORE INSERT ON evidence_multipart_part
       WHEN NOT EXISTS (
         SELECT 1 FROM evidence_multipart_manifest m, json_each(m.manifest_json, '$.parts') p
         WHERE m.company_id=NEW.company_id AND m.principal_id=NEW.principal_id
           AND m.facility_id=NEW.facility_id AND m.local_id=NEW.local_id
           AND m.generation=NEW.generation
           AND CAST(json_extract(p.value, '$.partNumber') AS INTEGER)=NEW.part_number
           AND CAST(json_extract(p.value, '$.byteStart') AS INTEGER)=NEW.byte_start
           AND CAST(json_extract(p.value, '$.byteEndExclusive') AS INTEGER)=NEW.byte_end_exclusive
           AND CAST(json_extract(p.value, '$.byteLength') AS INTEGER)=NEW.byte_length
       )
       BEGIN SELECT RAISE(ABORT, 'evidence multipart range mismatch'); END`,
      `CREATE TRIGGER evidence_multipart_manifest_immutable_update_guard
       BEFORE UPDATE ON evidence_multipart_manifest
       BEGIN SELECT RAISE(ABORT, 'evidence multipart manifest is immutable'); END`,
      `CREATE TRIGGER evidence_multipart_manifest_immutable_delete_guard
       BEFORE DELETE ON evidence_multipart_manifest
       BEGIN SELECT RAISE(ABORT, 'evidence multipart manifest is immutable'); END`,
      `CREATE TRIGGER evidence_multipart_part_immutable_update_guard
       BEFORE UPDATE ON evidence_multipart_part
       BEGIN SELECT RAISE(ABORT, 'evidence multipart part is immutable'); END`,
      `CREATE TRIGGER evidence_multipart_part_immutable_delete_guard
       BEFORE DELETE ON evidence_multipart_part
       BEGIN SELECT RAISE(ABORT, 'evidence multipart part is immutable'); END`,
    ],
  },
  {
    id: 12,
    statements: [
      `UPDATE evidence_upload_attempt
       SET quarantined_at=CURRENT_TIMESTAMP,quarantine_reason='AUTHORIZATION_MIGRATION_REQUIRED'
       WHERE state<>'COMPLETE' AND quarantined_at IS NULL`,
      `UPDATE evidence_metadata
       SET sync_state='FROZEN',
         payload_json=json_set(payload_json,
           '$.lifecycleState','FROZEN',
           '$.multipartRecoveryState','QUARANTINED',
           '$.multipartRecoveryReason','AUTHORIZATION_MIGRATION_REQUIRED'),
         updated_at=CURRENT_TIMESTAMP
       WHERE tombstone=0
         AND sync_state NOT IN ('REMOTE_AVAILABLE','REJECTED','QUARANTINED','DELETED')
         AND EXISTS (
           SELECT 1 FROM evidence_multipart_manifest legacy
           WHERE legacy.company_id=evidence_metadata.company_id
             AND legacy.principal_id=evidence_metadata.principal_id
             AND legacy.facility_id=evidence_metadata.facility_id
             AND legacy.local_id=evidence_metadata.local_id
         )
         AND NOT EXISTS (
           SELECT 1 FROM evidence_upload_attempt completed
           WHERE completed.company_id=evidence_metadata.company_id
             AND completed.principal_id=evidence_metadata.principal_id
             AND completed.facility_id=evidence_metadata.facility_id
             AND completed.local_id=evidence_metadata.local_id
             AND completed.state='COMPLETE'
         )`,
      `CREATE TABLE evidence_upload_attempt_v12 (
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        authz_version INTEGER NOT NULL CHECK (authz_version > 0),
        facility_id TEXT NOT NULL,
        local_id TEXT NOT NULL,
        attachment_id TEXT NOT NULL,
        upload_id TEXT NOT NULL,
        completion_json TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('PARTS_UPLOADED','COMPLETING','RETRYABLE','COMPLETE')),
        retry_at TEXT,
        last_error_code TEXT,
        updated_at TEXT NOT NULL,
        quarantined_at TEXT,
        quarantine_reason TEXT,
        PRIMARY KEY (company_id, principal_id, authz_version, facility_id, local_id)
      ) STRICT`,
      `CREATE INDEX evidence_upload_attempt_v12_attachment_idx
       ON evidence_upload_attempt_v12(
         company_id,principal_id,authz_version,facility_id,attachment_id
       )`,
      `CREATE TABLE evidence_multipart_manifest_v12 (
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        authz_version INTEGER NOT NULL CHECK (authz_version > 0),
        facility_id TEXT NOT NULL,
        local_id TEXT NOT NULL,
        generation INTEGER NOT NULL CHECK (generation > 0),
        attachment_id TEXT NOT NULL,
        upload_id TEXT NOT NULL,
        protocol_version INTEGER NOT NULL CHECK (protocol_version >= 2),
        expires_at TEXT NOT NULL,
        byte_size INTEGER NOT NULL CHECK (byte_size > 0),
        part_count INTEGER NOT NULL CHECK (part_count > 0 AND part_count <= 10000),
        manifest_json TEXT NOT NULL CHECK (json_valid(manifest_json) = 1),
        created_at TEXT NOT NULL,
        PRIMARY KEY (company_id, principal_id, authz_version, facility_id, local_id, generation)
      ) STRICT`,
      `CREATE INDEX evidence_multipart_manifest_v12_current_idx
       ON evidence_multipart_manifest_v12(
         company_id,principal_id,authz_version,facility_id,local_id,generation DESC
       )`,
      `CREATE TABLE evidence_multipart_part_v12 (
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        authz_version INTEGER NOT NULL CHECK (authz_version > 0),
        facility_id TEXT NOT NULL,
        local_id TEXT NOT NULL,
        generation INTEGER NOT NULL CHECK (generation > 0),
        part_number INTEGER NOT NULL CHECK (part_number > 0 AND part_number <= 10000),
        byte_start INTEGER NOT NULL CHECK (byte_start >= 0),
        byte_end_exclusive INTEGER NOT NULL CHECK (byte_end_exclusive > byte_start),
        byte_length INTEGER NOT NULL CHECK (byte_length = byte_end_exclusive - byte_start),
        etag TEXT NOT NULL CHECK (
          length(etag) > 0 AND length(etag) <= 1024
          AND instr(etag,char(10))=0 AND instr(etag,char(13))=0
        ),
        updated_at TEXT NOT NULL,
        PRIMARY KEY (
          company_id, principal_id, authz_version, facility_id, local_id, generation, part_number
        ),
        FOREIGN KEY (company_id, principal_id, authz_version, facility_id, local_id, generation)
          REFERENCES evidence_multipart_manifest_v12(
            company_id, principal_id, authz_version, facility_id, local_id, generation
          ) ON DELETE RESTRICT
      ) STRICT`,
      `CREATE TRIGGER evidence_upload_attempt_v12_authority_insert_guard
       BEFORE INSERT ON evidence_upload_attempt_v12
       WHEN NOT EXISTS (
         SELECT 1 FROM evidence_metadata e
         WHERE e.company_id=NEW.company_id AND e.principal_id=NEW.principal_id
           AND e.facility_id=NEW.facility_id AND e.local_id=NEW.local_id
           AND e.tombstone=0 AND e.sync_state NOT IN ('FROZEN','QUARANTINED')
           AND json_valid(e.payload_json)=1
           AND CAST(json_extract(e.payload_json,'$.authzVersion') AS INTEGER)=NEW.authz_version
       )
       BEGIN SELECT RAISE(ABORT, 'evidence upload v12 authority is frozen'); END`,
      `CREATE TRIGGER evidence_upload_attempt_v12_scope_update_guard
       BEFORE UPDATE OF company_id,principal_id,authz_version,facility_id,local_id
       ON evidence_upload_attempt_v12
       WHEN NEW.company_id<>OLD.company_id OR NEW.principal_id<>OLD.principal_id
         OR NEW.authz_version<>OLD.authz_version OR NEW.facility_id<>OLD.facility_id
         OR NEW.local_id<>OLD.local_id
       BEGIN SELECT RAISE(ABORT, 'evidence upload v12 scope is immutable'); END`,
      `CREATE TRIGGER evidence_upload_attempt_v12_authority_update_guard
       BEFORE UPDATE ON evidence_upload_attempt_v12
       WHEN NEW.quarantined_at IS NULL AND NOT EXISTS (
         SELECT 1 FROM evidence_metadata e
         WHERE e.company_id=NEW.company_id AND e.principal_id=NEW.principal_id
           AND e.facility_id=NEW.facility_id AND e.local_id=NEW.local_id AND e.tombstone=0
           AND json_valid(e.payload_json)=1
           AND CAST(json_extract(e.payload_json,'$.authzVersion') AS INTEGER)=NEW.authz_version
           AND (NEW.state='COMPLETE' OR e.sync_state NOT IN ('FROZEN','QUARANTINED'))
       )
       BEGIN SELECT RAISE(ABORT, 'evidence upload v12 authority is frozen'); END`,
      `CREATE TRIGGER evidence_upload_attempt_v12_quarantine_update_guard
       BEFORE UPDATE ON evidence_upload_attempt_v12
       WHEN OLD.quarantined_at IS NOT NULL
       BEGIN SELECT RAISE(ABORT, 'evidence upload v12 authority quarantined'); END`,
      `CREATE TRIGGER evidence_upload_attempt_v12_quarantine_insert_guard
       BEFORE INSERT ON evidence_upload_attempt_v12
       WHEN NEW.quarantined_at IS NOT NULL
       BEGIN SELECT RAISE(ABORT, 'evidence upload v12 cannot start quarantined'); END`,
      `CREATE TRIGGER evidence_metadata_v12_upload_authority_freeze
       AFTER UPDATE OF sync_state,payload_json ON evidence_metadata
       WHEN NEW.sync_state='FROZEN'
         OR (json_valid(OLD.payload_json)=1 AND json_valid(NEW.payload_json)=1
           AND CAST(json_extract(OLD.payload_json,'$.authzVersion') AS INTEGER)
             IS NOT CAST(json_extract(NEW.payload_json,'$.authzVersion') AS INTEGER))
       BEGIN
         UPDATE evidence_upload_attempt_v12
         SET quarantined_at=COALESCE(quarantined_at,CURRENT_TIMESTAMP),
           quarantine_reason=COALESCE(quarantine_reason,'AUTHORIZATION_REVOKED'),updated_at=CURRENT_TIMESTAMP
         WHERE company_id=NEW.company_id AND principal_id=NEW.principal_id
           AND facility_id=NEW.facility_id AND local_id=NEW.local_id
           AND state<>'COMPLETE' AND quarantined_at IS NULL;
       END`,
      `CREATE TRIGGER evidence_multipart_manifest_v12_authority_insert_guard
       BEFORE INSERT ON evidence_multipart_manifest_v12
       WHEN NOT EXISTS (
         SELECT 1 FROM evidence_metadata e
         WHERE e.company_id=NEW.company_id AND e.principal_id=NEW.principal_id
           AND e.facility_id=NEW.facility_id AND e.local_id=NEW.local_id
           AND e.tombstone=0 AND e.sync_state NOT IN ('FROZEN','QUARANTINED')
           AND json_valid(e.payload_json)=1
           AND CAST(json_extract(e.payload_json,'$.authzVersion') AS INTEGER)=NEW.authz_version
       ) OR EXISTS (
         SELECT 1 FROM evidence_upload_attempt_v12 a
         WHERE a.company_id=NEW.company_id AND a.principal_id=NEW.principal_id
           AND a.authz_version=NEW.authz_version AND a.facility_id=NEW.facility_id
           AND a.local_id=NEW.local_id AND a.quarantined_at IS NOT NULL
       )
       BEGIN SELECT RAISE(ABORT, 'evidence multipart v12 authority is frozen'); END`,
      `CREATE TRIGGER evidence_multipart_part_v12_authority_insert_guard
       BEFORE INSERT ON evidence_multipart_part_v12
       WHEN NOT EXISTS (
         SELECT 1 FROM evidence_metadata e
         WHERE e.company_id=NEW.company_id AND e.principal_id=NEW.principal_id
           AND e.facility_id=NEW.facility_id AND e.local_id=NEW.local_id
           AND e.tombstone=0 AND e.sync_state NOT IN ('FROZEN','QUARANTINED')
           AND json_valid(e.payload_json)=1
           AND CAST(json_extract(e.payload_json,'$.authzVersion') AS INTEGER)=NEW.authz_version
       ) OR EXISTS (
         SELECT 1 FROM evidence_upload_attempt_v12 a
         WHERE a.company_id=NEW.company_id AND a.principal_id=NEW.principal_id
           AND a.authz_version=NEW.authz_version AND a.facility_id=NEW.facility_id
           AND a.local_id=NEW.local_id AND a.quarantined_at IS NOT NULL
       )
       BEGIN SELECT RAISE(ABORT, 'evidence multipart v12 authority is frozen'); END`,
      `CREATE TRIGGER evidence_multipart_part_v12_range_insert_guard
       BEFORE INSERT ON evidence_multipart_part_v12
       WHEN NOT EXISTS (
         SELECT 1 FROM evidence_multipart_manifest_v12 m, json_each(m.manifest_json, '$.parts') p
         WHERE m.company_id=NEW.company_id AND m.principal_id=NEW.principal_id
           AND m.authz_version=NEW.authz_version AND m.facility_id=NEW.facility_id
           AND m.local_id=NEW.local_id AND m.generation=NEW.generation
           AND CAST(json_extract(p.value, '$.partNumber') AS INTEGER)=NEW.part_number
           AND CAST(json_extract(p.value, '$.byteStart') AS INTEGER)=NEW.byte_start
           AND CAST(json_extract(p.value, '$.byteEndExclusive') AS INTEGER)=NEW.byte_end_exclusive
           AND CAST(json_extract(p.value, '$.byteLength') AS INTEGER)=NEW.byte_length
       )
       BEGIN SELECT RAISE(ABORT, 'evidence multipart v12 range mismatch'); END`,
      `CREATE TRIGGER evidence_multipart_manifest_v12_immutable_update_guard
       BEFORE UPDATE ON evidence_multipart_manifest_v12
       BEGIN SELECT RAISE(ABORT, 'evidence multipart v12 manifest is immutable'); END`,
      `CREATE TRIGGER evidence_multipart_manifest_v12_immutable_delete_guard
       BEFORE DELETE ON evidence_multipart_manifest_v12
       BEGIN SELECT RAISE(ABORT, 'evidence multipart v12 manifest is immutable'); END`,
      `CREATE TRIGGER evidence_multipart_part_v12_immutable_update_guard
       BEFORE UPDATE ON evidence_multipart_part_v12
       BEGIN SELECT RAISE(ABORT, 'evidence multipart v12 part is immutable'); END`,
      `CREATE TRIGGER evidence_multipart_part_v12_immutable_delete_guard
       BEFORE DELETE ON evidence_multipart_part_v12
       BEGIN SELECT RAISE(ABORT, 'evidence multipart v12 part is immutable'); END`,
    ],
  },
  {
    id: 13,
    statements: [
      `CREATE TABLE sync_recovery_intent (
        intent_id TEXT PRIMARY KEY,
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        authz_version INTEGER NOT NULL CHECK (authz_version > 0),
        facility_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        action TEXT NOT NULL CHECK (action IN ('RETRY','DEFER','CORRECT','OMIT')),
        expected_state TEXT NOT NULL CHECK (expected_state IN ('RETRYABLE','CONFLICT','REJECTED','QUARANTINED')),
        expected_base_version TEXT,
        idempotency_key TEXT NOT NULL,
        defer_until TEXT,
        command_json TEXT NOT NULL CHECK (json_valid(command_json)=1 AND length(command_json)<=4096),
        command_hash TEXT NOT NULL CHECK (length(command_hash)=64 AND command_hash NOT GLOB '*[^0-9a-f]*'),
        state TEXT NOT NULL CHECK (state IN ('PENDING','COMPLETED','QUARANTINED')),
        completion_receipt_hash TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT,
        quarantine_reason TEXT,
        CHECK (
          (state='PENDING' AND completion_receipt_hash IS NULL AND completed_at IS NULL AND quarantine_reason IS NULL)
          OR (state='COMPLETED' AND completion_receipt_hash IS NOT NULL AND completed_at IS NOT NULL AND quarantine_reason IS NULL)
          OR (state='QUARANTINED' AND completion_receipt_hash IS NULL AND completed_at IS NULL AND quarantine_reason IS NOT NULL)
        ),
        UNIQUE (company_id,principal_id,device_id,idempotency_key)
      ) STRICT`,
      `CREATE UNIQUE INDEX sync_recovery_intent_active_scope_idx
       ON sync_recovery_intent(
         company_id,principal_id,authz_version,facility_id,device_id,
         operation_id,action,expected_state,ifnull(expected_base_version,'')
       ) WHERE state='PENDING'`,
      `CREATE INDEX sync_recovery_intent_scope_idx
       ON sync_recovery_intent(
         company_id,principal_id,authz_version,facility_id,device_id,state,updated_at
       )`,
      `CREATE TABLE sync_recovery_receipt (
        receipt_hash TEXT PRIMARY KEY CHECK (length(receipt_hash)=64 AND receipt_hash NOT GLOB '*[^0-9a-f]*'),
        intent_id TEXT NOT NULL UNIQUE REFERENCES sync_recovery_intent(intent_id) ON DELETE RESTRICT,
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        authz_version INTEGER NOT NULL CHECK (authz_version > 0),
        facility_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        action TEXT NOT NULL CHECK (action IN ('RETRY','DEFER','CORRECT','OMIT')),
        outcome TEXT NOT NULL CHECK (outcome IN ('REQUEUED','DEFERRED','CORRECTION_REQUIRED','OMITTED')),
        request_hash TEXT NOT NULL CHECK (length(request_hash)=64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
        response_hash TEXT NOT NULL CHECK (length(response_hash)=64 AND response_hash NOT GLOB '*[^0-9a-f]*'),
        response_json TEXT NOT NULL CHECK (json_valid(response_json)=1 AND length(response_json)<=4096),
        processed_at TEXT NOT NULL,
        received_at TEXT NOT NULL
      ) STRICT`,
      `CREATE INDEX sync_recovery_receipt_scope_idx
       ON sync_recovery_receipt(
         company_id,principal_id,authz_version,facility_id,device_id,received_at,receipt_hash
       )`,
      `CREATE TRIGGER sync_recovery_intent_binding_update_guard
       BEFORE UPDATE ON sync_recovery_intent
       WHEN NEW.intent_id<>OLD.intent_id OR NEW.company_id<>OLD.company_id
         OR NEW.principal_id<>OLD.principal_id OR NEW.authz_version<>OLD.authz_version
         OR NEW.facility_id<>OLD.facility_id OR NEW.device_id<>OLD.device_id
         OR NEW.operation_id<>OLD.operation_id OR NEW.action<>OLD.action
         OR NEW.expected_state<>OLD.expected_state
         OR NEW.expected_base_version IS NOT OLD.expected_base_version
         OR NEW.idempotency_key<>OLD.idempotency_key OR NEW.defer_until IS NOT OLD.defer_until
         OR NEW.command_json<>OLD.command_json OR NEW.command_hash<>OLD.command_hash
         OR NEW.created_at<>OLD.created_at
       BEGIN SELECT RAISE(ABORT, 'sync recovery intent binding is immutable'); END`,
      `CREATE TRIGGER sync_recovery_intent_state_guard
       BEFORE UPDATE OF state,completion_receipt_hash,completed_at,quarantine_reason ON sync_recovery_intent
       WHEN OLD.state<>'PENDING' OR NEW.state NOT IN ('COMPLETED','QUARANTINED')
       BEGIN SELECT RAISE(ABORT, 'sync recovery intent state is terminal'); END`,
      `CREATE TRIGGER sync_recovery_intent_completion_guard
       BEFORE UPDATE OF state,completion_receipt_hash ON sync_recovery_intent
       WHEN NEW.state='COMPLETED' AND NOT EXISTS (
         SELECT 1 FROM sync_recovery_receipt r
         WHERE r.intent_id=OLD.intent_id AND r.receipt_hash=NEW.completion_receipt_hash
           AND r.company_id=OLD.company_id AND r.principal_id=OLD.principal_id
           AND r.authz_version=OLD.authz_version AND r.facility_id=OLD.facility_id
           AND r.device_id=OLD.device_id AND r.request_hash=OLD.command_hash
       )
       BEGIN SELECT RAISE(ABORT, 'sync recovery intent receipt mismatch'); END`,
      `CREATE TRIGGER sync_recovery_intent_delete_guard
       BEFORE DELETE ON sync_recovery_intent
       BEGIN SELECT RAISE(ABORT, 'sync recovery intent is append only'); END`,
      `CREATE TRIGGER sync_recovery_receipt_scope_insert_guard
       BEFORE INSERT ON sync_recovery_receipt
       WHEN NOT EXISTS (
         SELECT 1 FROM sync_recovery_intent i
         WHERE i.intent_id=NEW.intent_id AND i.company_id=NEW.company_id
           AND i.principal_id=NEW.principal_id AND i.authz_version=NEW.authz_version
           AND i.facility_id=NEW.facility_id AND i.device_id=NEW.device_id
           AND i.operation_id=NEW.operation_id AND i.action=NEW.action
           AND i.command_hash=NEW.request_hash AND i.state='PENDING'
       )
       BEGIN SELECT RAISE(ABORT, 'sync recovery receipt scope mismatch'); END`,
      `CREATE TRIGGER sync_recovery_receipt_immutable_update_guard
       BEFORE UPDATE ON sync_recovery_receipt
       BEGIN SELECT RAISE(ABORT, 'sync recovery receipt is immutable'); END`,
      `CREATE TRIGGER sync_recovery_receipt_immutable_delete_guard
       BEFORE DELETE ON sync_recovery_receipt
       BEGIN SELECT RAISE(ABORT, 'sync recovery receipt is immutable'); END`,
    ],
  },
  {
    id: 14,
    statements: [
      `CREATE TABLE field_projection_cache (
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        authz_version INTEGER NOT NULL CHECK (authz_version > 0),
        facility_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('SUPER_ADMIN','ADMIN','MANAGER','TECHNICIAN','VIEWER','REQUESTER')),
        capability_fingerprint TEXT NOT NULL,
        projection_kind TEXT NOT NULL CHECK (projection_kind IN ('REQUESTS','REQUEST_DETAIL','ASSETS','ASSET_DETAIL','INBOX')),
        query_hash TEXT NOT NULL,
        schema_version INTEGER NOT NULL CHECK (schema_version = 1),
        payload_json TEXT NOT NULL CHECK (json_valid(payload_json) = 1),
        payload_hash TEXT NOT NULL,
        cached_at TEXT NOT NULL,
        invalidated_at TEXT,
        invalidation_reason TEXT,
        PRIMARY KEY (
          company_id,principal_id,authz_version,facility_id,device_id,role,
          capability_fingerprint,projection_kind,query_hash
        )
      ) STRICT`,
      `CREATE INDEX field_projection_cache_scope_idx
       ON field_projection_cache(
         company_id,principal_id,authz_version,facility_id,device_id,role,
         capability_fingerprint,projection_kind,cached_at
       )`,
      `CREATE TRIGGER field_projection_cache_scope_guard
       BEFORE UPDATE OF company_id,principal_id,authz_version,facility_id,device_id,role,
         capability_fingerprint,projection_kind,query_hash ON field_projection_cache
       WHEN NEW.company_id<>OLD.company_id OR NEW.principal_id<>OLD.principal_id
         OR NEW.authz_version<>OLD.authz_version OR NEW.facility_id<>OLD.facility_id
         OR NEW.device_id<>OLD.device_id OR NEW.role<>OLD.role
         OR NEW.capability_fingerprint<>OLD.capability_fingerprint
         OR NEW.projection_kind<>OLD.projection_kind OR NEW.query_hash<>OLD.query_hash
       BEGIN SELECT RAISE(ABORT, 'field projection scope is immutable'); END`,
      `CREATE TRIGGER field_projection_cache_monotonic_invalidation_guard
       BEFORE UPDATE ON field_projection_cache
       WHEN OLD.invalidated_at IS NOT NULL
       BEGIN SELECT RAISE(ABORT, 'field projection invalidation is monotonic'); END`,
      `CREATE TRIGGER field_projection_cache_invalidated_delete_guard
       BEFORE DELETE ON field_projection_cache
       WHEN OLD.invalidated_at IS NOT NULL
       BEGIN SELECT RAISE(ABORT, 'invalid field projection is retained'); END`,
    ],
  },
  {
    id: 15,
    statements: [
      `CREATE TABLE field_projection_cache_v15 (
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        authz_version INTEGER NOT NULL CHECK (authz_version > 0),
        facility_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('SUPER_ADMIN','ADMIN','MANAGER','TECHNICIAN','VIEWER','REQUESTER')),
        capability_fingerprint TEXT NOT NULL CHECK (length(capability_fingerprint)=64 AND capability_fingerprint NOT GLOB '*[^0-9a-f]*'),
        projection_kind TEXT NOT NULL CHECK (projection_kind IN ('REQUESTS','REQUEST_DETAIL','ASSETS','ASSET_DETAIL','INBOX')),
        query_hash TEXT NOT NULL CHECK (length(query_hash)=64 AND query_hash NOT GLOB '*[^0-9a-f]*'),
        schema_version INTEGER NOT NULL CHECK (schema_version = 1),
        payload_json TEXT NOT NULL CHECK (json_valid(payload_json) = 1 AND length(payload_json) BETWEEN 2 AND 2000000),
        payload_hash TEXT NOT NULL CHECK (length(payload_hash)=64 AND payload_hash NOT GLOB '*[^0-9a-f]*'),
        cached_at TEXT NOT NULL CHECK (length(cached_at)=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',cached_at)=cached_at),
        invalidated_at TEXT CHECK (invalidated_at IS NULL OR (length(invalidated_at)=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',invalidated_at)=invalidated_at)),
        invalidation_reason TEXT,
        CHECK (
          (invalidated_at IS NULL AND invalidation_reason IS NULL)
          OR (invalidated_at IS NOT NULL AND invalidation_reason IS NOT NULL)
        ),
        PRIMARY KEY (
          company_id,principal_id,authz_version,facility_id,device_id,role,
          capability_fingerprint,projection_kind,query_hash
        )
      ) STRICT`,
      `INSERT INTO field_projection_cache_v15(
         company_id,principal_id,authz_version,facility_id,device_id,role,
         capability_fingerprint,projection_kind,query_hash,schema_version,
         payload_json,payload_hash,cached_at,invalidated_at,invalidation_reason
       )
       SELECT company_id,principal_id,authz_version,facility_id,device_id,role,
         capability_fingerprint,projection_kind,query_hash,schema_version,
         payload_json,payload_hash,cached_at,invalidated_at,invalidation_reason
       FROM field_projection_cache
       WHERE authz_version>0
         AND role IN ('SUPER_ADMIN','ADMIN','MANAGER','TECHNICIAN','VIEWER','REQUESTER')
         AND length(capability_fingerprint)=64
         AND capability_fingerprint NOT GLOB '*[^0-9a-f]*'
         AND projection_kind IN ('REQUESTS','REQUEST_DETAIL','ASSETS','ASSET_DETAIL','INBOX')
         AND length(query_hash)=64 AND query_hash NOT GLOB '*[^0-9a-f]*'
         AND schema_version=1
         AND json_valid(payload_json)=1 AND length(payload_json) BETWEEN 2 AND 2000000
         AND length(payload_hash)=64 AND payload_hash NOT GLOB '*[^0-9a-f]*'
         AND length(cached_at)=24
         AND strftime('%Y-%m-%dT%H:%M:%fZ',cached_at)=cached_at
         AND (
           invalidated_at IS NULL
           OR (length(invalidated_at)=24
             AND strftime('%Y-%m-%dT%H:%M:%fZ',invalidated_at)=invalidated_at)
         )
         AND (
           (invalidated_at IS NULL AND invalidation_reason IS NULL)
           OR (invalidated_at IS NOT NULL AND invalidation_reason IS NOT NULL)
         )`,
      `DROP TRIGGER field_projection_cache_scope_guard`,
      `DROP TRIGGER field_projection_cache_monotonic_invalidation_guard`,
      `DROP TRIGGER field_projection_cache_invalidated_delete_guard`,
      `DROP INDEX field_projection_cache_scope_idx`,
      `DROP TABLE field_projection_cache`,
      `ALTER TABLE field_projection_cache_v15 RENAME TO field_projection_cache`,
      `CREATE INDEX field_projection_cache_scope_idx
       ON field_projection_cache(
         company_id,principal_id,authz_version,facility_id,device_id,role,
         capability_fingerprint,projection_kind,cached_at
       )`,
      `CREATE TRIGGER field_projection_cache_scope_guard
       BEFORE UPDATE OF company_id,principal_id,authz_version,facility_id,device_id,role,
         capability_fingerprint,projection_kind,query_hash ON field_projection_cache
       WHEN NEW.company_id<>OLD.company_id OR NEW.principal_id<>OLD.principal_id
         OR NEW.authz_version<>OLD.authz_version OR NEW.facility_id<>OLD.facility_id
         OR NEW.device_id<>OLD.device_id OR NEW.role<>OLD.role
         OR NEW.capability_fingerprint<>OLD.capability_fingerprint
         OR NEW.projection_kind<>OLD.projection_kind OR NEW.query_hash<>OLD.query_hash
       BEGIN SELECT RAISE(ABORT, 'field projection scope is immutable'); END`,
      `CREATE TRIGGER field_projection_cache_monotonic_invalidation_guard
       BEFORE UPDATE ON field_projection_cache
       WHEN OLD.invalidated_at IS NOT NULL
       BEGIN SELECT RAISE(ABORT, 'field projection invalidation is monotonic'); END`,
      `CREATE TRIGGER field_projection_cache_invalidated_delete_guard
       BEFORE DELETE ON field_projection_cache
       WHEN OLD.invalidated_at IS NOT NULL
       BEGIN SELECT RAISE(ABORT, 'invalid field projection is retained'); END`,
    ],
  },
  {
    id: 16,
    statements: [
      `CREATE TABLE IF NOT EXISTS runtime_sync_checkpoint (
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        authz_version INTEGER NOT NULL CHECK (authz_version > 0),
        facility_id TEXT NOT NULL,
        authorization_revision TEXT NOT NULL CHECK (length(authorization_revision) > 0),
        last_successful_sync TEXT NOT NULL CHECK (length(last_successful_sync)=24 AND strftime('%Y-%m-%dT%H:%M:%fZ', last_successful_sync)=last_successful_sync),
        PRIMARY KEY (company_id,principal_id,authz_version,facility_id)
      ) STRICT`,
      `CREATE INDEX IF NOT EXISTS runtime_sync_checkpoint_scope_idx
       ON runtime_sync_checkpoint(
         company_id,principal_id,authz_version,facility_id,authorization_revision,
         last_successful_sync
      )`,
    ],
  },
  {
    id: 17,
    statements: [
      `ALTER TABLE sync_batch ADD COLUMN authz_version INTEGER
       CHECK (authz_version IS NULL OR authz_version > 0)`,
      `ALTER TABLE sync_batch ADD COLUMN authorization_revision TEXT
       CHECK (authorization_revision IS NULL OR length(authorization_revision) > 0)`,
      `ALTER TABLE operation_envelope ADD COLUMN correction_for_operation_id TEXT
       CHECK (correction_for_operation_id IS NULL OR length(correction_for_operation_id) > 0)`,
      `CREATE TABLE IF NOT EXISTS terminal_work_receipt (
        company_id TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        authz_version INTEGER NOT NULL CHECK (authz_version > 0),
        authorization_revision TEXT NOT NULL CHECK (length(authorization_revision) > 0),
        facility_id TEXT NOT NULL,
        local_id TEXT NOT NULL,
        work_order_id TEXT NOT NULL,
        correction_for_operation_id TEXT CHECK (
          correction_for_operation_id IS NULL OR length(correction_for_operation_id) > 0
        ),
        batch_id TEXT NOT NULL UNIQUE REFERENCES sync_batch(batch_id) ON DELETE RESTRICT,
        schema_version INTEGER NOT NULL CHECK (schema_version = 1),
        created_at TEXT NOT NULL CHECK (
          length(created_at)=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',created_at)=created_at
        ),
        PRIMARY KEY (company_id,principal_id,authz_version,authorization_revision,facility_id,batch_id)
      ) STRICT`,
      `CREATE INDEX IF NOT EXISTS terminal_work_receipt_scope_idx
       ON terminal_work_receipt(
         company_id,principal_id,authz_version,authorization_revision,facility_id,
         created_at DESC,batch_id,local_id
       )`,
      `CREATE INDEX IF NOT EXISTS terminal_work_receipt_journal_op_idx
       ON operation_envelope(batch_id,correction_for_operation_id,operation_type,entity_type,entity_id)`,
      `CREATE TRIGGER IF NOT EXISTS terminal_work_receipt_scope_guard
       BEFORE INSERT ON terminal_work_receipt
       WHEN NOT EXISTS (
         SELECT 1 FROM sync_batch b
         WHERE b.batch_id=NEW.batch_id
           AND b.company_id=NEW.company_id AND b.principal_id=NEW.principal_id
           AND b.authz_version=NEW.authz_version AND b.facility_id=NEW.facility_id
           AND b.authorization_revision=NEW.authorization_revision
       ) OR NOT EXISTS (
         SELECT 1 FROM operation_envelope e
         WHERE e.batch_id=NEW.batch_id
           AND e.company_id=NEW.company_id AND e.principal_id=NEW.principal_id
           AND e.authz_version=NEW.authz_version AND e.facility_id=NEW.facility_id
           AND e.schema_version=NEW.schema_version
           AND (
             (NEW.correction_for_operation_id IS NULL
               AND e.operation_type='WORK_ORDER_COMPLETION_SUBMIT'
               AND e.entity_type='WorkOrder' AND e.entity_id=NEW.work_order_id)
             OR (NEW.correction_for_operation_id IS NOT NULL
               AND e.correction_for_operation_id=NEW.correction_for_operation_id)
           )
       )
       BEGIN SELECT RAISE(ABORT, 'terminal work receipt scope mismatch'); END`,
      `CREATE TRIGGER IF NOT EXISTS terminal_work_receipt_immutable_update_guard
       BEFORE UPDATE ON terminal_work_receipt
       BEGIN SELECT RAISE(ABORT, 'terminal work receipt is immutable'); END`,
      `CREATE TRIGGER IF NOT EXISTS terminal_work_receipt_immutable_delete_guard
       BEFORE DELETE ON terminal_work_receipt
       BEGIN SELECT RAISE(ABORT, 'terminal work receipt is append only'); END`,
    ],
  },
];

function checksum(statements: readonly string[]): string {
  return Array.from(sha256(new TextEncoder().encode(statements.join('\n-- statement --\n'))), (byte) =>
    byte.toString(16).padStart(2, '0')).join('');
}

const APPLIED_MIGRATION_CHECKSUM_COMPATIBILITY: Readonly<Record<number, readonly string[]>> = {
  14: ['8a94d24332d44bec6dac6ec7bd0f33788a1e5bf2dfb742ef5b0e1aec0d8e588b'],
};

function isCompatibleAppliedChecksum(
  migrationId: number,
  current: { checksum: string; state: string },
): boolean {
  return current.state === 'APPLIED'
    && (APPLIED_MIGRATION_CHECKSUM_COMPATIBILITY[migrationId]?.includes(current.checksum) ?? false);
}

export async function migrateVault(database: SqlDatabase, checkpoint?: (name: string) => Promise<void>): Promise<void> {
  await database.execAsync(`CREATE TABLE IF NOT EXISTS migration_journal (
    migration_id INTEGER PRIMARY KEY,
    checksum TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('STARTED', 'APPLIED')),
    started_at TEXT NOT NULL,
    applied_at TEXT
  ) STRICT`);
  const future = await database.getFirstAsync<{ migration_id: number | null }>(
    'SELECT max(migration_id) AS migration_id FROM migration_journal',
  );
  if ((future?.migration_id ?? 0) > VAULT_MIGRATIONS.length) {
    throw new VaultError('MIGRATION_BLOCKED', 'This vault was opened by a newer schema version');
  }

  for (const migration of VAULT_MIGRATIONS) {
    const migrationChecksum = checksum(migration.statements);
    const current = await database.getFirstAsync<{ checksum: string; state: string }>(
      'SELECT checksum, state FROM migration_journal WHERE migration_id = ?', migration.id,
    );
    if (current && (
      !['STARTED', 'APPLIED'].includes(current.state)
      || (current.checksum !== migrationChecksum && !isCompatibleAppliedChecksum(migration.id, current))
    )) {
      throw new VaultError('MIGRATION_BLOCKED', `Migration ${migration.id} journal mismatch`);
    }
    if (current?.state === 'APPLIED') continue;
    if (!current) {
      await database.withExclusiveTransactionAsync(async (transaction) => {
        await transaction.runAsync(
          `INSERT INTO migration_journal(migration_id, checksum, state, started_at)
           VALUES (?, ?, 'STARTED', ?)`,
          migration.id,
          migrationChecksum,
          new Date().toISOString(),
        );
      });
    }
    await checkpoint?.(`migration-${migration.id}-started`);
    await database.withExclusiveTransactionAsync(async (transaction) => {
      for (const statement of migration.statements) await transaction.execAsync(statement);
      const updated = await transaction.runAsync(
        `UPDATE migration_journal SET state = 'APPLIED', applied_at = ?
         WHERE migration_id = ? AND checksum = ? AND state = 'STARTED'`,
        new Date().toISOString(),
        migration.id,
        migrationChecksum,
      );
      if (updated.changes !== 1) throw new VaultError('MIGRATION_BLOCKED', `Migration ${migration.id} lost journal ownership`);
    });
    await checkpoint?.(`migration-${migration.id}-applied`);
  }
}
