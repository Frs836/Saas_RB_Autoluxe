-- ============================================================================
-- 0170_include_empty_shifts_in_cash_flow_statement.sql
-- Memastikan semua shift pada rentang tanggal [p_from, p_to] tetap muncul di
-- daily_breakdown & Rekap Audit Shift pada /laporan meskipun jumlah transaksi
-- kas di shift tersebut = 0.
-- Hanya memperbarui fungsi get_cash_flow_statement tanpa mengubah data tabel.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_cash_flow_statement(
  p_branch_id uuid DEFAULT NULL,
  p_from      date DEFAULT NULL,
  p_to        date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT COALESCE(public.has_permission('reports.cashflow'), false)
     AND NOT COALESCE(public.has_permission('reports.branch'), false)
     AND NOT COALESCE(public.has_permission('reports.omset'), false) THEN
    RAISE EXCEPTION 'Akses ditolak. Peran Anda tidak berwenang melihat laporan keuangan.';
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
        (cf.category IN ('Refund Pembatalan Order', 'Koreksi Pembatalan Order')) AS is_refund,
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
        cf.shift_handoff_id AS resolved_handoff_id
      FROM public.cash_flow cf
      LEFT JOIN public.orders o ON o.id = cf.order_id
      LEFT JOIN public.profiles actor ON actor.id = cf.created_by
      WHERE (p_branch_id IS NULL OR cf.branch_id = p_branch_id)
        AND (p_from IS NULL OR (cf.created_at AT TIME ZONE 'Asia/Jakarta')::date >= p_from)
        AND (p_to   IS NULL OR (cf.created_at AT TIME ZONE 'Asia/Jakarta')::date <= p_to)
    ),
    inflow AS (
      SELECT
        COALESCE(SUM(CASE WHEN category IN ('pos_order','employee_cash_hold_settlement') THEN amount ELSE 0 END), 0) AS from_orders,
        COALESCE(SUM(CASE WHEN category NOT IN ('pos_order','employee_cash_hold_settlement') AND type='in' THEN amount ELSE 0 END), 0) AS other_in,
        COALESCE(SUM(CASE WHEN type='in' THEN amount ELSE 0 END), 0) AS total_in
      FROM txn_raw WHERE type = 'in'
    ),
    outflow AS (
      SELECT
        COALESCE(SUM(CASE WHEN NOT is_refund AND category IN ('Perlengkapan Wash','Bahan Detailing') THEN amount ELSE 0 END), 0) AS bahan,
        COALESCE(SUM(CASE WHEN NOT is_refund AND category IN ('Konsumsi Staf') THEN amount ELSE 0 END), 0) AS konsumsi,
        COALESCE(SUM(CASE WHEN NOT is_refund AND category IN ('Operasional Umum') THEN amount ELSE 0 END), 0) AS operasional,
        COALESCE(SUM(CASE WHEN NOT is_refund AND category NOT IN ('Perlengkapan Wash','Bahan Detailing','Konsumsi Staf','Operasional Umum') AND type='out' THEN amount ELSE 0 END), 0) AS lainnya,
        COALESCE(SUM(CASE WHEN NOT is_refund AND type='out' THEN amount ELSE 0 END), 0) AS total_out,
        COALESCE(SUM(CASE WHEN is_refund AND type='out' THEN amount ELSE 0 END), 0) AS total_refunds
      FROM txn_raw WHERE type = 'out'
    ),
    methods_list AS (
      SELECT 'cash' AS method UNION ALL SELECT 'qris' UNION ALL SELECT 'bank_transfer'
    ),
    by_method AS (
      SELECT
        m.method,
        COALESCE(SUM(CASE WHEN t.type='in' THEN t.amount ELSE 0 END), 0) AS masuk,
        COALESCE(SUM(CASE WHEN t.type='out' AND NOT t.is_refund THEN t.amount ELSE 0 END), 0) AS keluar,
        COALESCE(SUM(CASE WHEN t.type='out' AND t.is_refund THEN t.amount ELSE 0 END), 0) AS refund_keluar,
        COALESCE(COUNT(CASE WHEN t.type='in' THEN 1 END), 0) AS count_in,
        COALESCE(COUNT(CASE WHEN t.type='out' AND NOT t.is_refund THEN 1 END), 0) AS count_out
      FROM methods_list m
      LEFT JOIN txn_raw t ON t.payment_method = m.method
      GROUP BY m.method
    ),
    daily AS (
      SELECT
        txn_date,
        SUM(CASE WHEN type='in' THEN amount ELSE 0 END) AS masuk,
        SUM(CASE WHEN type='out' AND NOT is_refund THEN amount ELSE 0 END) AS keluar,
        SUM(CASE WHEN type='out' AND is_refund THEN amount ELSE 0 END) AS refund_keluar,
        SUM(CASE WHEN type='in' THEN amount ELSE -amount END) AS net
      FROM txn_raw
      GROUP BY txn_date
      ORDER BY txn_date DESC
    ),
    -- Gabungkan shift dari transaksi dan shift yang tercatat di shift_handoffs pada rentang tanggal
    shift_tx_groups AS (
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
        SUM(CASE WHEN t.type='in' THEN t.amount ELSE 0 END) AS masuk,
        SUM(CASE WHEN t.type='out' AND NOT t.is_refund THEN t.amount ELSE 0 END) AS keluar,
        SUM(CASE WHEN t.type='out' AND t.is_refund THEN t.amount ELSE 0 END) AS refund_keluar,
        SUM(CASE WHEN t.type='in' THEN t.amount ELSE -t.amount END) AS net,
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
            'is_refund', t.is_refund,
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
    empty_shifts AS (
      SELECT
        COALESCE((sh.opened_at AT TIME ZONE 'Asia/Jakarta')::date, sh.shift_date) AS txn_date,
        sh.id::text AS group_key,
        sh.id AS handoff_id,
        COALESCE(s.name, 'Shift Kasir') AS shift_name,
        COALESCE(opener.full_name, 'Petugas') AS cashier_name,
        COALESCE(opener.role::text, '-') AS cashier_role,
        closer.full_name AS closed_by_name,
        sh.opened_at,
        sh.closed_at,
        sh.status::text AS shift_status,
        COALESCE(sh.opening_cash, 0) AS opening_cash,
        sh.actual_cash,
        sh.expected_cash,
        sh.difference,
        0::numeric AS masuk,
        0::numeric AS keluar,
        0::numeric AS refund_keluar,
        0::numeric AS net,
        0::numeric AS cash_in,
        0::numeric AS cash_out,
        0::numeric AS qris_in,
        0::numeric AS qris_out,
        0::numeric AS transfer_in,
        0::numeric AS transfer_out,
        '[]'::jsonb AS transactions
      FROM public.shift_handoffs sh
      LEFT JOIN public.shifts s ON s.id = sh.shift_id
      LEFT JOIN public.profiles opener ON opener.id = sh.opened_by
      LEFT JOIN public.profiles closer ON closer.id = sh.closed_by
      WHERE (p_branch_id IS NULL OR sh.branch_id = p_branch_id)
        AND (p_from IS NULL OR COALESCE((sh.opened_at AT TIME ZONE 'Asia/Jakarta')::date, sh.shift_date) >= p_from)
        AND (p_to   IS NULL OR COALESCE((sh.opened_at AT TIME ZONE 'Asia/Jakarta')::date, sh.shift_date) <= p_to)
        AND NOT EXISTS (
          SELECT 1 FROM shift_tx_groups st WHERE st.handoff_id = sh.id
        )
    ),
    shift_groups AS (
      SELECT * FROM shift_tx_groups
      UNION ALL
      SELECT * FROM empty_shifts
    ),
    all_dates AS (
      SELECT txn_date FROM daily
      UNION
      SELECT txn_date FROM shift_groups
    ),
    daily_breakdown AS (
      SELECT
        ad.txn_date AS date,
        COALESCE(d.masuk, 0) AS masuk,
        COALESCE(d.keluar, 0) AS keluar,
        COALESCE(d.refund_keluar, 0) AS refund_keluar,
        COALESCE(d.net, 0) AS net,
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
            'refund_keluar', sg.refund_keluar,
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
      FROM all_dates ad
      LEFT JOIN daily d ON d.txn_date = ad.txn_date
      LEFT JOIN shift_groups sg ON sg.txn_date = ad.txn_date
      GROUP BY ad.txn_date, d.masuk, d.keluar, d.refund_keluar, d.net
      ORDER BY ad.txn_date DESC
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
          'is_refund', t.is_refund,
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
                       'total',        o.total_out,
                       'refunds',      o.total_refunds
                     ),
      'net_cash',    i.total_in - o.total_out - o.total_refunds,
      'by_method',   COALESCE((SELECT jsonb_agg(jsonb_build_object(
                       'method', m.method,
                       'masuk',  m.masuk,
                       'keluar', m.keluar,
                       'refund_keluar', m.refund_keluar,
                       'count_in', m.count_in,
                       'count_out', m.count_out
                     )) FROM by_method m), '[]'),
      'daily',       COALESCE((SELECT jsonb_agg(jsonb_build_object(
                       'date', d.txn_date, 'masuk', d.masuk,
                       'keluar', d.keluar, 'refund_keluar', d.refund_keluar, 'net', d.net
                     )) FROM daily d), '[]'),
      'daily_breakdown', COALESCE((SELECT jsonb_agg(row_to_json(db)) FROM daily_breakdown db), '[]'),
      'transactions', COALESCE((SELECT d.rows FROM detail d), '[]'),
      'generated_at', now()
    )
    FROM inflow i, outflow o
  );
END;
$$;
