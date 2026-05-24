# Missing FK Declarations Spec — V7.2 Task 2.5.1

**Date:** 2026-05-24

## Summary

The plan identified 3 missing @relation declarations. The full schema audit (categorization spec) surfaced 14 additional plain-String FK fields with no @relation at all. This document covers the 3 in-scope for Phase 2.5, with the remainder in v72-fk-additional-findings.md.

---

## 1. TimeEntry.workOrderId — Add @relation (Bucket A, Cascade)

### Current State

```prisma
model TimeEntry {
  id          String    @id @default(uuid())
  companyId   String
  workOrderId String          // plain String — NO @relation
  userId      String
  ...
}
```

No DB constraint exists. The timeEntryService.ts creates entries directly against a WorkOrder (verified — it calls `prisma.workOrder.findFirst({ where: { id: workOrderId } })` before creation), but there is no FK at the database level. Orphans accumulate silently if a WorkOrder is soft-deleted or hard-deleted.

### Recommended Schema Diff

```diff
 model TimeEntry {
   id          String    @id @default(uuid())
   companyId   String
+  company     Company   @relation(fields: [companyId], references: [id], onDelete: Cascade)
   workOrderId String
+  workOrder   WorkOrder @relation(fields: [workOrderId], references: [id], onDelete: Cascade)
   userId      String
+  user        User?     @relation(fields: [userId], references: [id], onDelete: SetNull)
   ...
 }
```

Note: userId is also a bare String with no @relation — treated as Bucket B, added here since it is in the same model. userId must become nullable simultaneously.

### Pre-migration Orphan-Check SQL

```sql
-- TimeEntry rows pointing to non-existent WorkOrders
SELECT COUNT(*) FROM "time_entries" te
LEFT JOIN "work_orders" wo ON te."workOrderId" = wo.id
WHERE wo.id IS NULL;

-- TimeEntry rows pointing to non-existent Users
SELECT COUNT(*) FROM "time_entries" te
LEFT JOIN "users" u ON te."userId" = u.id
WHERE u.id IS NULL;

-- TimeEntry rows pointing to non-existent Companies
SELECT COUNT(*) FROM "time_entries" te
LEFT JOIN "companies" c ON te."companyId" = c.id
WHERE c.id IS NULL;
```

### Cleanup SQL (if orphans exist)

```sql
-- Remove orphaned TimeEntries (WorkOrder gone)
DELETE FROM "time_entries"
WHERE "workOrderId" NOT IN (SELECT id FROM "work_orders");

-- NULL out orphaned userId (User gone)
UPDATE "time_entries"
SET "userId" = NULL
WHERE "userId" IS NOT NULL
  AND "userId" NOT IN (SELECT id FROM "users");
```

---

## 2. DocumentEmbedding.documentId — Add @relation (Bucket A, Cascade)

### Current State

```prisma
model DocumentEmbedding {
  id          String   @id @default(uuid())
  documentId  String?  // FK to documents table (nullable for manual text) — NO @relation
  chunkIndex  Int
  content     String
  embedding   Unsupported("vector(1536)")?
  metadata    Json?
  createdAt   DateTime @default(now())
  companyId   String
  facilityId  String?
  ...
}
```

No DB constraint. When a Document is deleted, its embeddings remain in the vector store. This is a RAG data-leak risk: deleted documents' text chunks still surface in similarity searches, potentially returning content from documents that were intentionally removed (e.g., a superseded manual version, a PII-containing document).

companyId and facilityId are also plain Strings with no @relations.

### Recommended Schema Diff

```diff
 model DocumentEmbedding {
   id          String   @id @default(uuid())
   documentId  String?
+  document    Document? @relation(fields: [documentId], references: [id], onDelete: Cascade)
   chunkIndex  Int
   content     String
   embedding   Unsupported("vector(1536)")?
   metadata    Json?
   createdAt   DateTime @default(now())
   companyId   String
+  company     Company  @relation(fields: [companyId], references: [id], onDelete: Cascade)
   facilityId  String?
   ...
 }
```

DocumentEmbedding must also add a back-relation on Document:

```diff
 model Document {
   ...
+  embeddings  DocumentEmbedding[]
   @@map("documents")
 }
```

### Pre-migration Orphan-Check SQL

```sql
-- DocumentEmbedding rows pointing to non-existent Documents
SELECT COUNT(*) FROM "document_embeddings" de
LEFT JOIN "documents" d ON de."documentId" = d.id
WHERE de."documentId" IS NOT NULL AND d.id IS NULL;

-- DocumentEmbedding rows pointing to non-existent Companies
SELECT COUNT(*) FROM "document_embeddings" de
LEFT JOIN "companies" c ON de."companyId" = c.id
WHERE c.id IS NULL;
```

### Cleanup SQL (if orphans exist)

```sql
-- NULL out documentId where document is gone (acceptable — nullable field)
UPDATE "document_embeddings"
SET "documentId" = NULL
WHERE "documentId" IS NOT NULL
  AND "documentId" NOT IN (SELECT id FROM "documents");

-- Remove embeddings with no valid company (these are truly orphaned)
DELETE FROM "document_embeddings"
WHERE "companyId" NOT IN (SELECT id FROM "companies");
```

---

## 3. WorkOrderComment.userId — Verify and Explicit onDelete

### Current State

```prisma
model WorkOrderComment {
  ...
  workOrder   WorkOrder @relation(fields: [workOrderId], references: [id], onDelete: Cascade)
  user        User      @relation(fields: [userId], references: [id])    // implicit RESTRICT
  company     Company   @relation(fields: [companyId], references: [id]) // implicit RESTRICT
  ...
}
```

The @relation IS present. The plan's concern about "missing @relation" is not accurate for this model — both workOrderId (correctly Cascade) and userId exist. However userId has implicit RESTRICT, which is the real problem: a User with pending comments cannot be deleted.

### Recommended Schema Diff

```diff
-  user        User      @relation(fields: [userId], references: [id])
+  user        User?     @relation(fields: [userId], references: [id], onDelete: SetNull)
```

userId must become nullable at the same time:

```diff
-  userId      String
+  userId      String?
```

This is a Bucket B pattern — the comment history must survive user deletion.

### Pre-migration Orphan-Check SQL

```sql
-- WorkOrderComment rows pointing to non-existent Users
SELECT COUNT(*) FROM "work_order_comments" woc
LEFT JOIN "users" u ON woc."userId" = u.id
WHERE woc."userId" IS NOT NULL AND u.id IS NULL;
```

### Cleanup SQL (if orphans exist)

```sql
UPDATE "work_order_comments"
SET "userId" = NULL
WHERE "userId" IS NOT NULL
  AND "userId" NOT IN (SELECT id FROM "users");
```
