"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { bottomNavFor, can, profileMenuFor, roleLabel, type Permission } from "@/lib/rbac";
import { initials } from "@/lib/format";
import { Icon } from "@/components/ui/icon";

const STORAGE_KEY = "rba-sidebar-collapsed";

export interface DesktopSidebarProps {
  role: string;
  permissions?: readonly Permission[];
  fullName: string;
  branchName: string;
  hasUnread: boolean;
  profileId: string;
}

export function DesktopSidebar({
  role,
  permissions,
  fullName,
  branchName,
  hasUnread,
  profileId,
}: DesktopSidebarProps) {
  const pathname = usePathname();

  // Default to collapsed; hydrate from localStorage after mount
  const [collapsed, setCollapsed] = useState(true);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    const stored = localStorage.getItem(STORAGE_KEY);
    // stored === "true" means collapsed
    if (stored !== null) {
      setCollapsed(stored === "true");
    } else {
      setCollapsed(true);
    }
    setMounted(true);
  }, []);

  function toggle() {
    const next = !collapsed;
    setCollapsed(next);
    localStorage.setItem(STORAGE_KEY, String(next));
    // Dispatch event so AppShellClient can sync margin
    window.dispatchEvent(new CustomEvent("rba-sidebar-toggle", { detail: { collapsed: next } }));
  }

  // Build primary nav: Dashboard first, then bottomNavFor(role)
  // Tambah POS jika role punya pos.create tapi belum ada di bottomNav
  const primaryRaw = bottomNavFor(role, permissions);
  const seen = new Set<string>();
  const primaryNav: typeof primaryRaw = [];
  for (const item of primaryRaw) {
    if (!seen.has(item.href)) {
      seen.add(item.href);
      primaryNav.push(item);
    }
  }

  // Inject POS item jika role punya pos.create dan belum ada di primaryNav
  if (can(role, "pos.create", permissions) && !seen.has("/pos")) {
    seen.add("/pos");
    // Tambahkan setelah item pertama (Dashboard/Beranda), sebelum item lainnya
    primaryNav.splice(1, 0, {
      label: "Buat Order POS",
      icon: "add_task",
      href: "/pos",
      permission: "pos.create",
    } as (typeof primaryRaw)[0]);
  }

  // Inject Antrean Order jika belum ada
  if (!seen.has("/pos/orders")) {
    seen.add("/pos/orders");
    primaryNav.splice(2, 0, {
      label: "Antrean Order",
      icon: "assignment",
      href: "/pos/orders",
      permission: null,
    } as (typeof primaryRaw)[0]);
  }

  // Inject Grup Chat Cabang agar selalu mudah diakses seluruh staf
  if (!seen.has("/chat")) {
    seen.add("/chat");
    primaryNav.splice(3, 0, {
      label: "Grup Chat",
      icon: "forum",
      href: "/chat",
      permission: null,
    } as (typeof primaryRaw)[0]);
  }

  // Build secondary nav: profileMenuFor(role), deduplicated, up to 12 total combined
  const secondaryRaw = profileMenuFor(role, permissions);
  const secondaryNav: typeof secondaryRaw = [];
  for (const item of secondaryRaw) {
    if (primaryNav.length + secondaryNav.length >= 12) break;
    if (!seen.has(item.href)) {
      seen.add(item.href);
      secondaryNav.push(item);
    }
  }

  const sidebarWidth = collapsed ? "w-[72px]" : "w-[240px]";

  return (
    <aside
      className={`fixed left-0 top-0 h-full z-50 flex flex-col bg-[linear-gradient(180deg,#172554_0%,#1e3a8a_60%,#1e40af_100%)] text-white border-r border-white/10 shadow-[4px_0_20px_rgba(15,23,42,0.12)] transition-all duration-200 ${sidebarWidth}`}
    >
      {/* Logo area */}
      <div
        className={`flex items-center h-16 px-4 shrink-0 ${collapsed ? "justify-center" : "justify-between"}`}
      >
        <div className="flex items-center gap-3 min-w-0">
          <Image
            src="/rb-logo-new.png"
            alt="RB AUTOLUXE"
            width={32}
            height={32}
            className="w-8 h-8 rounded-[8px] object-contain shrink-0 bg-white p-0.5"
            priority
          />
          {!collapsed && (
            <span className="font-headline-2 text-headline-2 text-white tracking-tight truncate leading-tight whitespace-nowrap">
              RB AUTOLUXE
            </span>
          )}
        </div>
      </div>

      {/* Profile mini: only visible when expanded */}
      {!collapsed && mounted && (
        <div className="mx-3 mb-3 px-3 py-2 rounded-[8px] bg-white/10 shrink-0">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-full bg-white/20 flex items-center justify-center shrink-0">
              <span className="font-body-bold text-[11px] text-white leading-none">
                {initials(fullName)}
              </span>
            </div>
            <div className="flex flex-col min-w-0">
              <span className="font-body-bold text-body-bold text-white truncate leading-tight text-[13px]">
                {fullName}
              </span>
              <span className="font-caption text-caption text-white/75 truncate text-[11px]">
                {roleLabel(role)}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Nav items */}
      <nav className="flex-1 overflow-y-auto overflow-x-hidden px-2 py-1 flex flex-col gap-1">
        {/* Primary nav items (bottomNavFor) */}
        {primaryNav.map((item) => {
          const active = pathname === item.href || pathname.startsWith(item.href + "/");
          return (
            <Link
              key={item.href}
              href={item.href}
              prefetch={false}
              title={collapsed ? item.label : undefined}
              className={`flex items-center gap-3 rounded-[8px] transition-colors duration-150
                ${collapsed ? "justify-center w-11 h-11 mx-auto" : "px-3 py-2.5"}
                ${
                  active
                    ? "bg-white/15 text-white font-body-bold"
                    : "text-white/80 hover:bg-white/10 hover:text-white"
                }`}
            >
              <Icon
                name={item.icon}
                className="text-[22px] shrink-0 text-current"
              />
              {!collapsed && (
                <span className="font-body-regular text-body-regular truncate text-[13px]">
                  {item.label}
                </span>
              )}
            </Link>
          );
        })}

        {/* Separator between primary and secondary nav */}
        {secondaryNav.length > 0 && (
          <div className="my-1.5 mx-2 h-px bg-white/15 shrink-0" />
        )}

        {/* Secondary nav items (profileMenuFor) */}
        {secondaryNav.map((item) => {
          const active = pathname === item.href || pathname.startsWith(item.href + "/");
          return (
            <Link
              key={item.href}
              href={item.href}
              prefetch={false}
              title={collapsed ? item.label : undefined}
              className={`flex items-center gap-3 rounded-[8px] transition-colors duration-150
                ${collapsed ? "justify-center w-11 h-11 mx-auto" : "px-3 py-2.5"}
                ${
                  active
                    ? "bg-white/15 text-white font-body-bold"
                    : "text-white/80 hover:bg-white/10 hover:text-white"
                }`}
            >
              <Icon
                name={item.icon}
                className="text-[22px] shrink-0 text-current"
              />
              {!collapsed && (
                <span className="font-body-regular text-body-regular truncate text-[13px]">
                  {item.label}
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      {/* Bottom fixed items */}
      <div className="px-2 py-2 flex flex-col gap-1 shrink-0 border-t border-white/15">
        {/* Notifications */}
        <Link
          href="/notifikasi"
          prefetch={false}
          title={collapsed ? "Notifikasi" : undefined}
          className={`relative flex items-center gap-3 rounded-[8px] transition-colors duration-150
            ${collapsed ? "justify-center w-11 h-11 mx-auto" : "px-3 py-2.5"}
            ${
              pathname === "/notifikasi"
                ? "bg-white/15 text-white font-body-bold"
                : "text-white/80 hover:bg-white/10 hover:text-white"
            }`}
        >
          <span className="relative shrink-0">
            <Icon name="notifications" className="text-[22px] text-current" />
            {hasUnread && (
              <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-red-400" />
            )}
          </span>
          {!collapsed && (
            <span className="font-body-regular text-body-regular text-[13px]">
              Notifikasi
            </span>
          )}
        </Link>

        {/* Profile */}
        <Link
          href="/profil"
          prefetch={false}
          title={collapsed ? "Profil" : undefined}
          className={`flex items-center gap-3 rounded-[8px] transition-colors duration-150
            ${collapsed ? "justify-center w-11 h-11 mx-auto" : "px-3 py-2.5"}
            ${
              pathname === "/profil"
                ? "bg-white/15 text-white font-body-bold"
                : "text-white/80 hover:bg-white/10 hover:text-white"
            }`}
        >
          <Icon name="account_circle" className="text-[22px] shrink-0 text-current" />
          {!collapsed && (
            <span className="font-body-regular text-body-regular text-[13px]">
              Profil
            </span>
          )}
        </Link>

        {/* Logout */}
        <form action="/auth/signout" method="post">
          <button
            type="submit"
            title={collapsed ? "Keluar" : undefined}
            className={`w-full flex items-center gap-3 rounded-[8px] transition-colors duration-150 text-white/80 hover:bg-red-500/20 hover:text-white
              ${collapsed ? "justify-center w-11 h-11 mx-auto" : "px-3 py-2.5"}`}
          >
            <Icon name="logout" className="text-[22px] shrink-0" />
            {!collapsed && (
              <span className="font-body-regular text-body-regular text-[13px]">
                Keluar
              </span>
            )}
          </button>
        </form>
      </div>

      {/* Toggle collapse button */}
      <button
        type="button"
        onClick={toggle}
        aria-label={collapsed ? "Buka sidebar" : "Tutup sidebar"}
        className="absolute -right-3 top-16 w-6 h-6 rounded-[6px] bg-surface border border-border-strong shadow-subtle flex items-center justify-center text-text-primary hover:bg-surface-variant transition-colors duration-150 z-50"
      >
        <Icon
          name={collapsed ? "chevron_right" : "chevron_left"}
          className="text-[16px]"
        />
      </button>
    </aside>
  );
}
