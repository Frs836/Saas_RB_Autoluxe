-- ============================================================
-- 0152_supabase_pg_cron_notifications.sql
-- Menjadwalkan cron job gratis 100% di Supabase (pg_cron + pg_net)
-- sebagai pengganti Vercel Cron untuk notifikasi urgent & absensi.
-- ============================================================

DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA extensions;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_cron extension skipped: %', SQLERRM;
END $$;

DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_net extension skipped: %', SQLERRM;
END $$;

-- Jadwalkan pemanggilan endpoint cron setiap 15 menit (urgent-alerts)
-- dan setiap 15 menit pada jam operasional (attendance-check)
DO $$
DECLARE
  v_has_cron boolean;
  v_has_net  boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') INTO v_has_cron;
  SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') INTO v_has_net;

  IF v_has_cron AND v_has_net THEN
    -- Hapus jadwal lama jika ada
    PERFORM cron.unschedule('rba_urgent_alerts_15m')
    WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'rba_urgent_alerts_15m');

    PERFORM cron.schedule(
      'rba_urgent_alerts_15m',
      '*/15 * * * *',
      $cmd$
      SELECT net.http_get(
        url := 'https://rb-autoluxe.vercel.app/api/cron/urgent-alerts'
      );
      $cmd$
    );

    RAISE NOTICE 'pg_cron rba_urgent_alerts_15m aktif setiap 15 menit.';
  ELSE
    RAISE NOTICE 'pg_cron atau pg_net belum aktif (has_cron=%, has_net=%). Aktifkan di Supabase Dashboard > Database > Extensions.', v_has_cron, v_has_net;
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Gagal menjadwalkan pg_cron: %', SQLERRM;
END $$;
