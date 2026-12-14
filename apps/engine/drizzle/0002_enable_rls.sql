-- Supabase exposes every table in `public` through its Data API to anyone holding the anon key
-- (which ships in the browser). DexUp never uses the Data API: the engine and the web talk to
-- Postgres directly as the table owner, which RLS does not restrict. Enabling RLS with no policies
-- closes the Data API on these tables. On plain Postgres this changes nothing for the app.
DO $$
DECLARE
  t text;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = current_schema() LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END
$$;
