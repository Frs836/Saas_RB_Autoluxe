"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { DesktopSidebar } from "@/components/dashboard/desktop-sidebar";
import { PermissionsProvider } from "@/components/rbac/permissions-context";
import type { Permission } from "@/lib/rbac";

const STORAGE_KEY = "rba-sidebar-collapsed";

interface AppShellClientProps {
  role: string;
  permissions?: Permission[];
  fullName: string;
  branchName: string;
  hasUnread: boolean;
  profileId: string;
  children: React.ReactNode;
}

export function AppShellClient({
  role,
  permissions,
  fullName,
  branchName,
  hasUnread,
  profileId,
  children,
}: AppShellClientProps) {
  const pathname = usePathname();
  // collapsed = true → sidebar 72px, false → 240px
  const [collapsed, setCollapsed] = useState(true);

  useEffect(() => {
    // Sync initial state dari localStorage
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored !== null) setCollapsed(stored === "true");

    // Listen untuk toggle dari DesktopSidebar
    function handleToggle(e: Event) {
      const detail = (e as CustomEvent<{ collapsed: boolean }>).detail;
      setCollapsed(detail.collapsed);
    }
    window.addEventListener("rba-sidebar-toggle", handleToggle);
    return () => window.removeEventListener("rba-sidebar-toggle", handleToggle);
  }, []);

  if (pathname?.startsWith("/tv")) {
    return (
      <PermissionsProvider permissions={permissions}>
        {children}
      </PermissionsProvider>
    );
  }

  return (
    <PermissionsProvider permissions={permissions}>
      {/* Sidebar - muncul mulai md (768px / tablet landscape ke atas) */}
      <div className="hidden md:block print:hidden">
        <DesktopSidebar
          role={role}
          permissions={permissions}
          fullName={fullName}
          branchName={branchName}
          hasUnread={hasUnread}
          profileId={profileId}
        />
      </div>

      {/* Main content - geser ke kanan sesuai lebar sidebar */}
      <div className={`w-full transition-all duration-300 ${
        collapsed ? "md:pl-[72px]" : "md:pl-[240px]"
      } print:pl-0`}>
        {children}
      </div>
    </PermissionsProvider>
  );
}
