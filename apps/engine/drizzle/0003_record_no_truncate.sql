-- The call record is append-only: 0001 refuses UPDATE (except write-once result fields) and DELETE
-- on callouts, but TRUNCATE fires no row triggers. A statement-level BEFORE TRUNCATE trigger refuses
-- it on every table of the record. Emptying one on purpose (the repo tests) takes the table owner
-- disabling the trigger inside a transaction: ALTER TABLE … DISABLE TRIGGER needs ownership, so a
-- role that was only granted TRUNCATE cannot get around it.
CREATE FUNCTION record_no_truncate() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: TRUNCATE is not allowed', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER callouts_no_truncate BEFORE TRUNCATE ON callouts
  FOR EACH STATEMENT EXECUTE FUNCTION record_no_truncate();
--> statement-breakpoint
CREATE TRIGGER callout_events_no_truncate BEFORE TRUNCATE ON callout_events
  FOR EACH STATEMENT EXECUTE FUNCTION record_no_truncate();
--> statement-breakpoint
CREATE TRIGGER hidden_signals_no_truncate BEFORE TRUNCATE ON hidden_signals
  FOR EACH STATEMENT EXECUTE FUNCTION record_no_truncate();
--> statement-breakpoint
CREATE TRIGGER scalp_results_no_truncate BEFORE TRUNCATE ON scalp_results
  FOR EACH STATEMENT EXECUTE FUNCTION record_no_truncate();
--> statement-breakpoint
CREATE TRIGGER daily_hashes_no_truncate BEFORE TRUNCATE ON daily_hashes
  FOR EACH STATEMENT EXECUTE FUNCTION record_no_truncate();
