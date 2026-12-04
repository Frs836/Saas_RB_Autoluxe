"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { Permission } from "@/lib/rbac";

const PermissionsContext = createContext<readonly Permission[] | null>(null);

export function PermissionsProvider({
  permissions,
  children,
}: {
  permissions?: readonly Permission[];
  children: ReactNode;
}) {
  return (
    <PermissionsContext.Provider value={permissions ?? null}>
      {children}
    </PermissionsContext.Provider>
  );
}

export function useRolePermissions(): readonly Permission[] | null {
  return useContext(PermissionsContext);
}
