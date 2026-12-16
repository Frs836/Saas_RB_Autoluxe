-- ============================================================================
-- 0169_fix_get_audit_trail_varchar_cast.sql
-- Memperbaiki error "structure of query does not match function result type"
-- pada RPC get_audit_trail karena kolom activity_logs.action & entity bertipe
-- character varying (varchar), sedangkan RETURNS TABLE mendeklarasikan text.
-- Hanya memperbarui definisi fungsi (CREATE OR REPLACE FUNCTION) tanpa
-- menyentuh tabel atau data apa pun.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_audit_trail(
  p_branch_id uuid DEFAULT NULL::uuid,
  p_category  text DEFAULT 'all'::text,
  p_from      date DEFAULT NULL::date,
  p_to        date DEFAULT NULL::date,
  p_limit     integer DEFAULT 50,
  p_offset    integer DEFAULT 0
)
RETURNS TABLE(
  id           uuid,
  created_at   timestamp with time zone,
  action       text,
  category     text,
  actor_id     uuid,
  actor_name   text,
  actor_role   text,
  entity       text,
  entity_id    uuid,
  metadata     jsonb,
  label        text,
  order_number text,
  target_name  text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT COALESCE(public.has_permission('reports.audit'), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang membuka audit trail log aktivitas.';
  END IF;

  RETURN QUERY
  SELECT
    al.id,
    al.created_at,
    al.action::text,
    CASE
      WHEN al.action LIKE 'order.%'      THEN 'order'
      WHEN al.action = 'payment_recorded' OR al.action = 'payment.record' THEN 'payment'
      WHEN al.action LIKE 'tip.%'        THEN 'payment'
      WHEN al.action LIKE 'cash_flow.%'  THEN 'payment'
      WHEN al.action LIKE 'staff.%'      THEN 'staff'
      WHEN al.action LIKE 'time_off.%'   THEN 'time_off'
      WHEN al.action LIKE 'stock.%'      THEN 'stock'
      WHEN al.action LIKE 'attendance.%' THEN 'attendance'
      ELSE 'system'
    END::text AS category,
    al.actor_id,
    COALESCE(actor.full_name, 'Sistem')::text AS actor_name,
    COALESCE(actor.role::text, '-')::text     AS actor_role,
    al.entity::text,
    al.entity_id,
    al.metadata,
    CASE al.action::text
      WHEN 'order.create'                      THEN 'Order dibuat'
      WHEN 'order.completed'                   THEN 'Order diselesaikan'
      WHEN 'order.cancelled'                   THEN 'Order dibatalkan'
      WHEN 'order.deleted_permanent'           THEN 'Order dihapus permanen (Maintainer)'
      WHEN 'order.qc_revision'                 THEN 'QC gagal — dikembalikan ke teknisi'
      WHEN 'order.status.in_progress'          THEN 'Pengerjaan dimulai'
      WHEN 'order.status.qc_review'            THEN 'Diajukan ke QC'
      WHEN 'order.status.completed'            THEN 'QC disetujui / order selesai'
      WHEN 'order.status.menunggu_diambil'     THEN 'Ditandai siap diambil'
      WHEN 'order.status.diserahkan'           THEN 'Kendaraan diserahkan ke pelanggan'
      WHEN 'order.status.menunggu_pembayaran'  THEN 'Menunggu pembayaran'
      WHEN 'payment_recorded'                  THEN 'Pembayaran dicatat'
      WHEN 'payment.record'                    THEN 'Pembayaran dicatat'
      WHEN 'tip.recorded'                      THEN 'Tip karyawan dicatat'
      WHEN 'tip.pool.paid_out'                 THEN 'Pool tip karyawan dibagikan'
      WHEN 'cash_flow.deleted_permanent'       THEN 'Transaksi kas dihapus permanen'
      WHEN 'shift.opened_custom_time'          THEN 'Shift dibuka dengan jam manual'
      WHEN 'warranty_claim.approved'           THEN 'Klaim garansi disetujui'
      WHEN 'warranty_claim.rejected'           THEN 'Klaim garansi ditolak'
      WHEN 'staff.create'                      THEN 'Akun staf dibuat'
      WHEN 'staff.update'                      THEN 'Profil staf diubah'
      WHEN 'staff.delete'                      THEN 'Akun staf dihapus'
      WHEN 'time_off.approved'                 THEN 'Izin/cuti disetujui'
      WHEN 'time_off.rejected'                 THEN 'Izin/cuti ditolak'
      WHEN 'stock.claim_confirmed'             THEN 'Klaim stok dikonfirmasi'
      WHEN 'stock.claim_rejected'              THEN 'Klaim stok ditolak'
      WHEN 'stock.opname.submitted'            THEN 'Opname stok diserahkan'
      WHEN 'attendance.check_in'               THEN 'Absen masuk'
      WHEN 'attendance.check_out'              THEN 'Absen keluar'
      WHEN 'branch.settings.update'            THEN 'Pengaturan cabang diubah'
      WHEN 'branch.created'                    THEN 'Cabang baru dibuat'
      WHEN 'rbac.permissions_updated'          THEN 'Hak akses role diubah'
      ELSE al.action::text
    END::text AS label,
    (al.metadata->>'order_number')::text AS order_number,
    COALESCE(
      al.metadata->>'deleted_name',
      al.metadata->>'full_name',
      al.metadata->>'target_name',
      al.metadata->>'target_role'
    )::text AS target_name
  FROM public.activity_logs al
  LEFT JOIN public.profiles actor ON actor.id = al.actor_id
  WHERE
    (p_category = 'all' OR
      CASE
        WHEN al.action LIKE 'order.%'      THEN 'order'
        WHEN al.action = 'payment_recorded' OR al.action = 'payment.record' THEN 'payment'
        WHEN al.action LIKE 'tip.%'        THEN 'payment'
        WHEN al.action LIKE 'cash_flow.%'  THEN 'payment'
        WHEN al.action LIKE 'staff.%'      THEN 'staff'
        WHEN al.action LIKE 'time_off.%'   THEN 'time_off'
        WHEN al.action LIKE 'stock.%'      THEN 'stock'
        WHEN al.action LIKE 'attendance.%' THEN 'attendance'
        ELSE 'system'
      END = p_category
    )
    AND (p_branch_id IS NULL OR actor.branch_id = p_branch_id)
    AND (p_from IS NULL OR (al.created_at AT TIME ZONE 'Asia/Jakarta')::date >= p_from)
    AND (p_to   IS NULL OR (al.created_at AT TIME ZONE 'Asia/Jakarta')::date <= p_to)
  ORDER BY al.created_at DESC
  LIMIT p_limit
  OFFSET p_offset;
END;
$function$;
