import { BottomNav } from "@/components/dashboard/bottom-nav";
import { SubPageHeader } from "@/components/pos/sub-page-header";
import { RolePermissionsView } from "@/components/rbac/role-permissions-view";
import { loadRolePermissionsMap, requirePermission } from "@/lib/rbac-guard";

export const metadata = {
  title: "Hak Akses Role - RB AUTOLUXE",
};

export default async function RolePermissionsPage() {
  const session = await requirePermission("system.permissions");
  const roleMap = await loadRolePermissionsMap();

  return (
    <div className="flex flex-col w-full min-h-screen pb-nav-plain lg:pb-8">
      <SubPageHeader
        title="Hak Akses per Role"
        branchName="Semua Cabang"
        backHref="/profil"
      />
      <main className="flex-1">
        <RolePermissionsView initialMap={roleMap} />
      </main>
      <BottomNav role={session.role} />
    </div>
  );
}
