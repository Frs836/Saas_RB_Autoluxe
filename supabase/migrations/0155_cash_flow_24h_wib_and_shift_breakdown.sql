-- ============================================================================
-- 0155_cash_flow_24h_wib_and_shift_breakdown.sql
-- Batch 3:
-- 1. Trigger otomatis menautkan cash_flow ke shift_handoffs aktif & created_by
-- 2. Upgrade get_cash_flow_statement:
--    - Pengelompokan tanggal mutlak 24 jam WIB (Asia/Jakarta, 00:00 - 23:59)
--    - Dropdown bertingkat daily_breakdown: Tanggal -> Shift Kasir (petugas,
--      jam buka-tutup, metode Tunai/QRIS/Transfer) -> Daftar Transaksi
-- ============================================================================

CREATE OR REPLACE FUNCTION public.trg_attach_cash_flow_shift_handoff()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile_id uuid;
  v_branch_id  uuid;
  v_shift_id   uuid;
BEGIN
  v_profile_id := COALESCE(NEW.created_by, (SELECT public.current_profile_id()));
  NEW.created_by := v_profile_id;

  v_branch_id := COALESCE(
    NEW.branch_id,
    (SELECT p.branch_id FROM public.profiles p WHERE p.id = v_profile_id)
  );
  NEW.branch_id := v_branch_id;

  IF NEW.shift_handoff_id IS NULL AND v_branch_id IS NOT NULL THEN
    SELECT sh.id
      INTO v_shift_id
      FROM public.shift_handoffs sh
     WHERE sh.branch_id = v_branch_id
       AND sh.status = 'open'::public.shift_handoff_status
     ORDER BY sh.opened_at DESC
     LIMIT 1;

    NEW.shift_handoff_id := v_shift_id;
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_cash_flow_attach_shift ON public.cash_flow;
CREATE TRIGGER trg_cash_flow_attach_shift
  BEFORE INSERT ON public.cash_flow
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_attach_cash_flow_shift_handoff();

-- ----------------------------------------------------------------------------
-- Upgrade get_cash_flow_statement dengan zona waktu 24 jam WIB & shift tree
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_cash_flow_statement(
  p_branch_id uuid  DEFAULT NULL,
  p_from      date  DEFAULT NULL,
  p_to        date  DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT COALESCE(public.has_permission('reports.cashflow'), false)
     AND NOT COALESCE(public.has_permission('reports.branch'), false) THEN
    RAISE EXCEPTION 'Akses ditolak. Peran Anda tidak berwenang melihat laporan arus kas.';
  END IF;

  RETURN (
    WITH
    txn_raw AS (
      SELECT
        cf.id,
        cf.branch_id,
        cf.type,
        cf.amount,
        cf.category,
        COALESCE(
          cf.description,
          CASE
            WHEN o.order_number IS NOT NULL THEN 'Order #' || o.order_number || COALESCE(' (' || o.license_plate || ')', '') || COALESCE(' - ' || o.service_package, '')
            ELSE NULL
          END,
          cf.category
        ) AS description,
        COALESCE(cf.payment_method::text, 'cash') AS payment_method,
        (cf.created_at AT TIME ZONE 'Asia/Jakarta')::date AS txn_date,
        to_char(cf.created_at AT TIME ZONE 'Asia/Jakarta', 'HH24:MI') AS time_wib,
        cf.created_at,
        cf.order_id,
        COALESCE(actor.full_name, 'Sistem') AS actor_name,
        COALESCE(
          cf.shift_handoff_id,
          (
            SELECT sh.id
              FROM public.shift_handoffs sh
             WHERE sh.branch_id = cf.branch_id
               AND cf.created_at >= sh.opened_at
               AND (sh.closed_at IS NULL OR cf.created_at <= sh.closed_at)
             ORDER BY sh.opened_at DESC
             LIMIT 1
          )
        ) AS resolved_handoff_id
      FROM public.cash_flow cf
      LEFT JOIN public.orders o ON o.id = cf.order_id
      LEFT JOIN public.profiles actor ON actor.id = cf.created_by
      WHERE (p_branch_id IS NULL OR cf.branch_id = p_branch_id)
        AND (p_from IS NULL OR (cf.created_at AT TIME ZONE 'Asia/Jakarta')::date >= p_from)
        AND (p_to   IS NULL OR (cf.created_at AT TIME ZONE 'Asia/Jakarta')::date <= p_to)
    ),
    inflow AS (
      SELECT
        COALESCE(SUM(CASE WHEN category IN ('pos_order','employee_cash_hold_settlement') THEN amount ELSE 0 END),0) AS from_orders,
        COALESCE(SUM(CASE WHEN category NOT IN ('pos_order','employee_cash_hold_settlement') AND type='in' THEN amount ELSE 0 END),0) AS other_in,
        COALESCE(SUM(CASE WHEN type='in' THEN amount ELSE 0 END),0) AS total_in
      FROM txn_raw WHERE type = 'in'
    ),
    outflow AS (
      SELECT
        COALESCE(SUM(CASE WHEN category IN ('Perlengkapan Wash','Bahan Detailing') THEN amount ELSE 0 END),0) AS bahan,
        COALESCE(SUM(CASE WHEN category IN ('Konsumsi Staf') THEN amount ELSE 0 END),0) AS konsumsi,
        COALESCE(SUM(CASE WHEN category IN ('Operasional Umum') THEN amount ELSE 0 END),0) AS operasional,
        COALESCE(SUM(CASE WHEN category NOT IN ('Perlengkapan Wash','Bahan Detailing','Konsumsi Staf','Operasional Umum') AND type='out' THEN amount ELSE 0 END),0) AS lainnya,
        COALESCE(SUM(CASE WHEN type='out' THEN amount ELSE 0 END),0) AS total_out
      FROM txn_raw WHERE type = 'out'
    ),
    methods_list AS (
      SELECT 'cash' AS method UNION ALL SELECT 'qris' UNION ALL SELECT 'bank_transfer'
    ),
    by_method AS (
      SELECT
        m.method,
        COALESCE(SUM(CASE WHEN t.type='in' THEN t.amount ELSE 0 END), 0) AS masuk,
        COALESCE(SUM(CASE WHEN t.type='out' THEN t.amount ELSE 0 END), 0) AS keluar,
        COALESCE(COUNT(CASE WHEN t.type='in' THEN 1 END), 0) AS count_in,
        COALESCE(COUNT(CASE WHEN t.type='out' THEN 1 END), 0) AS count_out
      FROM methods_list m
      LEFT JOIN txn_raw t ON t.payment_method = m.method
      GROUP BY m.method
    ),
    daily AS (
      SELECT
        txn_date,
        SUM(CASE WHEN type='in'  THEN amount ELSE 0 END) AS masuk,
        SUM(CASE WHEN type='out' THEN amount ELSE 0 END) AS keluar,
        SUM(CASE WHEN type='in'  THEN amount ELSE -amount END) AS net
      FROM txn_raw
      GROUP BY txn_date
      ORDER BY txn_date DESC
    ),
    shift_groups AS (
      SELECT
        t.txn_date,
        COALESCE(t.resolved_handoff_id::text, 'outside') AS group_key,
        t.resolved_handoff_id AS handoff_id,
        COALESCE(s.name, CASE WHEN t.resolved_handoff_id IS NULL THEN 'Luar Shift / Kas Titipan' ELSE 'Shift Kasir' END) AS shift_name,
        COALESCE(opener.full_name, CASE WHEN t.resolved_handoff_id IS NULL THEN 'Non-Shift' ELSE 'Petugas' END) AS cashier_name,
        COALESCE(opener.role::text, '-') AS cashier_role,
        closer.full_name AS closed_by_name,
        sh.opened_at,
        sh.closed_at,
        COALESCE(sh.status::text, 'outside') AS shift_status,
        COALESCE(sh.opening_cash, 0) AS opening_cash,
        sh.actual_cash,
        sh.expected_cash,
        sh.difference,
        SUM(CASE WHEN t.type='in'  THEN t.amount ELSE 0 END) AS masuk,
        SUM(CASE WHEN t.type='out' THEN t.amount ELSE 0 END) AS keluar,
        SUM(CASE WHEN t.type='in'  THEN t.amount ELSE -t.amount END) AS net,
        SUM(CASE WHEN t.type='in'  AND t.payment_method='cash' THEN t.amount ELSE 0 END) AS cash_in,
        SUM(CASE WHEN t.type='out' AND t.payment_method='cash' THEN t.amount ELSE 0 END) AS cash_out,
        SUM(CASE WHEN t.type='in'  AND t.payment_method='qris' THEN t.amount ELSE 0 END) AS qris_in,
        SUM(CASE WHEN t.type='out' AND t.payment_method='qris' THEN t.amount ELSE 0 END) AS qris_out,
        SUM(CASE WHEN t.type='in'  AND t.payment_method='bank_transfer' THEN t.amount ELSE 0 END) AS transfer_in,
        SUM(CASE WHEN t.type='out' AND t.payment_method='bank_transfer' THEN t.amount ELSE 0 END) AS transfer_out,
        jsonb_agg(
          jsonb_build_object(
            'id', t.id,
            'date', t.txn_date,
            'time_wib', t.time_wib,
            'created_at', t.created_at,
            'type', t.type,
            'amount', t.amount,
            'category', t.category,
            'description', t.description,
            'payment_method', t.payment_method,
            'order_id', t.order_id,
            'actor_name', t.actor_name
          ) ORDER BY t.created_at DESC, t.id
        ) AS transactions
      FROM txn_raw t
      LEFT JOIN public.shift_handoffs sh ON sh.id = t.resolved_handoff_id
      LEFT JOIN public.shifts s ON s.id = sh.shift_id
      LEFT JOIN public.profiles opener ON opener.id = sh.opened_by
      LEFT JOIN public.profiles closer ON closer.id = sh.closed_by
      GROUP BY
        t.txn_date, t.resolved_handoff_id, s.name, opener.full_name, opener.role,
        closer.full_name, sh.opened_at, sh.closed_at, sh.status,
        sh.opening_cash, sh.actual_cash, sh.expected_cash, sh.difference
    ),
    daily_breakdown AS (
      SELECT
        d.txn_date AS date,
        d.masuk,
        d.keluar,
        d.net,
        COALESCE(SUM(sg.cash_in), 0) AS cash_in,
        COALESCE(SUM(sg.qris_in), 0) AS qris_in,
        COALESCE(SUM(sg.transfer_in), 0) AS transfer_in,
        COALESCE(jsonb_agg(
          jsonb_build_object(
            'group_key', sg.group_key,
            'handoff_id', sg.handoff_id,
            'shift_name', sg.shift_name,
            'cashier_name', sg.cashier_name,
            'cashier_role', sg.cashier_role,
            'closed_by_name', sg.closed_by_name,
            'opened_at', sg.opened_at,
            'closed_at', sg.closed_at,
            'status', sg.shift_status,
            'opening_cash', sg.opening_cash,
            'actual_cash', sg.actual_cash,
            'expected_cash', sg.expected_cash,
            'difference', sg.difference,
            'masuk', sg.masuk,
            'keluar', sg.keluar,
            'net', sg.net,
            'cash_in', sg.cash_in,
            'cash_out', sg.cash_out,
            'qris_in', sg.qris_in,
            'qris_out', sg.qris_out,
            'transfer_in', sg.transfer_in,
            'transfer_out', sg.transfer_out,
            'transactions', sg.transactions
          ) ORDER BY sg.opened_at ASC NULLS LAST
        ), '[]'::jsonb) AS shifts
      FROM daily d
      LEFT JOIN shift_groups sg ON sg.txn_date = d.txn_date
      GROUP BY d.txn_date, d.masuk, d.keluar, d.net
      ORDER BY d.txn_date DESC
    ),
    detail AS (
      SELECT jsonb_agg(
        jsonb_build_object(
          'id', t.id,
          'date', t.txn_date,
          'time_wib', t.time_wib,
          'created_at', t.created_at,
          'type', t.type,
          'amount', t.amount,
          'category', t.category,
          'description', t.description,
          'payment_method', t.payment_method,
          'order_id', t.order_id,
          'actor_name', t.actor_name
        ) ORDER BY t.created_at DESC, t.id
      ) AS rows FROM txn_raw t
    )
    SELECT jsonb_build_object(
      'period',      jsonb_build_object('from', p_from, 'to', p_to),
      'inflow',      jsonb_build_object(
                       'from_orders', i.from_orders,
                       'other',       i.other_in,
                       'total',       i.total_in
                     ),
      'outflow',     jsonb_build_object(
                       'bahan',        o.bahan,
                       'konsumsi',     o.konsumsi,
                       'operasional',  o.operasional,
                       'lainnya',      o.lainnya,
                       'total',        o.total_out
                     ),
      'net_cash',    i.total_in - o.total_out,
      'by_method',   COALESCE((SELECT jsonb_agg(jsonb_build_object(
                       'method', m.method,
                       'masuk',  m.masuk,
                       'keluar', m.keluar,
                       'count_in', m.count_in,
                       'count_out', m.count_out
                     )) FROM by_method m), '[]'),
      'daily',       COALESCE((SELECT jsonb_agg(jsonb_build_object(
                       'date', d.txn_date, 'masuk', d.masuk,
                       'keluar', d.keluar, 'net', d.net
                     )) FROM daily d), '[]'),
      'daily_breakdown', COALESCE((SELECT jsonb_agg(row_to_json(db)) FROM daily_breakdown db), '[]'),
      'transactions', COALESCE((SELECT d.rows FROM detail d), '[]'),
      'generated_at', now()
    )
    FROM inflow i, outflow o
  );
END;
$$;
