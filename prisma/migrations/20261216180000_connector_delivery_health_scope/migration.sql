ALTER TABLE "ScanConnectorGrant"
  DROP CONSTRAINT "ScanConnectorGrant_scopes_check",
  ADD CONSTRAINT "ScanConnectorGrant_scopes_check" CHECK (
    "scopes" <@ ARRAY['scans:read','scans:confirm','scans:all-users','archive:read','archive:write','admin:users:read','admin:deliveries:read']::text[]
    AND ("scopes" && ARRAY['scans:read','archive:read']::text[])
    AND (NOT ("scopes" && ARRAY['scans:confirm','scans:all-users']::text[]) OR 'scans:read' = ANY("scopes"))
    AND (NOT ("scopes" && ARRAY['archive:write','admin:users:read','admin:deliveries:read']::text[]) OR 'archive:read' = ANY("scopes"))
  );
