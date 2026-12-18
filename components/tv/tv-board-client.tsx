"use client";

import { useCallback, useEffect, useState } from "react";
import QRCode from "qrcode";
import { createClient } from "@/lib/supabase/client";
import { DEFAULT_PUBLIC_WEB_URL, type WorkflowStep } from "@/lib/coating-passport";
import { Icon } from "@/components/ui/icon";

export type TvOrderCard = {
  id: string;
  order_number: string;
  license_plate: string | null;
  vehicle_model: string | null;
  vehicle_size: string | null;
  service_package: string | null;
  status: string;
  workflow_steps?: WorkflowStep[] | null;
  current_step_index?: number | null;
  tracking_token: string | null;
  created_at: string;
};

function currentStepLabel(o: TvOrderCard): string {
  const steps = Array.isArray(o.workflow_steps) ? o.workflow_steps : [];
  if (steps.length > 0) {
    const idx = Math.min(Math.max(0, o.current_step_index ?? 0), steps.length - 1);
    return steps[idx]?.label ?? o.status;
  }
  switch (o.status) {
    case "queued":
      return "Menunggu Antrean";
    case "in_progress":
      return "Sedang Dikerjakan";
    case "qc_review":
      return "Quality Control";
    case "completed":
    case "menunggu_pembayaran":
    case "menunggu_diambil":
      return "Siap Diambil";
    default:
      return o.status;
  }
}

export function TvBoardClient({
  branchId,
  token,
  initialBranchName,
  initialOrders,
}: {
  branchId: string;
  token: string;
  initialBranchName: string;
  initialOrders: TvOrderCard[];
}) {
  const [branchName, setBranchName] = useState(initialBranchName);
  const [orders, setOrders] = useState<TvOrderCard[]>(initialOrders);
  const [clock, setClock] = useState("");
  const [qrDataUrl, setQrDataUrl] = useState("");

  useEffect(() => {
    const updateClock = () => {
      setClock(
        new Intl.DateTimeFormat("id-ID", {
          timeZone: "Asia/Jakarta",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        }).format(new Date()),
      );
    };
    updateClock();
    const t = setInterval(updateClock, 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    void QRCode.toDataURL(`${DEFAULT_PUBLIC_WEB_URL}/#lacak`, {
      width: 220,
      margin: 1,
      color: { dark: "#0f172a", light: "#ffffff" },
    }).then(setQrDataUrl);
  }, []);

  const refreshBoard = useCallback(async () => {
    const supabase = createClient();
    const { data } = await (supabase as any).rpc("get_tv_board_orders", {
      p_branch_id: branchId,
      p_token: token,
    });
    if (data?.authorized) {
      setBranchName(data.branch_name || initialBranchName);
      setOrders(Array.isArray(data.orders) ? data.orders : []);
    }
  }, [branchId, token, initialBranchName]);

  useEffect(() => {
    const supabase = createClient();
    const channel = supabase
      .channel(`tv-board-${branchId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "orders" }, () => {
        void refreshBoard();
      })
      .subscribe();

    const poll = setInterval(() => void refreshBoard(), 25_000);
    return () => {
      void channel.unsubscribe();
      clearInterval(poll);
    };
  }, [branchId, refreshBoard]);

  const queued = orders.filter((o) => o.status === "queued");
  const working = orders.filter((o) => o.status === "in_progress" || o.status === "qc_review");
  const ready = orders.filter((o) =>
    ["completed", "menunggu_pembayaran", "menunggu_diambil"].includes(o.status),
  );

  return (
    <div className="min-h-screen w-full bg-[#f5f7fb] text-slate-900 p-5 lg:p-8 flex flex-col gap-6">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-4 bg-white rounded-2xl border border-slate-200/90 shadow-sm px-6 py-4">
        <div className="flex items-center gap-4">
          <img
            src="/rb-logo-new.png"
            alt="RB AUTOLUXE"
            className="w-14 h-14 rounded-2xl object-contain bg-slate-50 border border-slate-200 p-1.5"
          />
          <div>
            <h1 className="text-2xl lg:text-3xl font-black tracking-tight text-slate-900">
              STATUS ANTREAN REAL-TIME — {branchName}
            </h1>
            <p className="text-sm font-medium text-slate-500">
              RB AUTOLUXE • Pantau progres pengerjaan kendaraan Anda secara langsung
            </p>
          </div>
        </div>

        <div className="flex items-center gap-6">
          <div className="text-right">
            <span className="text-xs uppercase tracking-widest font-semibold text-slate-400 block">
              Waktu Workshop (WIB)
            </span>
            <span className="text-3xl lg:text-4xl font-mono font-black text-blue-700 tabular-nums">
              {clock || "--:--:--"}
            </span>
          </div>
          {qrDataUrl && (
            <div className="flex items-center gap-4 bg-slate-50 border border-slate-200 px-4 py-3 rounded-2xl shadow-sm">
              <img
                src={qrDataUrl}
                alt="Scan QR Lacak"
                className="w-28 h-28 sm:w-32 sm:h-32 rounded-xl bg-white p-1.5 border border-slate-200 shadow-xs shrink-0"
              />
              <div className="text-xs sm:text-sm leading-snug max-w-[170px]">
                <p className="font-black text-slate-900 uppercase tracking-wide">
                  Lacak dari HP
                </p>
                <p className="text-slate-600 mt-1">
                  Scan QR untuk cek foto QC &amp; progres unit Anda secara langsung
                </p>
              </div>
            </div>
          )}
        </div>
      </header>

      {/* 3 Kolom Status */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 flex-1">
        {/* Kolom 1: Antre */}
        <section className="rounded-2xl bg-white border border-slate-200/90 shadow-sm p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3.5">
            <span className="flex items-center gap-2 text-lg font-extrabold text-amber-700">
              <Icon name="hourglass_top" className="text-[24px] text-amber-600" />
              ANTREAN MASUK
            </span>
            <span className="px-3 py-1 rounded-full bg-amber-50 border border-amber-200 text-amber-700 font-bold text-sm">
              {queued.length} Unit
            </span>
          </div>
          <div className="flex flex-col gap-3">
            {queued.length === 0 ? (
              <p className="text-slate-400 text-sm py-10 text-center font-medium">
                Belum ada antrean baru
              </p>
            ) : (
              queued.map((o) => (
                <div
                  key={o.id}
                  className="p-4 rounded-xl bg-amber-50/50 border border-amber-200/80 flex flex-col gap-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="px-2.5 py-1 rounded-lg bg-white border border-amber-300 font-mono font-black text-base text-amber-800 shadow-2xs">
                      {o.license_plate || o.order_number}
                    </span>
                    <span className="text-xs font-semibold text-slate-500">
                      {o.vehicle_size || ""}
                    </span>
                  </div>
                  <p className="text-lg font-bold text-slate-900 truncate">
                    {o.vehicle_model || "Kendaraan"}
                  </p>
                  <p className="text-sm font-medium text-slate-600 truncate">
                    {o.service_package || "-"}
                  </p>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Kolom 2: Sedang Dikerjakan & QC */}
        <section className="rounded-2xl bg-white border border-blue-200/90 shadow-sm p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3.5">
            <span className="flex items-center gap-2 text-lg font-extrabold text-blue-700">
              <Icon name="build" className="text-[24px] text-blue-600" />
              SEDANG DIKERJAKAN
            </span>
            <span className="px-3 py-1 rounded-full bg-blue-50 border border-blue-200 text-blue-700 font-bold text-sm">
              {working.length} Unit
            </span>
          </div>
          <div className="flex flex-col gap-3">
            {working.length === 0 ? (
              <p className="text-slate-400 text-sm py-10 text-center font-medium">
                Tidak ada unit aktif
              </p>
            ) : (
              working.map((o) => (
                <div
                  key={o.id}
                  className="p-4 rounded-xl bg-blue-50/50 border border-blue-200/80 flex flex-col gap-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="px-2.5 py-1 rounded-lg bg-white border border-blue-300 font-mono font-black text-base text-blue-800 shadow-2xs">
                      {o.license_plate || o.order_number}
                    </span>
                    <span className="px-3 py-1 rounded-full bg-blue-600 text-white text-xs font-extrabold shadow-2xs">
                      {currentStepLabel(o)}
                    </span>
                  </div>
                  <p className="text-lg font-bold text-slate-900 truncate">
                    {o.vehicle_model || "Kendaraan"}
                  </p>
                  <p className="text-sm font-medium text-blue-800/80 truncate">
                    {o.service_package || "-"}
                  </p>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Kolom 3: Siap Diambil */}
        <section className="rounded-2xl bg-white border border-emerald-200/90 shadow-sm p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3.5">
            <span className="flex items-center gap-2 text-lg font-extrabold text-emerald-700">
              <Icon name="verified" className="text-[24px] text-emerald-600" />
              SELESAI / SIAP DIAMBIL
            </span>
            <span className="px-3 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 font-bold text-sm">
              {ready.length} Unit
            </span>
          </div>
          <div className="flex flex-col gap-3">
            {ready.length === 0 ? (
              <p className="text-slate-400 text-sm py-10 text-center font-medium">
                Belum ada unit siap diambil
              </p>
            ) : (
              ready.map((o) => (
                <div
                  key={o.id}
                  className="p-4 rounded-xl bg-emerald-50/50 border border-emerald-200/80 flex flex-col gap-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="px-2.5 py-1 rounded-lg bg-white border border-emerald-300 font-mono font-black text-base text-emerald-800 shadow-2xs">
                      {o.license_plate || o.order_number}
                    </span>
                    <span className="px-3 py-1 rounded-full bg-emerald-600 text-white text-xs font-black shadow-2xs">
                      SIAP DIAMBIL
                    </span>
                  </div>
                  <p className="text-lg font-bold text-slate-900 truncate">
                    {o.vehicle_model || "Kendaraan"}
                  </p>
                  <p className="text-sm font-medium text-emerald-800/80 truncate">
                    {o.service_package || "-"}
                  </p>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
