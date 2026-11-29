-- 0150: Fix push_subscriptions RLS and index optimizations for urgent alerts
-- Menjamin user yang login dapat melakukan upsert/update push subscription tanpa hambatan RLS.

-- 1. Kebijakan UPDATE untuk push_subscriptions (sebelumnya tidak ada kebijakan UPDATE untuk role authenticated)
DROP POLICY IF EXISTS push_update ON public.push_subscriptions;
CREATE POLICY push_update ON public.push_subscriptions
  FOR UPDATE TO authenticated
  USING (profile_id = (SELECT public.current_profile_id()))
  WITH CHECK (profile_id = (SELECT public.current_profile_id()));

-- 2. Berikan akses ALL untuk service_role pada push_subscriptions
DROP POLICY IF EXISTS push_service_all ON public.push_subscriptions;
CREATE POLICY push_service_all ON public.push_subscriptions
  FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);

-- 3. Optimasi indeks untuk pencarian cepat peringatan deadline order dan jadwal maintenance berkala
CREATE INDEX IF NOT EXISTS idx_orders_urgent_status_created 
  ON public.orders (status, created_at) 
  WHERE status IN ('queued', 'in_progress', 'qc_review', 'menunggu_pembayaran', 'menunggu_diambil');

CREATE INDEX IF NOT EXISTS idx_maintenance_schedules_urgent
  ON public.maintenance_schedules (status, due_date)
  WHERE status = 'pending';

-- 4. Pastikan tabel notifications dapat menerima category 'urgent', 'reminder', 'closing', 'maintenance'
COMMENT ON TABLE public.notifications IS 
  'Tabel notifikasi internal RB AUTOLUXE. Mendukung kategori order, attendance, account, finance, urgent, closing, maintenance.';
