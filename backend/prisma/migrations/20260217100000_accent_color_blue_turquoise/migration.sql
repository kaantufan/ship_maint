-- Update accent color from orange (#f97316) to blue-turquoise (#06B6D4)
DO $outer$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='companies' AND column_name='accentColor') THEN
    EXECUTE 'UPDATE companies SET "accentColor" = ''#06B6D4'' WHERE "accentColor" = ''#f97316'' OR "accentColor" IS NULL';
    EXECUTE 'ALTER TABLE companies ALTER COLUMN "accentColor" SET DEFAULT ''#06B6D4''';
  END IF;
END $outer$;
