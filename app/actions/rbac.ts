"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { requirePermission } from "@/lib/rbac-guard";
import {
  isRole,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  type Permission,
  type Role,
} from "@/lib/rbac";

type ActionResult = { ok: true } | { ok: false; message: string };

function revalidateAllRbacPaths() {
  const paths = [
    "/pengaturan/hak-akses",
    "/pengaturan/jasa",
    "/pengaturan/resep",
    "/pengaturan/cabang",
    "/pengaturan/karyawan",
    "/pengaturan/komisi",
    "/pengaturan/wajah",
    "/pengaturan/maintenance",
    "/dashboard",
    "/profil",
    "/pos",
    "/pos/orders",
    "/kas",
    "/shift",
    "/stok",
    "/stok/opname",
    "/stok/racikan",
    "/stok/racikan/opname",
    "/laporan",
    "/laporan/cashflow",
    "/laporan/aktivitas",
    "/laporan/produksi",
    "/komisi",
    "/komisi/saya",
    "/omset",
    "/invoice",
    "/izin",
    "/absensi",
    "/rekap",
    "/garansi",
    "/whatsapp",
    "/import",
  ];
  for (const p of paths) revalidatePath(p);
}

export async function updateRolePermissionsAction(
  roleInput: string,
  updates: Record<string, boolean>,
): Promise<ActionResult> {
  await requirePermission("system.permissions");

  if (!isRole(roleInput)) {
    return { ok: false, message: "Role tidak dikenali." };
  }
  const role: Role = roleInput;

  const validSet = new Set<string>(PERMISSIONS);
  const sanitized: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(updates)) {
    if (validSet.has(k)) {
      sanitized[k] = Boolean(v);
    }
  }

  if (Object.keys(sanitized).length === 0) {
    return { ok: false, message: "Tidak ada izin valid yang dikirim." };
  }

  const supabase = await createClient();
  const { error } = await (supabase as any).rpc("update_role_permissions", {
    p_role: role,
    p_permissions: sanitized,
  });

  if (error) {
    return { ok: false, message: error.message };
  }

  revalidateAllRbacPaths();
  return { ok: true };
}

export async function resetRolePermissionsAction(
  roleInput: string,
): Promise<ActionResult> {
  await requirePermission("system.permissions");

  if (!isRole(roleInput)) {
    return { ok: false, message: "Role tidak dikenali." };
  }
  const role: Role = roleInput;
  const defaults = new Set<Permission>(ROLE_PERMISSIONS[role]);
  const payload: Record<string, boolean> = {};
  for (const perm of PERMISSIONS) {
    payload[perm] = defaults.has(perm);
  }

  const supabase = await createClient();
  const { error } = await (supabase as any).rpc("update_role_permissions", {
    p_role: role,
    p_permissions: payload,
  });

  if (error) {
    return { ok: false, message: error.message };
  }

  revalidateAllRbacPaths();
  return { ok: true };
}
