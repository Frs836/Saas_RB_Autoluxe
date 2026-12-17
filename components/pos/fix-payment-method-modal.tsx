"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { PAYMENT_ICONS, PAYMENT_LABELS } from "@/lib/pos";
import { Icon } from "@/components/ui/icon";
import { Modal } from "@/components/ui/modal";

export type PaymentFixOrder = {
  id: string;
  order_number: string;
  payment_method?: string | null;
  paymentId?: string | null;
  paymentLabel?: string | null;
};

export function FixPaymentMethodModal({
  order,
  onClose,
  onSuccess,
}: {
  order: PaymentFixOrder | null;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [newMethod, setNewMethod] = useState<"cash" | "qris" | "bank_transfer">("cash");
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!order) return;
    const cur = order.payment_method;
    if (cur === "cash" || cur === "qris" || cur === "bank_transfer") {
      setNewMethod(cur);
    } else {
      setNewMethod("cash");
    }
    setReason("");
    setError(null);
  }, [order]);

  if (!order) return null;

  async function handleSubmit() {
    if (!order) return;
    if (reason.trim().length < 3) {
      setError("Alasan koreksi wajib diisi (minimal 3 karakter).");
      return;
    }
    setLoading(true);
    setError(null);
    const supabase = createClient();
    const { error: rpcErr } = await (supabase as any).rpc("update_order_payment_method", {
      p_order_id: order.id,
      p_new_method: newMethod,
      p_reason: reason.trim(),
      p_order_payment_id: order.paymentId ?? null,
    });
    setLoading(false);
    if (rpcErr) {
      setError(rpcErr.message);
      return;
    }
    onSuccess();
    onClose();
  }

  return (
    <Modal open={true} onClose={onClose} title={`Koreksi Metode Bayar ${order.order_number}`}>
      <div className="p-4 flex flex-col gap-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <span className="font-caption text-caption font-mono text-primary font-semibold block">
              {order.order_number}
            </span>
            <h3 className="font-body-bold text-body-bold text-text-primary">
              Ubah Metode Pembayaran
            </h3>
            {order.paymentLabel ? (
              <p className="font-caption text-[11px] text-brand-700 font-semibold">
                Transaksi: {order.paymentLabel}
              </p>
            ) : null}
            <p className="font-caption text-caption text-text-muted">
              Saat ini: {PAYMENT_LABELS[order.payment_method ?? ""] ?? (order.payment_method || "-")}
            </p>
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

        <div className="grid grid-cols-3 gap-2">
          {(["cash", "qris", "bank_transfer"] as const).map((method) => (
            <button
              key={method}
              type="button"
              onClick={() => setNewMethod(method)}
              className={`py-2.5 min-h-[44px] rounded-[8px] border flex flex-col items-center gap-1 transition-colors ${
                newMethod === method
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

        <label className="flex flex-col gap-1">
          <span className="font-caption text-caption text-text-secondary">
            Alasan Koreksi <span className="text-danger-text">*</span>
          </span>
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Contoh: Salah klik QRIS, pelanggan bayar Tunai"
            className="h-10 px-3 rounded-[8px] border border-border-strong bg-surface font-body text-body text-text-primary outline-none"
          />
        </label>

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
          {loading ? "Menyimpan..." : "Simpan Metode Baru"}
        </button>
      </div>
    </Modal>
  );
}
