"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { formatRupiah } from "@/lib/format";
import { PAYMENT_ICONS, PAYMENT_LABELS } from "@/lib/pos";
import { Icon } from "@/components/ui/icon";
import { Modal } from "@/components/ui/modal";
import { notifyOrderPaymentAction } from "@/app/actions/order-status";

export type PayableOrder = {
  id: string;
  order_number: string;
  license_plate?: string | null;
  vehicle_model?: string | null;
  service_package?: string | null;
  customer_name?: string | null;
  total_price: number;
  paid_amount?: number | null;
  payment_state?: string | null;
};

export function OrderPaymentModal({
  order,
  onClose,
  onSuccess,
}: {
  order: PayableOrder | null;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [payAmount, setPayAmount] = useState("");
  const [payMethod, setPayMethod] = useState<"cash" | "qris" | "bank_transfer">("cash");
  const [payType, setPayType] = useState<"pelunasan" | "dp">("pelunasan");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const total = Number(order?.total_price ?? 0);
  const paid = Number(order?.paid_amount ?? 0);
  const remaining = Math.max(0, total - paid);

  useEffect(() => {
    if (!order) return;
    const rem = Math.max(0, Number(order.total_price ?? 0) - Number(order.paid_amount ?? 0));
    setPayAmount(String(rem));
    setPayMethod("cash");
    setPayType("pelunasan");
    setError(null);
  }, [order]);

  if (!order) return null;

  async function handleSubmit() {
    if (!order) return;
    const amount = Number(payAmount.replace(/[^\d]/g, ""));
    if (!amount || amount <= 0) {
      setError("Masukkan nominal pembayaran yang valid.");
      return;
    }

    setLoading(true);
    setError(null);
    const supabase = createClient();
    const effectiveType =
      amount >= remaining
        ? paid > 0
          ? "pelunasan"
          : "full"
        : payType;

    const { error: rpcError } = await supabase.rpc("record_order_payment", {
      p_order_id: order.id,
      p_amount: amount,
      p_payment_method: payMethod,
      p_payment_type: effectiveType,
      p_note: null,
    });
    setLoading(false);

    if (rpcError) {
      setError(rpcError.message);
      return;
    }

    void notifyOrderPaymentAction(order.id, effectiveType, amount, payMethod);
    onSuccess();
    onClose();
  }

  return (
    <Modal open={true} onClose={onClose} title={`Pembayaran ${order.order_number}`}>
      <div className="p-4 flex flex-col gap-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <span className="font-caption text-caption font-mono text-primary font-semibold block">
              {order.order_number}
            </span>
            <h3 className="font-body-bold text-body-bold text-text-primary truncate">
              {order.vehicle_model || order.service_package || "Order POS"}
              {order.license_plate ? ` • ${order.license_plate}` : ""}
            </h3>
            {order.customer_name ? (
              <span className="font-caption text-caption text-text-muted">
                Pelanggan: {order.customer_name}
              </span>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup"
            className="w-9 h-9 rounded-xl bg-surface-container-low text-text-secondary flex items-center justify-center shrink-0"
          >
            <Icon name="close" className="text-[18px]" />
          </button>
        </div>

        <div className="rounded-xl bg-surface-variant border border-border-subtle p-3 flex flex-col gap-1.5">
          <div className="flex items-center justify-between font-caption text-caption text-text-secondary">
            <span>Total Tagihan</span>
            <span className="tabular-nums font-semibold">{formatRupiah(total)}</span>
          </div>
          {paid > 0 ? (
            <div className="flex items-center justify-between font-caption text-caption text-success-text">
              <span>Sudah Dibayar</span>
              <span className="tabular-nums font-semibold">-{formatRupiah(paid)}</span>
            </div>
          ) : null}
          <div className="h-px bg-border-subtle my-0.5" />
          <div className="flex items-center justify-between font-body-bold text-body-bold text-text-primary">
            <span>Sisa Tagihan</span>
            <span className="tabular-nums text-primary">{formatRupiah(remaining)}</span>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => {
              setPayType("pelunasan");
              setPayAmount(String(remaining));
            }}
            className={`h-10 rounded-[8px] border font-caption text-caption font-semibold transition-colors ${
              payType === "pelunasan"
                ? "bg-primary text-white border-primary"
                : "bg-surface text-text-secondary border-border-strong hover:bg-surface-variant"
            }`}
          >
            Lunasi Penuh
          </button>
          <button
            type="button"
            onClick={() => {
              setPayType("dp");
              setPayAmount("");
            }}
            className={`h-10 rounded-[8px] border font-caption text-caption font-semibold transition-colors ${
              payType === "dp"
                ? "bg-brand-50 text-primary border-primary"
                : "bg-surface text-text-secondary border-border-strong hover:bg-surface-variant"
            }`}
          >
            Bayar Sebagian / DP
          </button>
        </div>

        <div className="flex flex-col gap-1">
          <label className="font-caption text-caption text-text-secondary">
            Nominal Diterima
          </label>
          <div className="flex items-center h-11 rounded-[8px] border border-border-strong bg-surface px-3 focus-within:ring-2 focus-within:ring-accent">
            <span className="font-body-bold text-primary pr-2">Rp</span>
            <input
              type="text"
              inputMode="numeric"
              value={payAmount}
              onChange={(e) => setPayAmount(e.target.value.replace(/\D/g, ""))}
              placeholder="0"
              className="w-full h-full bg-transparent font-headline-2 text-headline-2 text-text-primary tabular-nums focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="font-caption text-caption text-text-secondary">
            Metode Pembayaran
          </span>
          <div className="grid grid-cols-3 gap-2">
            {(["cash", "qris", "bank_transfer"] as const).map((method) => (
              <button
                key={method}
                type="button"
                onClick={() => setPayMethod(method)}
                className={`py-2.5 min-h-[44px] rounded-[8px] border flex flex-col items-center gap-1 transition-colors ${
                  payMethod === method
                    ? "bg-primary text-white border-primary"
                    : "bg-surface text-text-secondary border-border-strong hover:bg-surface-variant"
                }`}
              >
                <Icon name={PAYMENT_ICONS[method]} className="text-[18px]" />
                <span className="font-micro-badge text-micro-badge">
                  {PAYMENT_LABELS[method]}
                </span>
              </button>
            ))}
          </div>
        </div>

        {error ? (
          <p className="rounded-[8px] bg-danger-surface border border-red-200 p-2.5 font-caption text-caption text-danger-text">
            {error}
          </p>
        ) : null}

        <button
          type="button"
          disabled={loading}
          onClick={handleSubmit}
          className="h-11 rounded-[8px] primary-gradient text-white font-body-bold text-body-bold flex items-center justify-center gap-2 disabled:opacity-60"
        >
          <Icon name={loading ? "hourglass_top" : "check_circle"} className="text-[18px]" />
          {loading ? "Menyimpan..." : "Simpan Pembayaran"}
        </button>
      </div>
    </Modal>
  );
}
