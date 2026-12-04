import Link from "next/link";
import Image from "next/image";
import { initials } from "@/lib/format";
import { NotificationBell } from "@/components/dashboard/notification-bell";
import { ChatHeaderButton } from "@/components/dashboard/chat-header-button";
import { BranchSwitcher } from "@/components/branch/branch-switcher";
import type { BranchOption, BranchScope } from "@/lib/branch";
import { Icon } from "@/components/ui/icon";

export function DashboardHeader({
  branchName,
  fullName,
  hasUnread,
  profileId,
  canSwitchBranch,
  branches = [],
  activeBranchId = null,
  branchScope = "branch",
  unreadChatCount = 0,
  chatBranchId = null,
}: {
  branchName: string;
  fullName: string;
  hasUnread: boolean;
  profileId: string;
  canSwitchBranch: boolean;
  branches?: BranchOption[];
  activeBranchId?: string | null;
  branchScope?: BranchScope;
  unreadChatCount?: number;
  chatBranchId?: string | null;
}) {
  return (
    <header className="sticky top-0 z-40 bg-white/80 backdrop-blur-md border-b border-border-subtle/80 shadow-[0_2px_10px_rgba(15,23,42,0.04)] px-gutter md:px-6 pt-safe md:pt-3 pb-3">
      <div className="flex items-center justify-between gap-space-sm">
        {/* Branding: mobile only (desktop/tablet landscape has sidebar branding) */}
        <div className="flex items-center gap-space-sm min-w-0 md:hidden">
          <Image
            src="/rb-logo-new.png"
            alt="RB AUTOLUXE"
            width={32}
            height={32}
            className="w-8 h-8 rounded-[8px] object-contain shrink-0"
            priority
          />
          <div className="flex flex-col min-w-0">
            <span className="font-headline-2 text-headline-2 text-text-primary tracking-tight truncate leading-tight">
              RB AUTOLUXE
            </span>
            {canSwitchBranch ? (
              <BranchSwitcher
                branches={branches}
                activeBranchId={activeBranchId}
                scope={branchScope}
                variant="header"
              />
            ) : (
              <span className="flex items-center gap-1 px-2 py-0.5 mt-0.5 rounded-[6px] bg-brand-50 border border-brand-200 w-fit">
                <Icon name="storefront" className="text-[13px] text-primary" />
                <span className="font-caption text-caption text-primary truncate max-w-[140px]">
                  {branchName}
                </span>
              </span>
            )}
          </div>
        </div>

        {/* Branch switcher: desktop & tablet landscape */}
        {canSwitchBranch && (
          <div className="hidden md:flex items-center gap-space-sm min-w-0">
            <BranchSwitcher
              branches={branches}
              activeBranchId={activeBranchId}
              scope={branchScope}
              variant="header"
            />
          </div>
        )}

        <div className="flex items-center gap-space-sm shrink-0 ml-auto">
          <ChatHeaderButton
            initialUnreadCount={unreadChatCount}
            branchId={chatBranchId}
            profileId={profileId}
          />
          <NotificationBell />
          <Link
            href="/profil"
            aria-label="Buka profil"
            className="w-11 h-11 rounded-[8px] bg-brand-50 border border-brand-200 hover:bg-brand-100 flex items-center justify-center transition-colors duration-150"
          >
            <span className="font-body-bold text-body-bold text-primary">
              {initials(fullName)}
            </span>
          </Link>
        </div>
      </div>
    </header>
  );
}