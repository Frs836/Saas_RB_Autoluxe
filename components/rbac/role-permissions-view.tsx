"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  PERMISSION_MODULES,
  PERMISSIONS,
  ROLE_LABELS,
  ROLES,
  type Permission,
  type Role,
} from "@/lib/rbac";
import {
  resetRolePermissionsAction,
  updateRolePermissionsAction,
} from "@/app/actions/rbac";
import { useToast } from "@/components/toast";
import { Icon } from "@/components/ui/icon";

const LOCKED_SUPER_PERMS = new Set<Permission>([
  "system.permissions",
  "system.maintenance",
  "staff.manage",
]);

const ACTION_BADGE_STYLE: Record<string, string> = {
  Read: "bg-sky-50 text-sky-700 border-sky-200",
  Create: "bg-emerald-50 text-emerald-700 border-emerald-200",
  Update: "bg-amber-50 text-amber-700 border-amber-200",
  Delete: "bg-rose-50 text-rose-700 border-rose-200",
  Approve: "bg-violet-50 text-violet-700 border-violet-200",
  Scope: "bg-slate-100 text-slate-700 border-slate-200",
};

const ROLE_ORDER: readonly Role[] = [
  "kepala_karyawan",
  "karyawan",
  "admin_kasir",
  "finance",
  "manager",
  "owner",
  "maintainer",
];

export function RolePermissionsView({
  initialMap,
}: {
  initialMap: Record<Role, Permission[]>;
}) {
  const router = useRouter();
  const toast = useToast();
  const [selectedRole, setSelectedRole] = useState<Role>("kepala_karyawan");
  const [savedMap, setSavedMap] = useState<Record<Role, Set<Permission>>>(() => {
    const out = {} as Record<Role, Set<Permission>>;
    for (const r of ROLES) out[r] = new Set(initialMap[r] ?? []);
    return out;
  });
  const [draftMap, setDraftMap] = useState<Record<Role, Set<Permission>>>(() => {
    const out = {} as Record<Role, Set<Permission>>;
    for (const r of ROLES) out[r] = new Set(initialMap[r] ?? []);
    return out;
  });
  const [query, setQuery] = useState("");
  const [pending, startTransition] = useTransition();

  const currentDraft = draftMap[selectedRole];
  const currentSaved = savedMap[selectedRole];
  const isSuperRole = selectedRole === "owner" || selectedRole === "maintainer";

  const dirtyCount = useMemo(() => {
    let count = 0;
    for (const perm of PERMISSIONS) {
      if (currentDraft.has(perm) !== currentSaved.has(perm)) count++;
    }
    return count;
  }, [currentDraft, currentSaved]);

  const filteredModules = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return PERMISSION_MODULES;
    return PERMISSION_MODULES.map((mod) => ({
      ...mod,
      items: mod.items.filter(
        (item) =>
          item.label.toLowerCase().includes(q) ||
          item.key.toLowerCase().includes(q) ||
          mod.title.toLowerCase().includes(q),
      ),
    })).filter((mod) => mod.items.length > 0);
  }, [query]);

  function togglePerm(perm: Permission) {
    if (isSuperRole && LOCKED_SUPER_PERMS.has(perm)) return;
    setDraftMap((prev) => {
      const nextSet = new Set(prev[selectedRole]);
      if (nextSet.has(perm)) nextSet.delete(perm);
      else nextSet.add(perm);
      return { ...prev, [selectedRole]: nextSet };
    });
  }

  function handleDiscard() {
    setDraftMap((prev) => ({
      ...prev,
      [selectedRole]: new Set(savedMap[selectedRole]),
    }));
  }

  function handleSave() {
    if (dirtyCount === 0) return;
    const updates: Record<string, boolean> = {};
    for (const perm of PERMISSIONS) {
      const val = currentDraft.has(perm);
      if (val !== currentSaved.has(perm)) {
        updates[perm] = val;
      }
    }

    startTransition(async () => {
      const res = await updateRolePermissionsAction(selectedRole, updates);
      if (!res.ok) {
        toast.gagal("Gagal menyimpan", res.message);
        return;
      }
      setSavedMap((prev) => ({
        ...prev,
        [selectedRole]: new Set(currentDraft),
      }));
      toast.sukses(
        "Hak akses disimpan",
        `Izin untuk ${ROLE_LABELS[selectedRole]} berhasil diperbarui.`,
      );
      router.refresh();
    });
  }

  function handleResetDefault() {
    startTransition(async () => {
      const res = await resetRolePermissionsAction(selectedRole);
      if (!res.ok) {
        toast.gagal("Gagal reset default", res.message);
        return;
      }
      toast.sukses(
        "Hak akses direset",
        `Hak akses ${ROLE_LABELS[selectedRole]} dikembalikan ke default.`,
      );
      router.refresh();
      // Reload clean state from server
      window.location.reload();
    });
  }

  return (
    <div className="px-gutter py-4 max-w-5xl mx-auto flex flex-col gap-4">
      {/* Info Banner */}
      <div className="bg-brand-50 border border-brand-200 rounded-[10px] p-3.5 flex items-start gap-3">
        <Icon name="admin_panel_settings" className="text-primary text-[22px] shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <p className="font-body-bold text-body-bold text-text-primary">
            Pengaturan Hak Akses per Role
          </p>
          <p className="font-caption text-caption text-text-secondary mt-0.5 leading-relaxed">
            Perubahan izin langsung berlaku di tampilan menu, penjaga halaman, dan aturan database (RPC &amp; RLS) untuk seluruh akun dengan role terkait.
          </p>
        </div>
      </div>

      {/* Role Selector */}
      <div className="flex gap-2 overflow-x-auto pb-1 no-scrollbar">
        {ROLE_ORDER.map((role) => {
          const active = role === selectedRole;
          const count = draftMap[role].size;
          return (
            <button
              key={role}
              type="button"
              onClick={() => setSelectedRole(role)}
              className={`shrink-0 px-3.5 py-2 rounded-[10px] border text-left transition-all duration-150 ${
                active
                  ? "primary-gradient text-white border-transparent shadow-sm"
                  : "bg-surface text-text-primary border-border hover:border-border-strong"
              }`}
            >
              <span className="font-body-bold text-[13px] block leading-tight">
                {ROLE_LABELS[role]}
              </span>
              <span
                className={`font-caption text-[11px] block mt-0.5 ${
                  active ? "text-white/80" : "text-text-muted"
                }`}
              >
                {count} / {PERMISSIONS.length} izin aktif
              </span>
            </button>
          );
        })}
      </div>

      {/* Search + Quick Actions */}
      <div className="flex flex-col sm:flex-row gap-2.5 sm:items-center sm:justify-between">
        <div className="relative flex-1">
          <Icon
            name="search"
            className="text-text-muted text-[18px] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Cari modul atau izin (misal: pos, kas, shift, laporan)..."
            className="w-full h-10 pl-9 pr-3 rounded-[10px] bg-surface border border-border font-body text-[13px] text-text-primary placeholder:text-text-muted focus:outline-none focus:border-primary"
          />
        </div>
        <button
          type="button"
          disabled={pending}
          onClick={handleResetDefault}
          className="h-10 px-3.5 rounded-[10px] border border-border bg-surface hover:bg-surface-container text-text-secondary font-caption text-[12px] flex items-center justify-center gap-1.5 shrink-0 disabled:opacity-50"
        >
          <Icon name="restart_alt" className="text-[16px]" />
          Reset Default {ROLE_LABELS[selectedRole]}
        </button>
      </div>

      {/* Module Matrix */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
        {filteredModules.map((mod) => (
          <section
            key={mod.id}
            className="bg-surface rounded-[10px] clay-card border border-border overflow-hidden flex flex-col"
          >
            <div className="px-4 py-3 bg-surface-container-low border-b border-border-subtle">
              <h2 className="font-body-bold text-body-bold text-text-primary">
                {mod.title}
              </h2>
              <p className="font-caption text-[11px] text-text-muted mt-0.5">
                {mod.description}
              </p>
            </div>
            <div className="divide-y divide-border-subtle">
              {mod.items.map((item) => {
                const enabled = currentDraft.has(item.key);
                const locked = isSuperRole && LOCKED_SUPER_PERMS.has(item.key);
                const changed = enabled !== currentSaved.has(item.key);

                return (
                  <label
                    key={item.key}
                    className={`flex items-center justify-between gap-3 px-4 py-3 select-none transition-colors ${
                      locked
                        ? "opacity-75 cursor-not-allowed bg-surface-container-low/40"
                        : "cursor-pointer hover:bg-surface-container-low/60"
                    }`}
                  >
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-body text-[13px] text-text-primary">
                          {item.label}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-body-bold border ${
                            ACTION_BADGE_STYLE[item.actionType] ?? ACTION_BADGE_STYLE.Scope
                          }`}
                        >
                          {item.actionType}
                        </span>
                        {changed && (
                          <span className="px-1.5 py-0.5 rounded bg-warning-surface text-warning-text text-[10px] font-body-bold">
                            Diubah
                          </span>
                        )}
                        {locked && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] text-text-muted">
                            <Icon name="lock" className="text-[12px]" />
                            Terkunci
                          </span>
                        )}
                      </div>
                      <span className="font-caption text-[11px] text-text-muted block mt-0.5">
                        {item.key}
                      </span>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={enabled}
                      disabled={locked || pending}
                      onClick={() => togglePerm(item.key)}
                      className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors duration-200 focus:outline-none ${
                        enabled ? "bg-primary" : "bg-slate-300"
                      } ${locked ? "opacity-60 cursor-not-allowed" : ""}`}
                    >
                      <span
                        className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition duration-200 ${
                          enabled ? "translate-x-5" : "translate-x-0"
                        }`}
                      />
                    </button>
                  </label>
                );
              })}
            </div>
          </section>
        ))}
      </div>

      {/* Sticky Save Bar */}
      {dirtyCount > 0 && (
        <div className="sticky bottom-20 lg:bottom-4 z-30 bg-surface border border-brand-200 rounded-[12px] p-3.5 shadow-lg flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="w-2.5 h-2.5 rounded-full bg-warning-base shrink-0" />
            <p className="font-body-bold text-[13px] text-text-primary">
              {dirtyCount} perubahan belum disimpan untuk {ROLE_LABELS[selectedRole]}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={pending}
              onClick={handleDiscard}
              className="h-10 px-4 rounded-[8px] border border-border bg-surface hover:bg-surface-container font-body-bold text-[13px] text-text-secondary"
            >
              Batal
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={handleSave}
              className="h-10 px-5 rounded-[8px] primary-gradient text-white font-body-bold text-[13px] flex items-center gap-1.5 disabled:opacity-60"
            >
              <Icon name="save" className="text-[17px]" />
              {pending ? "Menyimpan..." : "Simpan Perubahan"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
