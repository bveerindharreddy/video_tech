-- The application backend connects as database owner. Browser clients must use
-- the authenticated application API, never Supabase's public table endpoints.
DO $$
DECLARE table_name text; role_name text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    FOREACH table_name IN ARRAY ARRAY['publishers','events','event_sources','program_cuts','stream_sessions','viewer_events','admin_actions','event_guests','chat_participants','chat_messages','event_access','event_devices','administrators'] LOOP
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
      FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
          EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', table_name, role_name);
        END IF;
      END LOOP;
    END LOOP;
  END IF;
END $$;
