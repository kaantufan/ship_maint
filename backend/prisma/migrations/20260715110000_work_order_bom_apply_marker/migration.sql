-- Forward-only CP3 fix: the BOM Apply command adds a validated source marker
-- to the consume result. Keep the legacy manual consume projection at exactly
-- six keys and allow exactly one additional key only for BOM_APPLY.
BEGIN;

DO $migration$
DECLARE
    function_definition TEXT;
    patched_definition TEXT;
BEGIN
    SELECT pg_get_functiondef('public.enforce_inventory_command_scope()'::regprocedure)
      INTO function_definition;
    IF function_definition IS NULL THEN
        RAISE EXCEPTION 'enforce_inventory_command_scope() is missing';
    END IF;

    patched_definition := replace(
        function_definition,
        'IF result_key_count <> 6',
        'IF (result_key_count <> 6 AND NOT (result_key_count = 7 AND NEW."result"->>''commandSource'' = ''BOM_APPLY''))'
    );
    IF patched_definition = function_definition THEN
        RAISE EXCEPTION 'work-order consume result cardinality guard was not found';
    END IF;

    EXECUTE patched_definition;
END
$migration$;

COMMIT;
