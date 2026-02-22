-- Update accent color from orange (#f97316) to blue-turquoise (#06B6D4)
UPDATE companies
SET "accentColor" = '#06B6D4'
WHERE "accentColor" = '#f97316' OR "accentColor" IS NULL;

ALTER TABLE companies ALTER COLUMN "accentColor" SET DEFAULT '#06B6D4';
