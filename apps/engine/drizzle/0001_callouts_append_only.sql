CREATE FUNCTION callouts_append_only() RETURNS trigger AS $$
DECLARE
  mutable text[] := ARRAY['entry_fill','entry_fill_at','outcome','resolved_at','pnl_usd'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'callouts is append-only: DELETE is not allowed';
  END IF;
  -- Every column except the mutable ones must be unchanged.
  IF (to_jsonb(NEW) - mutable) IS DISTINCT FROM (to_jsonb(OLD) - mutable) THEN
    RAISE EXCEPTION 'callouts is append-only: only entry_fill/outcome fields may be set';
  END IF;
  -- Mutable columns may only go from NULL to a value (or stay as they were).
  IF OLD.entry_fill IS NOT NULL AND NEW.entry_fill IS DISTINCT FROM OLD.entry_fill
     OR OLD.entry_fill_at IS NOT NULL AND NEW.entry_fill_at IS DISTINCT FROM OLD.entry_fill_at
     OR OLD.outcome IS NOT NULL AND NEW.outcome IS DISTINCT FROM OLD.outcome
     OR OLD.resolved_at IS NOT NULL AND NEW.resolved_at IS DISTINCT FROM OLD.resolved_at
     OR OLD.pnl_usd IS NOT NULL AND NEW.pnl_usd IS DISTINCT FROM OLD.pnl_usd THEN
    RAISE EXCEPTION 'callouts is append-only: entry_fill/outcome fields are write-once';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER callouts_append_only_upd BEFORE UPDATE ON callouts
  FOR EACH ROW EXECUTE FUNCTION callouts_append_only();
--> statement-breakpoint
CREATE TRIGGER callouts_append_only_del BEFORE DELETE ON callouts
  FOR EACH ROW EXECUTE FUNCTION callouts_append_only();
