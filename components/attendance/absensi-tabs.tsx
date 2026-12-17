"use client";

import { useState, type ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { ProxyKioskPanel, type ProxyStaffTarget } from "@/components/attendance/proxy-kiosk-panel";

export function AbsensiModeTabs({
  selfView,
  canProxy,
  branchId,
  branchName,
  branchLat,
  branchLng,
  staffList,
}: {
  selfView: ReactNode;
  canProxy: boolean;
  branchId: string;
  branchName: string;
  branchLat: number | null;
  branchLng: number | null;
  staffList: ProxyStaffTarget[];
}) {
  const [tab, setTab] = useState<"self" | "kiosk">("self");

  if (!canProxy) {
    return <>{selfView}</>;
  }

  return (
    <div className="flex flex-col w-full">
      <div className="px-gutter pt-3 lg:max-w-5xl lg:mx-auto lg:px-6 w-full">
        <div className="bg-surface p-1 rounded-[10px] clay-card grid grid-cols-2 gap-1 border border-border-subtle">
          <button
            type="button"
            onClick={() => setTab("self")}
            className={`min-h-10 rounded-[8px] font-caption text-caption font-bold flex items-center justify-center gap-1.5 transition-colors ${
              tab === "self" ? "primary-gradient text-white" : "text-text-secondary hover:bg-surface-container-low"
            }`}
          >
            <Icon name="person" className="text-[18px]" />
            Absen Pribadi
          </button>
          <button
            type="button"
            onClick={() => setTab("kiosk")}
            className={`min-h-10 rounded-[8px] font-caption text-caption font-bold flex items-center justify-center gap-1.5 transition-colors ${
              tab === "kiosk" ? "primary-gradient text-white" : "text-text-secondary hover:bg-surface-container-low"
            }`}
          >
            <Icon name="supervised_user_circle" className="text-[18px]" />
            Mode Kiosk (Rekan Tanpa HP)
          </button>
        </div>
      </div>

      {tab === "self" ? (
        selfView
      ) : (
        <ProxyKioskPanel
          branchId={branchId}
          branchName={branchName}
          branchLat={branchLat}
          branchLng={branchLng}
          staffList={staffList}
        />
      )}
    </div>
  );
}
