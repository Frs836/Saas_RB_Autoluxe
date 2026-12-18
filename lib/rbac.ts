/**
 * RBAC: Single Source of Truth hak akses RB AUTOLUXE.
 *
 * Modul ini MURNI (tidak meng-import next/* atau @supabase/*) supaya aman
 * dipakai oleh komponen client maupun server component. Untuk gerbang
 * halaman di server, gunakan `lib/rbac-guard.ts`.
 *
 * Matriks ini menggantikan daftar role yang sebelumnya diduplikasi di
 * app/pos/page.tsx, app/pos/orders/page.tsx, app/stok/page.tsx,
 * app/profil/page.tsx, dan app/laporan/page.tsx.
 */

export const ROLES = ["owner", "admin_kasir", "maintainer", "karyawan", "manager", "finance", "kepala_karyawan"] as const;

export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  owner:           "Pemilik / Owner",
  admin_kasir:     "Admin Kasir",
  maintainer:      "Maintainer",
  karyawan:        "Karyawan",
  manager:         "Manager Cabang",
  finance:         "Finance",
  kepala_karyawan: "Kepala Karyawan",
};

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

export function toRole(value: unknown): Role {
  return isRole(value) ? value : "karyawan";
}

export function roleLabel(value: unknown): string {
  const role = toRole(value);
  return ROLE_LABELS[role];
}

/* -------------------------------------------------------------------------- */
/* Izin                                                                        */
/* -------------------------------------------------------------------------- */

export const PERMISSIONS = [
  /* Absensi */
  "attendance.self",
  "attendance.proxy",
  "attendance.audit",
  "attendance.edit_manual",
  "attendance.manage_location",
  "attendance.manage_schedule",

  /* Izin / cuti / sakit */
  "time_off.request",
  "time_off.decide",

  /* Inspeksi & QC */
  "inspection.upload",
  "inspection.delete_any",
  "qc.review",

  /* POS & order */
  "pos.create",
  "pos.bypass_shift_lock",
  "order.manage_status",
  "order.edit_details",
  "order.edit_items",
  "order.cancel",
  "order.delete_permanent",
  "order.start_work",

  /* Inventaris */
  "stock.claim",
  "stock.approve",

  /* Kas */
  "cash.view_own_hold",
  "cash.view_branch",
  "cash.shift_manage",
  "cash.petty_manage",
  "cash.record_payment",
  "cash.fix_payment_method",
  "cash.deposit_decide",
  "tip.payout",

  /* Laporan */
  "reports.branch",
  "reports.executive",
  "reports.omset",
  "reports.komisi",
  "reports.self",    // karyawan: lihat statistik diri sendiri
  "reports.audit",   // audit trail log aktivitas
  "reports.cashflow", // laporan arus kas

  /* Import data */
  "data.import",

  /* Garansi & komunikasi */
  "warranty.manage",
  "whatsapp.draft",

  /* Administrasi */
  "staff.manage",
  "staff.view_credentials",
  "services.manage",
  "services.workflow_manage",
  "branch.switch",
  "branch.manage",
  "system.maintenance",
  "system.permissions",
  "system.alarm_settings",

  /* Komisi */
  "commission.manage",   // setting tarif komisi per karyawan
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export type PermissionModule = {
  id: string;
  title: string;
  description: string;
  items: {
    key: Permission;
    label: string;
    actionType: "Read" | "Create" | "Update" | "Delete" | "Approve" | "Scope";
  }[];
};

export const PERMISSION_MODULES: readonly PermissionModule[] = [
  {
    id: "pos_order",
    title: "POS & Order",
    description: "Pembuatan order kasir, pengelolaan antrean, tim teknisi, dan pembatalan",
    items: [
      { key: "pos.create", label: "Buat Order POS", actionType: "Create" },
      { key: "pos.bypass_shift_lock", label: "Input POS Saat Kasir Tutup (Kas Titipan)", actionType: "Create" },
      { key: "order.start_work", label: "Klaim & Mulai Pengerjaan Unit", actionType: "Update" },
      { key: "order.manage_status", label: "Kelola Antrean & Tim Teknisi", actionType: "Update" },
      { key: "order.edit_details", label: "Edit Data Identitas & Keterangan Order", actionType: "Update" },
      { key: "order.edit_items", label: "Edit Item, Harga & Tambah Add-on Invoice", actionType: "Update" },
      { key: "order.cancel", label: "Batalkan Order", actionType: "Delete" },
      { key: "order.delete_permanent", label: "Hapus Permanen Order / Transaksi Error", actionType: "Delete" },
      { key: "warranty.manage", label: "Kelola Garansi & Klaim", actionType: "Approve" },
      { key: "whatsapp.draft", label: "Kirim Draft WhatsApp Pelanggan", actionType: "Create" },
    ],
  },
  {
    id: "inspeksi_qc",
    title: "Inspeksi & Quality Control",
    description: "Dokumentasi foto unit masuk/hasil serta persetujuan QC Coating",
    items: [
      { key: "inspection.upload", label: "Upload Foto Inspeksi Unit", actionType: "Create" },
      { key: "inspection.delete_any", label: "Hapus Foto Inspeksi Staf Lain", actionType: "Delete" },
      { key: "qc.review", label: "Approve / Tolak QC Review", actionType: "Approve" },
    ],
  },
  {
    id: "kas_shift",
    title: "Kasir, Shift & Pembayaran",
    description: "Serah terima kas shift, kas keluar operasional, dan pelunasan DP/Bayar Nanti",
    items: [
      { key: "cash.shift_manage", label: "Buka & Tutup Kasir Shift", actionType: "Update" },
      { key: "cash.record_payment", label: "Terima Pembayaran DP / Pelunasan", actionType: "Create" },
      { key: "cash.fix_payment_method", label: "Koreksi Metode Pembayaran Transaksi", actionType: "Update" },
      { key: "cash.petty_manage", label: "Catat Kas Keluar / Petty Cash", actionType: "Create" },
      { key: "cash.view_branch", label: "Lihat Total Kas Cabang", actionType: "Read" },
      { key: "cash.view_own_hold", label: "Lihat Kas Titipan Pribadi", actionType: "Read" },
      { key: "cash.deposit_decide", label: "Konfirmasi Setoran Tunai ke Owner", actionType: "Approve" },
      { key: "tip.payout", label: "Cairkan / Bagikan Pool Tip Karyawan", actionType: "Approve" },
    ],
  },
  {
    id: "stok_gudang",
    title: "Stok Bahan & Racikan",
    description: "Klaim pemakaian bahan, persetujuan stok, racikan, dan opname bulanan",
    items: [
      { key: "stock.claim", label: "Ajukan Klaim Pemakaian Stok", actionType: "Create" },
      { key: "stock.approve", label: "Kelola Stok, Approve Klaim & Opname", actionType: "Approve" },
    ],
  },
  {
    id: "sdm_absensi",
    title: "Absensi, Kehadiran & Izin",
    description: "Absen biometrik, pengajuan izin/cuti, rekap staf, dan lokasi GPS cabang",
    items: [
      { key: "attendance.self", label: "Absensi Harian Pribadi", actionType: "Create" },
      { key: "attendance.proxy", label: "Absenkan & Daftarkan Wajah Rekan Tanpa HP (Kiosk)", actionType: "Create" },
      { key: "time_off.request", label: "Ajukan Izin, Cuti & Sakit", actionType: "Create" },
      { key: "attendance.audit", label: "Lihat Rekap Kehadiran Staf", actionType: "Read" },
      { key: "attendance.edit_manual", label: "Koreksi / Edit Manual Data Absensi Staf", actionType: "Update" },
      { key: "time_off.decide", label: "Setujui / Tolak Izin & Cuti", actionType: "Approve" },
      { key: "attendance.manage_location", label: "Atur Titik Lokasi GPS Absen", actionType: "Update" },
      { key: "attendance.manage_schedule", label: "Atur Jam Masuk & Pulang Manual per Staf", actionType: "Update" },
    ],
  },
  {
    id: "laporan",
    title: "Laporan & Analitik",
    description: "Laporan cabang, eksekutif, omzet, arus kas, komisi, dan log aktivitas",
    items: [
      { key: "reports.self", label: "Statistik & Komisi Pribadi", actionType: "Read" },
      { key: "reports.branch", label: "Laporan Cabang, Invoice & HPP", actionType: "Read" },
      { key: "reports.omset", label: "Ringkasan Omzet", actionType: "Read" },
      { key: "reports.cashflow", label: "Laporan Arus Kas & Ekspor Excel", actionType: "Read" },
      { key: "reports.komisi", label: "Laporan Komisi Seluruh Staf", actionType: "Read" },
      { key: "reports.executive", label: "Analitik Eksekutif Lintas Cabang", actionType: "Read" },
      { key: "reports.audit", label: "Log Aktivitas / Audit Trail", actionType: "Read" },
    ],
  },
  {
    id: "administrasi",
    title: "Pengaturan & Administrasi",
    description: "Pengaturan cabang, akun staf, jasa POS, resep, komisi, dan sistem",
    items: [
      { key: "branch.switch", label: "Pindah / Pantau Lintas Cabang", actionType: "Scope" },
      { key: "branch.manage", label: "Kelola Pengaturan Cabang", actionType: "Update" },
      { key: "staff.manage", label: "Kelola Akun Staf & Verifikasi Wajah", actionType: "Update" },
      { key: "staff.view_credentials", label: "Lihat Email, No. HP, Tgl Lahir & Reset Password Staf", actionType: "Update" },
      { key: "services.manage", label: "Kelola Jasa POS & Resep Bahan", actionType: "Update" },
      { key: "services.workflow_manage", label: "Atur Step Workflow Jasa & Add-on", actionType: "Update" },
      { key: "commission.manage", label: "Atur Tarif Komisi Karyawan", actionType: "Update" },
      { key: "data.import", label: "Impor Data Massal (Excel)", actionType: "Create" },
      { key: "system.maintenance", label: "Maintenance & Speed Test", actionType: "Scope" },
      { key: "system.permissions", label: "Atur Hak Akses per Role", actionType: "Scope" },
      { key: "system.alarm_settings", label: "Atur Alarm & Suara MP3 Operasional", actionType: "Update" },
    ],
  },
];

/**
 * Matriks izin per role.
 *
 * karyawan  : hanya tugas kerjanya sendiri (absensi, order, klaim stok,
 *             dan kas titipan yang sedang dipegangnya sendiri.
 *             Tidak ada akses ke finansial, audit shift, atau laporan.
 * admin_kasir: operasional penuh 1 cabang, termasuk validasi kas titipan
 *             karyawan dan laporan cabang sendiri (bukan lintas cabang).
 * maintainer : seluruh cabang + konfigurasi sistem & geofence.
 * owner      : seluruh cabang + analytics eksekutif lintas cabang.
 */
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  karyawan: [
    "attendance.self",
    "time_off.request",
    "pos.create",
    "pos.bypass_shift_lock",
    "order.start_work",
    "inspection.upload",
    "stock.claim",
    "cash.view_own_hold",
    "cash.record_payment",
    "reports.self",
  ],
  kepala_karyawan: [
    "attendance.self",
    "attendance.proxy",
    "attendance.audit",
    "time_off.request",
    "time_off.decide",
    "pos.create",
    "pos.bypass_shift_lock",
    "order.manage_status",
    "order.start_work",
    "inspection.upload",
    "qc.review",
    "stock.claim",
    "stock.approve",
    "cash.view_own_hold",
    "cash.record_payment",
    "warranty.manage",
    "reports.self",
  ],
  admin_kasir: [
    "attendance.self",
    "attendance.audit",
    "time_off.request",
    "pos.create",
    "order.manage_status",
    "order.edit_details",
    "order.edit_items",
    "order.cancel",
    "inspection.upload",
    "qc.review",
    "cash.view_branch",
    "cash.shift_manage",
    "cash.petty_manage",
    "cash.record_payment",
    "cash.fix_payment_method",
    "reports.branch",
    "reports.omset",
    "warranty.manage",
    "whatsapp.draft",
    "reports.cashflow",
  ],
  finance: [
    "attendance.self",
    "attendance.audit",
    "time_off.request",
    "pos.create",
    "order.edit_items",
    "cash.view_branch",
    "cash.shift_manage",
    "cash.record_payment",
    "cash.fix_payment_method",
    "tip.payout",
    "reports.branch",
    "reports.executive",
    "reports.omset",
    "reports.komisi",
    "branch.switch",
    "reports.audit",
    "reports.cashflow",
  ],
  manager: [
    "attendance.self",
    "attendance.proxy",
    "attendance.audit",
    "attendance.manage_location",
    "attendance.manage_schedule",
    "time_off.request",
    "time_off.decide",
    "pos.create",
    "order.manage_status",
    "order.edit_details",
    "order.edit_items",
    "order.cancel",
    "inspection.upload",
    "inspection.delete_any",
    "qc.review",
    "stock.claim",
    "stock.approve",
    "cash.view_branch",
    "cash.shift_manage",
    "cash.petty_manage",
    "cash.record_payment",
    "reports.branch",
    "reports.omset",
    "reports.komisi",
    "warranty.manage",
    "whatsapp.draft",
    "staff.manage",
    "branch.manage",
    "reports.audit",
    "reports.cashflow",
    "data.import",
  ],
  maintainer: [
    "attendance.self",
    "attendance.proxy",
    "attendance.audit",
    "attendance.edit_manual",
    "attendance.manage_location",
    "attendance.manage_schedule",
    "time_off.request",
    "time_off.decide",
    "pos.create",
    "order.manage_status",
    "order.edit_details",
    "order.edit_items",
    "order.cancel",
    "order.delete_permanent",
    "inspection.upload",
    "inspection.delete_any",
    "qc.review",
    "stock.claim",
    "stock.approve",
    "cash.view_branch",
    "cash.shift_manage",
    "cash.petty_manage",
    "cash.record_payment",
    "cash.fix_payment_method",
    "cash.deposit_decide",
    "tip.payout",
    "reports.branch",
    "reports.executive",
    "reports.omset",
    "reports.komisi",
    "warranty.manage",
    "whatsapp.draft",
    "staff.manage",
    "staff.view_credentials",
    "services.manage",
    "services.workflow_manage",
    "branch.switch",
    "branch.manage",
    "reports.audit",
    "reports.cashflow",
    "data.import",
    "system.maintenance",
    "system.permissions",
    "system.alarm_settings",
    "commission.manage",
  ],
  owner: [
    "attendance.self",
    "attendance.proxy",
    "attendance.audit",
    "attendance.edit_manual",
    "attendance.manage_location",
    "attendance.manage_schedule",
    "time_off.request",
    "time_off.decide",
    "pos.create",
    "order.manage_status",
    "order.edit_details",
    "order.edit_items",
    "order.cancel",
    "inspection.upload",
    "inspection.delete_any",
    "qc.review",
    "stock.claim",
    "stock.approve",
    "cash.view_branch",
    "cash.shift_manage",
    "cash.petty_manage",
    "cash.record_payment",
    "cash.fix_payment_method",
    "cash.deposit_decide",
    "tip.payout",
    "reports.branch",
    "reports.executive",
    "reports.omset",
    "reports.komisi",
    "warranty.manage",
    "whatsapp.draft",
    "staff.manage",
    "staff.view_credentials",
    "services.manage",
    "services.workflow_manage",
    "branch.switch",
    "branch.manage",
    "reports.audit",
    "reports.cashflow",
    "data.import",
    "system.maintenance",
    "system.permissions",
    "system.alarm_settings",
    "commission.manage",
  ],
};

export function can(
  role: unknown,
  permission: Permission,
  overridePermissions?: readonly Permission[] | null,
): boolean {
  const list = overridePermissions ?? ROLE_PERMISSIONS[toRole(role)];
  return list.includes(permission);
}

export function canAny(
  role: unknown,
  permissions: readonly Permission[],
  overridePermissions?: readonly Permission[] | null,
): boolean {
  return permissions.some((permission) => can(role, permission, overridePermissions));
}

/** Selisih struktural antara dua role, dipakai audit UI. */
export function permissionDiff(role: unknown): Permission[] {
  const granted = new Set(ROLE_PERMISSIONS[toRole(role)]);
  return PERMISSIONS.filter((permission) => !granted.has(permission));
}

/* -------------------------------------------------------------------------- */
/* Navigasi                                                                    */
/* -------------------------------------------------------------------------- */

export type NavItem = {
  label: string;
  icon: string;
  href: string;
  /** Izin yang harus dimiliki agar item ini tampil. */
  permission: Permission | null;
};

const NAV_BERANDA: NavItem = {
  label: "Beranda",
  icon: "dashboard",
  href: "/dashboard",
  permission: null,
};

const NAV_ABSENSI: NavItem = {
  label: "Absensi",
  icon: "how_to_reg",
  href: "/absensi",
  permission: "attendance.self",
};

const NAV_ANTREAN: NavItem = {
  label: "Antrean",
  icon: "assignment",
  href: "/pos/orders",
  permission: null,
};

const NAV_STOK: NavItem = {
  label: "Stok",
  icon: "inventory_2",
  href: "/stok",
  permission: "stock.claim",
};

const NAV_SHIFT: NavItem = {
  label: "Shift",
  icon: "payments",
  href: "/shift",
  permission: "cash.shift_manage",
};

const NAV_KAS: NavItem = {
  label: "Kas",
  icon: "account_balance_wallet",
  href: "/kas",
  permission: "cash.petty_manage",
};

const NAV_OMSET: NavItem = {
  label: "Omset",
  icon: "insights",
  href: "/omset",
  permission: "reports.omset",
};

const NAV_LAPORAN: NavItem = {
  label: "Laporan",
  icon: "insights",
  href: "/laporan",
  permission: "reports.branch",
};

const NAV_REKAP: NavItem = {
  label: "Rekap",
  icon: "groups",
  href: "/rekap",
  permission: "attendance.audit",
};

const NAV_IZIN: NavItem = {
  label: "Izin",
  icon: "event_busy",
  href: "/izin",
  permission: "time_off.request",
};

const NAV_PROFIL: NavItem = {
  label: "Profil",
  icon: "account_circle",
  href: "/profil",
  permission: null,
};

/**
 * Bottom bar memuat 4 item mengelilingi tombol tengah (FAB).
 * Tiga role pertama di kiri, item keempat di kanan.
 */
export const BOTTOM_NAV_BY_ROLE: Record<Role, readonly NavItem[]> = {
  karyawan:        [NAV_BERANDA, NAV_ABSENSI,  NAV_ANTREAN, NAV_IZIN   ],
  kepala_karyawan: [NAV_BERANDA, NAV_ANTREAN,  NAV_STOK,    NAV_ABSENSI],
  admin_kasir:     [NAV_BERANDA, NAV_ANTREAN,  NAV_KAS,     NAV_LAPORAN ],
  finance:         [NAV_BERANDA, NAV_LAPORAN,  NAV_REKAP,   NAV_PROFIL ],
  manager:         [NAV_BERANDA, NAV_ANTREAN,  NAV_STOK,    NAV_REKAP  ],
  maintainer:      [NAV_BERANDA, NAV_ANTREAN,  NAV_STOK,    NAV_REKAP  ],
  owner:           [NAV_BERANDA, NAV_ANTREAN,  NAV_LAPORAN, NAV_PROFIL ],
};

export function bottomNavFor(
  role: unknown,
  overridePermissions?: readonly Permission[] | null,
): NavItem[] {
  return BOTTOM_NAV_BY_ROLE[toRole(role)].filter(
    (item) => item.permission === null || can(role, item.permission, overridePermissions),
  );
}

export function showCreateOrderFab(
  role: unknown,
  overridePermissions?: readonly Permission[] | null,
): boolean {
  return can(role, "pos.create", overridePermissions);
}

/* -------------------------------------------------------------------------- */
/* Aksi Cepat Dashboard                                                        */
/* -------------------------------------------------------------------------- */

export type QuickAction = {
  icon: string;
  label: string;
  href: string;
  permission: Permission;
  primary?: boolean;
  disabled?: boolean;
  disabledTitle?: string;
};

// Urutan menentukan: quickActionsFor mengambil 4 izin pertama yang cocok, jadi
// pintasan manajerial diletakkan lebih dulu.
const QUICK_ACTIONS: readonly QuickAction[] = [
  { icon: "payments", label: "Shift Kas",  href: "/shift",   permission: "cash.shift_manage"  },
  { icon: "insights", label: "Laporan",   href: "/laporan", permission: "reports.branch"     },
  { icon: "badge",    label: "Komisi",    href: "/komisi",  permission: "reports.komisi"     },
  { icon: "groups",   label: "Rekap Staf",href: "/rekap",   permission: "attendance.audit"   },
  { icon: "add_task", label: "Order Baru", href: "/pos", permission: "pos.create", primary: true },
  { icon: "assignment", label: "Antrean", href: "/pos/orders", permission: "pos.create" },
  { icon: "inventory_2", label: "Stok Obat", href: "/stok", permission: "stock.claim" },
  { icon: "how_to_reg", label: "Absensi", href: "/absensi", permission: "attendance.self" },
  { icon: "event_busy", label: "Izin/Cuti", href: "/izin", permission: "time_off.request" },
  { icon: "add_a_photo", label: "SOP QC", href: "/pos/orders", permission: "inspection.upload", disabled: true, disabledTitle: "Buka detail order untuk mulai inspeksi" },
  { icon: "event_busy", label: "Izin Shift", href: "/izin", permission: "time_off.request" },
];

export function quickActionsFor(
  role: unknown,
  overridePermissions?: readonly Permission[] | null,
): QuickAction[] {
  const active = QUICK_ACTIONS.filter((action) => !action.disabled && can(role, action.permission, overridePermissions));
  const teaser = QUICK_ACTIONS.filter((action) => action.disabled && can(role, action.permission, overridePermissions));
  return [...active, ...teaser].slice(0, 4);
}

/* -------------------------------------------------------------------------- */
/* Menu Profil                                                                 */
/* -------------------------------------------------------------------------- */

export type ProfileMenuItem = {
  label: string;
  caption: string;
  icon: string;
  href: string;
  permission: Permission | null;
  category: "staf_cabang" | "keuangan" | "operasional" | "kehadiran" | "layanan_order";
};

export const PROFILE_MENU: readonly ProfileMenuItem[] = [
  // Staf & Cabang
  { label: "Pengaturan Cabang", caption: "Alamat, titik GPS & jam operasional", icon: "tune", href: "/pengaturan/cabang", permission: "branch.manage", category: "staf_cabang" },
  { label: "Pengaturan Alarm", caption: "Waktu bunyi, durasi & upload MP3 alarm", icon: "alarm", href: "/pengaturan/alarm", permission: "system.alarm_settings", category: "staf_cabang" },
  { label: "Kelola Staf", caption: "Foto, jabatan, jadwal, dan pindah cabang", icon: "schedule", href: "/pengaturan/karyawan", permission: "staff.manage", category: "staf_cabang" },
  { label: "Data Wajah Staf", caption: "Tinjau sampel wajah staf", icon: "face_retouching_natural", href: "/pengaturan/wajah", permission: "staff.manage", category: "staf_cabang" },
  { label: "Hak Akses Role", caption: "Atur izin akses fitur per role", icon: "admin_panel_settings", href: "/pengaturan/hak-akses", permission: "system.permissions", category: "staf_cabang" },
  { label: "Kelola Jasa POS", caption: "Nama, harga per ukuran, dan status", icon: "edit_note", href: "/pengaturan/jasa", permission: "services.manage", category: "staf_cabang" },
  { label: "Resep Bahan Jasa", caption: "Bahan gudang yang terpotong saat checkout", icon: "inventory_2", href: "/pengaturan/resep", permission: "services.manage", category: "staf_cabang" },
  { label: "Pengaturan Komisi", caption: "Tarif komisi per karyawan (% atau flat)", icon: "percent", href: "/pengaturan/komisi", permission: "commission.manage", category: "staf_cabang" },
  // Keuangan
  { label: "Kas Shift", caption: "Buka kas, rekap & tutup audit shift", icon: "payments", href: "/shift", permission: "cash.shift_manage", category: "keuangan" },
  { label: "Kas Keluar & Setor Owner", caption: "Pengeluaran operasional, foto nota & setor ke Owner", icon: "receipt_long", href: "/kas", permission: "cash.petty_manage", category: "keuangan" },
  { label: "Laporan Keuangan", caption: "Harian per shift, Mingguan, Bulanan, 3 Bulan & Pool Tip", icon: "insights", href: "/laporan", permission: "reports.branch", category: "keuangan" },
  { label: "Biaya Produksi (HPP)", caption: "Modal bahan per ukuran kendaraan & margin kotor", icon: "science", href: "/laporan/produksi", permission: "reports.branch", category: "keuangan" },
  { label: "Laporan Komisi Staf", caption: "Data unit dikerjakan & revenue karyawan", icon: "badge", href: "/komisi", permission: "reports.komisi", category: "keuangan" },
  { label: "Riwayat Invoice", caption: "Cari & cetak ulang nota pelanggan", icon: "print", href: "/invoice", permission: "reports.branch", category: "keuangan" },
  { label: "Log Aktivitas", caption: "Audit trail: siapa melakukan apa dan kapan", icon: "history", href: "/laporan/aktivitas", permission: "reports.audit", category: "keuangan" },
  { label: "Impor Data Excel", caption: "Unggah data stok dan kas historis", icon: "upload", href: "/import", permission: "data.import", category: "staf_cabang" },
  { label: "Maintenance & Diagnostik", caption: "Pembersihan data uji coba & uji kecepatan sistem", icon: "build", href: "/pengaturan/maintenance", permission: "system.maintenance", category: "staf_cabang" },
  // Statistik Saya: HANYA untuk karyawan yang kerja di lapangan
  { label: "Statistik Saya", caption: "Unit yang saya kerjakan & data komisi saya", icon: "bar_chart", href: "/komisi/saya", permission: "reports.self", category: "kehadiran" },
  // Operasional
  { label: "Grup Chat Cabang", caption: "Komunikasi realtime seluruh staf cabang", icon: "forum", href: "/chat", permission: null, category: "operasional" },
  { label: "POS & Order", caption: "Buat order, bayar nanti, kerjakan", icon: "add_task", href: "/pos", permission: "pos.create", category: "operasional" },
  { label: "Antrean Order", caption: "Status pengerjaan dan inspeksi", icon: "assignment", href: "/pos/orders", permission: null, category: "operasional" },
  { label: "Klaim Stok", caption: "Ajukan & pantau stok obat", icon: "inventory_2", href: "/stok", permission: "stock.claim", category: "operasional" },
  { label: "Klaim Garansi", caption: "Cek masa garansi & proses klaim", icon: "verified_user", href: "/garansi", permission: "warranty.manage", category: "operasional" },
  { label: "Opname Fisik Bulanan", caption: "Bandingkan stok gudang dengan sistem", icon: "fact_check", href: "/stok/opname", permission: "stock.approve", category: "operasional" },
  // Kehadiran
  { label: "Absensi Biometrik", caption: "Scan Face ID & GPS kehadiran", icon: "how_to_reg", href: "/absensi", permission: "attendance.self", category: "kehadiran" },
  { label: "Izin, Cuti & Sakit", caption: "Ajukan dan pantau pengajuan", icon: "event_busy", href: "/izin", permission: "time_off.request", category: "kehadiran" },
  { label: "Rekap Kehadiran Staf", caption: "Kalender bulanan, rekap 3 bulan, ekspor Excel", icon: "groups", href: "/rekap", permission: "attendance.audit", category: "kehadiran" },
  // Layanan & Order
  { label: "Pesanan WhatsApp", caption: "Siapkan pesan nota pelanggan", icon: "chat", href: "/whatsapp", permission: "whatsapp.draft", category: "layanan_order" },
];

export function profileMenuFor(
  role: unknown,
  overridePermissions?: readonly Permission[] | null,
): ProfileMenuItem[] {
  return PROFILE_MENU.filter(
    (item) => item.permission === null || can(role, item.permission, overridePermissions),
  );
}

/* -------------------------------------------------------------------------- */
/* Konstanta turunan (backward-compatible)                                    */
/* -------------------------------------------------------------------------- */

/** Wrapper yang dulu hidup di lib/attendance.ts. Sekarang diturunkan dari matriks. */
export function rolesWith(permission: Permission): Role[] {
  return ROLES.filter((role) => ROLE_PERMISSIONS[role].includes(permission));
}

export const LOCATION_MANAGER_ROLES: readonly string[] = rolesWith(
  "attendance.manage_location",
);

export const ATTENDANCE_MANAGER_ROLES: readonly string[] = rolesWith(
  "attendance.audit",
);

export const PRIVILEGED_ROLES: readonly string[] = rolesWith("cash.view_branch");