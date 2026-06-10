-- ============================================================
-- cleanup-demo-tenant.sql (v7.4 A20)
-- deneme2 tenant'ındaki test/çöp kayıtların temizliği.
-- ⚠️  ÇALIŞTIRMADAN ÖNCE: Adım 1'i (SELECT'ler) çalıştır, çıktıyı Kaan onayına sun.
-- ⚠️  Onay gelmeden Adım 2 (DELETE) ASLA çalıştırılmaz.
-- Tüm sorgular tenant-scoped: :company_id parametresi zorunludur.
--   psql -v company_id="'<deneme2-company-uuid>'" -f scripts/cleanup-demo-tenant.sql
-- ============================================================

-- ── Adım 0: deneme2 company id'sini bul ─────────────────────
-- SELECT id, name, subdomain FROM companies WHERE subdomain = 'deneme2' OR name ILIKE '%deneme%';

-- ── Adım 1: SİLİNECEKLERİ LİSTELE (önce bunu çalıştır, onay al) ──
SELECT 'maintenance_records' AS tbl, id, operation AS label, "createdAt"
FROM maintenance_records
WHERE "companyId" = :company_id AND (operation ILIKE 'aaa%' OR operation IN ('test', 'asd'));

SELECT 'facility_types' AS tbl, id, name AS label, "createdAt"
FROM facility_types
WHERE "companyId" = :company_id AND (name ILIKE '%auto-close test%' OR name ILIKE 'test %');

SELECT 'facilities' AS tbl, id, name AS label, "createdAt"
FROM facilities
WHERE "companyId" = :company_id AND "deletedAt" IS NULL
  AND (name ILIKE 'test %' OR name = 'gemi değil');

-- ── Adım 2: DELETE (yalnızca Kaan onayından sonra, transaction içinde) ──
-- BEGIN;
-- -- Soft-delete edilebilenler soft-delete edilir (facilities), gerisi hard delete:
-- DELETE FROM maintenance_records
--   WHERE "companyId" = :company_id AND (operation ILIKE 'aaa%' OR operation IN ('test', 'asd'));
-- DELETE FROM facility_types
--   WHERE "companyId" = :company_id AND name ILIKE '%auto-close test%';
-- UPDATE facilities SET "deletedAt" = NOW()
--   WHERE "companyId" = :company_id AND "deletedAt" IS NULL
--   AND (name ILIKE 'test %' OR name = 'gemi değil');
-- COMMIT;

-- Notlar:
-- * FK bağı olan kayıtlar (örn. teste bağlı WO) DELETE'i bloklarsa, önce bağlı
--   kayıtlar listelenip ayrıca onaylanır — CASCADE ASLA eklenmez.
-- * Başka tenant'a dokunmama garantisi: her ifadede "companyId" = :company_id.
