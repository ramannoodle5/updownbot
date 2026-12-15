-- Same as 0002: closes Supabase's Data API on the new table (the app connects as the owner).
ALTER TABLE market_settlements ENABLE ROW LEVEL SECURITY;
