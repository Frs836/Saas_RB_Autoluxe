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
    <div className="min-h-screen w-full bg-slate-950 text-white p-5 lg:p-8 flex flex-col gap-6">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
        <div className="flex items-center gap-4">
          <img
            src="/rb-logo-new.png"
            alt="RB AUTOLUXE"
            className="w-12 h-12 rounded-xl object-contain bg-white p-1"
          />
          <div>
            <h1 className="text-2xl lg:text-3xl font-black tracking-tight text-white">
              STATUS ANTREAN REAL-TIME — {branchName}
            </h1>
            <p className="text-sm text-slate-400">
              RB AUTOLUXE • Pantau progres pengerjaan kendaraan Anda secara langsung
            </p>
          </div>
        </div>

        <div className="flex items-center gap-5">
          <div className="text-right">
            <span className="text-xs uppercase tracking-wider text-slate-400 block">
              Waktu Workshop (WIB)
            </span>
            <span className="text-2xl lg:text-3xl font-mono font-bold text-sky-400 tabular-nums">
              {clock || "--:--:--"}
            </span>
          </div>
          {qrDataUrl && (
            <div className="flex items-center gap-3 bg-white text-slate-900 px-3 py-2 rounded-xl shadow-lg">
              <img src={qrDataUrl} alt="Scan QR Lacak" className="w-16 h-16" />
              <div className="text-xs leading-tight max-w-[140px]">
                <p className="font-black text-slate-900 uppercase">Lacak dari HP</p>
                <p className="text-slate-600 mt-0.5">
                  Scan QR untuk cek foto QC &amp; progres unit Anda
                </p>
              </div>
            </div>
          )}
        </div>
      </header>

      {/* 3 Kolom Status */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 flex-1">
        {/* Kolom 1: Antre */}
        <section className="rounded-2xl bg-slate-900/90 border border-slate-800 p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <span className="flex items-center gap-2 text-lg font-extrabold text-amber-400">
              <Icon name="hourglass_top" className="text-[24px]" />
              ANTREAN MASUK
            </span>
            <span className="px-3 py-0.5 rounded-full bg-amber-500/20 text-amber-300 font-bold text-sm">
              {queued.length} Unit
            </span>
          </div>
          <div className="flex flex-col gap-3">
            {queued.length === 0 ? (
              <p className="text-slate-500 text-sm py-8 text-center">Belum ada antrean baru</p>
            ) : (
              queued.map((o) => (
                <div
                  key={o.id}
                  className="p-4 rounded-xl bg-slate-800/80 border border-slate-700/80 flex flex-col gap-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="px-2.5 py-1 rounded-lg bg-amber-500/20 border border-amber-400/40 font-mono font-black text-base text-amber-300">
                      {o.license_plate || o.order_number}
                    </span>
                    <span className="text-xs font-semibold text-slate-400">
                      {o.vehicle_size || ""}
                    </span>
                  </div>
                  <p className="text-lg font-bold text-white truncate">
                    {o.vehicle_model || "Kendaraan"}
                  </p>
                  <p className="text-sm text-sky-300 truncate">{o.service_package || "-"}</p>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Kolom 2: Sedang Dikerjakan & QC */}
        <section className="rounded-2xl bg-slate-900/90 border border-sky-500/30 p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <span className="flex items-center gap-2 text-lg font-extrabold text-sky-400">
              <Icon name="build" className="text-[24px]" />
              SEDANG DIKERJAKAN
            </span>
            <span className="px-3 py-0.5 rounded-full bg-sky-500/20 text-sky-300 font-bold text-sm">
              {working.length} Unit
            </span>
          </div>
          <div className="flex flex-col gap-3">
            {working.length === 0 ? (
              <p className="text-slate-500 text-sm py-8 text-center">Tidak ada unit aktif</p>
            ) : (
              working.map((o) => (
                <div
                  key={o.id}
                  className="p-4 rounded-xl bg-sky-950/50 border border-sky-500/40 flex flex-col gap-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="px-2.5 py-1 rounded-lg bg-sky-500/20 border border-sky-400/50 font-mono font-black text-base text-sky-200">
                      {o.license_plate || o.order_number}
                    </span>
                    <span className="px-2.5 py-1 rounded-full bg-sky-500 text-white text-xs font-extrabold">
                      {currentStepLabel(o)}
                    </span>
                  </div>
                  <p className="text-lg font-bold text-white truncate">
                    {o.vehicle_model || "Kendaraan"}
                  </p>
                  <p className="text-sm text-sky-200 truncate">{o.service_package || "-"}</p>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Kolom 3: Siap Diambil */}
        <section className="rounded-2xl bg-slate-900/90 border border-emerald-500/40 p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <span className="flex items-center gap-2 text-lg font-extrabold text-emerald-400">
              <Icon name="verified" className="text-[24px]" />
              SELESAI / SIAP DIAMBIL
            </span>
            <span className="px-3 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 font-bold text-sm">
              {ready.length} Unit
            </span>
          </div>
          <div className="flex flex-col gap-3">
            {ready.length === 0 ? (
              <p className="text-slate-500 text-sm py-8 text-center">Belum ada unit siap diambil</p>
            ) : (
              ready.map((o) => (
                <div
                  key={o.id}
                  className="p-4 rounded-xl bg-emerald-950/50 border border-emerald-500/50 flex flex-col gap-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="px-2.5 py-1 rounded-lg bg-emerald-500/20 border border-emerald-400/50 font-mono font-black text-base text-emerald-200">
                      {o.license_plate || o.order_number}
                    </span>
                    <span className="px-2.5 py-1 rounded-full bg-emerald-500 text-slate-950 text-xs font-black">
                      SIAP DIAMBIL
                    </span>
                  </div>
                  <p className="text-lg font-bold text-white truncate">
                    {o.vehicle_model || "Kendaraan"}
                  </p>
                  <p className="text-sm text-emerald-200 truncate">{o.service_package || "-"}</p>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
