"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, type ChangeEvent } from "react";
import { createPosOrder } from "@/app/actions/pos";
import { createClient } from "@/lib/supabase/client";
import { formatRupiah, formatTimeWib } from "@/lib/format";
import { ThermalPrintButton } from "@/components/pos/thermal-print-button";
import { OrderPaymentModal, type PayableOrder } from "@/components/pos/order-payment-modal";
import { Modal } from "@/components/ui/modal";
import type { ThermalReceipt } from "@/lib/thermal";
import {
  CATEGORY_ICONS,
  CATEGORY_LABELS,
  MOBIL_SIZES,
  MOTOR_SIZES,
  PAYMENT_ICONS,
  PAYMENT_LABELS,
  buildReceiptText,
  isAvailableForSize,
  isValidWaNumber,
  priceForSize,
  publicTrackingUrl,
  sizeLabel,
  whatsappLink,
  type PosService,
  type VehicleSize,
} from "@/lib/pos";
import type { Role } from "@/lib/rbac";
import { Icon } from "@/components/ui/icon";
import { useSingleFlight } from "@/lib/use-single-flight";

type CartLine = {
  lineKey: string;
  serviceId: string;
  vehicleSize: VehicleSize;
  qty: number;
  unitNote?: string;
  customPrice?: number;
  discountNote?: string;
};

const ALL_VEHICLE_SIZES: VehicleSize[] = [
  "S",
  "M",
  "L",
  "XL",
  "Motor S",
  "Motor M",
  "Motor L",
  "Motor XL",
];

function makeLineKey(serviceId: string, vehicleSize: VehicleSize, unitNote?: string): string {
  const cleanNote = (unitNote ?? "").trim().toLowerCase();
  return cleanNote ? `${serviceId}::${vehicleSize}::${cleanNote}` : `${serviceId}::${vehicleSize}`;
}

function priceRangeLabel(service: PosService): string {
  const prices = ALL_VEHICLE_SIZES.map((sz) => priceForSize(service, sz)).filter((p) => p > 0);
  if (prices.length === 0) return "Rp 0";
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  if (min === max) return formatRupiah(min);
  return `Mulai ${formatRupiah(min)}`;
}

type CustomCartLine = {
  tempId: string;
  name: string;
  price: number;
  qty: number;
  note?: string;
};

type TeamOption = { id: string; full_name: string; busy?: boolean };

/*
 * Kesalahan validasi checkout diikat ke field-nya. Sebelumnya hanya ada satu
 * string error yang dicetak di bawah "Rincian Pesanan", jauh dari input yang
 * bermasalah dan tidak hilang setelah field diperbaiki.
 */
type FieldProblem = { field: string; message: string };

type PaymentState = "paid" | "unpaid" | "dp";

export type UnpaidOrderRow = PayableOrder & {
  status: string;
  created_at: string;
};

type Props = {
  services: PosService[];
  teamOptions: TeamOption[];
  unpaidOrders?: UnpaidOrderRow[];
  branchName: string;
  /** Nomor WA untuk saran & keluhan di struk thermal, format "628xxx". */
  complaintWa?: string | null;
  canCreate: boolean;
  hasOpenShift: boolean;
  canOpenShift: boolean;
  role: Role;
  roleLabel: string;
};

type OrderResult = {
  orderId: string;
  orderNumber: string;
  trackingToken: string;
  total: number;
  paymentState: PaymentState;
  startedImmediately: boolean;
  waHref: string | null;
  receipt: string;
  thermal: ThermalReceipt;
};

export function PosConsole({
  services,
  teamOptions,
  unpaidOrders = [],
  branchName,
  complaintWa,
  canCreate,
  hasOpenShift,
  canOpenShift,
  role,
  roleLabel,
}: Props) {
  const isEmployee = role === "karyawan";
  const router = useRouter();
  const [posTab, setPosTab] = useState<"order" | "unpaid">("order");
  const [unpaidSearch, setUnpaidSearch] = useState("");
  const [payingOrder, setPayingOrder] = useState<PayableOrder | null>(null);
  const [step, setStep] = useState<"catalog" | "checkout" | "done">("catalog");
  const [search, setSearch] = useState("");
  const [activeCategory, setActiveCategory] = useState<string>("all");
  const [cart, setCart] = useState<CartLine[]>([]);
  const [variantService, setVariantService] = useState<PosService | null>(null);
  const [variantSize, setVariantSize] = useState<VehicleSize>("M");
  const [variantQty, setVariantQty] = useState(1);
  const [variantNote, setVariantNote] = useState("");
  const [showVehicleDetails, setShowVehicleDetails] = useState(false);
  const [customCart, setCustomCart] = useState<CustomCartLine[]>([]);
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [customName, setCustomName] = useState("");
  const [customPriceInput, setCustomPriceInput] = useState("");
  const [customQtyInput, setCustomQtyInput] = useState("1");
  const [customNote, setCustomNote] = useState("");

  const [licensePlate, setLicensePlate] = useState("");
  const [vehicleModel, setVehicleModel] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("cash");
  const [paymentState, setPaymentState] = useState<PaymentState>("paid");
  const [dpAmount, setDpAmount] = useState("");  // nominal DP jika paymentState = "dp"
  const [startWork, setStartWork] = useState(false);
  const [selectedTeam, setSelectedTeam] = useState<string[]>([]);

  const [submitting, setSubmitting] = useState(false);
  const kirimSekali = useSingleFlight();
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<FieldProblem | null>(null);
  const [result, setResult] = useState<OrderResult | null>(null);

  const serviceById = useMemo(
    () => new Map(services.map((s) => [s.id, s])),
    [services],
  );

  const resolved = useMemo(
    () =>
      cart.flatMap((line) => {
        const service = serviceById.get(line.serviceId);
        if (!service) return [];
        const catalogPrice = priceForSize(service, line.vehicleSize);
        if (catalogPrice <= 0) return [];
        // Pakai custom price jika ada, otherwise harga katalog sesuai ukuran item
        const price = line.customPrice !== undefined ? line.customPrice : catalogPrice;
        return [{
          lineKey: line.lineKey,
          serviceId: line.serviceId,
          vehicleSize: line.vehicleSize,
          qty: line.qty,
          unitNote: line.unitNote,
          service,
          price,
          catalogPrice,
          customPrice: line.customPrice,
          discountNote: line.discountNote,
        }];
      }),
    [cart, serviceById],
  );

  const hasCoatingInCart = resolved.some((l) => l.service.category === "coating");
  const filteredUnpaid = useMemo(() => {
    const q = unpaidSearch.trim().toLowerCase();
    if (!q) return unpaidOrders;
    return unpaidOrders.filter(
      (o) =>
        (o.order_number ?? "").toLowerCase().includes(q) ||
        (o.license_plate ?? "").toLowerCase().includes(q) ||
        (o.vehicle_model ?? "").toLowerCase().includes(q) ||
        (o.customer_name ?? "").toLowerCase().includes(q) ||
        (o.service_package ?? "").toLowerCase().includes(q),
    );
  }, [unpaidOrders, unpaidSearch]);

  const servicesTotal = resolved.reduce((sum, line) => sum + line.price * line.qty, 0);
  const customTotal = customCart.reduce((sum, line) => sum + line.price * line.qty, 0);
  const total = servicesTotal + customTotal;
  const itemCount =
    resolved.reduce((sum, line) => sum + line.qty, 0) +
    customCart.reduce((sum, line) => sum + line.qty, 0);

  // paymentState bisa: "paid" | "unpaid" | "dp"
  // Untuk DP, order dibuat sebagai unpaid lalu langsung catat DP payment
  const effectivePaymentState: PaymentState = paymentState === "dp" ? "unpaid" : paymentState;
  const dpAmountNum = paymentState === "dp" ? Number(dpAmount.replace(/\D/g, "")) : 0;

  const availableServices = useMemo(
    () =>
      services.filter((s) =>
        ALL_VEHICLE_SIZES.some((sz) => isAvailableForSize(s, sz)),
      ),
    [services],
  );
  const mainServices = availableServices.filter((s) => !s.is_addon);
  const addonServices = availableServices.filter((s) => s.is_addon);
  const categories = Array.from(new Set(mainServices.map((s) => s.category)));
  const query = search.trim().toLowerCase();
  const filteredMain = mainServices.filter(
    (s) =>
      (activeCategory === "all" || s.category === activeCategory) &&
      (query === "" || s.name.toLowerCase().includes(query)),
  );
  const filteredAddon = addonServices.filter(
    (s) => query === "" || s.name.toLowerCase().includes(query),
  );

  function totalQtyForService(serviceId: string): number {
    return cart
      .filter((l) => l.serviceId === serviceId)
      .reduce((sum, l) => sum + l.qty, 0);
  }

  function addToCart(id: string, vs: VehicleSize, qtyToAdd = 1, unitNote?: string) {
    const cleanNote = unitNote?.trim() || undefined;
    const key = makeLineKey(id, vs, cleanNote);
    setCart((prev) => {
      const existing = prev.find((l) => l.lineKey === key);
      if (existing) {
        return prev.map((l) =>
          l.lineKey === key ? { ...l, qty: l.qty + qtyToAdd } : l,
        );
      }
      return [...prev, { lineKey: key, serviceId: id, vehicleSize: vs, qty: qtyToAdd, unitNote: cleanNote }];
    });
  }

  function changeLineQty(lineKey: string, delta: number) {
    setCart((prev) =>
      prev
        .map((l) =>
          l.lineKey === lineKey ? { ...l, qty: Math.max(0, l.qty + delta) } : l,
        )
        .filter((l) => l.qty > 0),
    );
  }

  function handleServiceCardClick(service: PosService) {
    const validSizes = ALL_VEHICLE_SIZES.filter((sz) => isAvailableForSize(service, sz));
    if (validSizes.length === 0) return;
    if (validSizes.length === 1) {
      addToCart(service.id, validSizes[0], 1);
      return;
    }
    setVariantService(service);
    setVariantSize(validSizes[0]);
    setVariantQty(1);
    setVariantNote("");
  }

  function toggleMember(id: string) {
    const member = teamOptions.find((m) => m.id === id);
    if (member?.busy && !selectedTeam.includes(id)) return;
    const next = selectedTeam.includes(id)
      ? selectedTeam.filter((x) => x !== id)
      : [...selectedTeam, id];
    setSelectedTeam(next);
    // Tanpa teknisi tidak ada yang bisa langsung mengerjakan order, jadi opsi
    // itu ikut dimatikan agar tidak tertinggal dalam keadaan menyala.
    if (next.length === 0) setStartWork(false);
  }

  function addCustomItem() {
    const trimmedName = customName.trim();
    const numericPrice = Number(customPriceInput.replace(/\D/g, ""));
    const numericQty = Math.max(1, Number(customQtyInput.replace(/\D/g, "")) || 1);
    if (!trimmedName || isNaN(numericPrice) || numericPrice < 0) return;

    setCustomCart((prev) => [
      ...prev,
      {
        tempId: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name: trimmedName,
        price: numericPrice,
        qty: numericQty,
        note: customNote.trim() || undefined,
      },
    ]);
    setCustomName("");
    setCustomPriceInput("");
    setCustomQtyInput("1");
    setCustomNote("");
    setShowCustomForm(false);
  }

  function changeCustomQty(tempId: string, delta: number) {
    setCustomCart((prev) =>
      prev
        .map((c) => (c.tempId === tempId ? { ...c, qty: c.qty + delta } : c))
        .filter((c) => c.qty > 0),
    );
  }

  function resetOrder() {
    setCart([]);
    setCustomCart([]);
    setLicensePlate("");
    setVehicleModel("");
    setCustomerName("");
    setCustomerPhone("");
    setPaymentMethod("cash");
    setPaymentState("paid");
    setDpAmount("");
    setStartWork(false);
    setSelectedTeam([]);
    setResult(null);
    setError(null);
    setStep("catalog");
  }

  function validate(): FieldProblem | null {
    if (!hasOpenShift)
      return {
        field: "cart",
        message: "Shift kasir cabang ini belum dibuka. Buka kasir shift terlebih dahulu sebelum membuat order.",
      };
    if (resolved.length === 0 && customCart.length === 0)
      return { field: "cart", message: "Belum ada layanan atau produk yang dipilih." };
    // Plat & model kendaraan opsional untuk order cuci / multi-unit
    if (customerPhone.trim() !== "" && !isValidWaNumber(customerPhone))
      return {
        field: "customerPhone",
        message: "Nomor WhatsApp tidak valid. Contoh yang benar: 08123456789.",
      };
    return null;
  }

  // Setiap pengetikan menghapus penanda salah pada field itu, sehingga pesan
  // tidak tertinggal setelah pengguna memperbaiki isian.
  const ubahTeks =
    (field: string, setter: (value: string) => void) =>
    (e: ChangeEvent<HTMLInputElement>) => {
      setter(e.target.value);
      setFieldError((prev) => (prev?.field === field ? null : prev));
    };

  async function submitOrder() {
    const problem = validate();
    if (problem) {
      // Masalah keranjang tidak punya input di layar ini, jadi tetap dicetak
      // sebagai banner. Sisanya tampil tepat di bawah field yang bermasalah.
      if (problem.field === "cart") {
        setError(problem.message);
      } else {
        setFieldError(problem);
        setError(null);
      }
      return;
    }
    setFieldError(null);
    setError(null);
    // Validasi DP: jumlah DP wajib diisi dan < total
    if (paymentState === "dp") {
      if (dpAmountNum <= 0) {
        setError("Masukkan jumlah DP yang valid.");
        return;
      }
      if (dpAmountNum >= total) {
        setError("Jumlah DP tidak boleh melebihi atau sama dengan total. Gunakan 'Bayar Sekarang' jika sudah lunas.");
        return;
      }
    }
    // Pengerjaan wajib punya orang yang mengerjakan. Server juga menolaknya,
    // tetapi pesan di sini muncul sebelum order dibuat sehingga kasir tidak
    // perlu menebak kenapa penyimpanan gagal.
    if (startWork && selectedTeam.length === 0) {
      setError(
        "Pilih minimal satu teknisi sebelum memulai pengerjaan, atau matikan opsi Kerjakan Sekarang.",
      );
      return;
    }
    if (!kirimSekali.mulai()) return;
    setSubmitting(true);
    try {
      // service_id, name, dan price dikirim bersama karena server belum
      // semuanya memakai harga dari katalog: server lama memakai name dan
      // price, server baru mengabaikannya dan menghitung sendiri dari
      // service_id. Setelah migrasi 0022 terpasang, name dan price di sini
      // bisa dihapus.
      const items = [
        ...resolved.map((line) => ({
          service_id: line.serviceId,
          is_custom: false,
          name: `${line.service.name} (${line.vehicleSize})`,
          price: line.price,
          qty: line.qty,
          vehicle_size: line.vehicleSize,
          ...(line.unitNote ? { note: line.unitNote } : {}),
          ...(line.customPrice !== undefined ? { custom_price: line.customPrice } : {}),
          ...(line.discountNote ? { discount_note: line.discountNote } : {}),
        })),
        ...customCart.map((c) => ({
          service_id: null,
          is_custom: true,
          name: c.name,
          price: c.price,
          qty: c.qty,
          ...(c.note ? { note: c.note } : {}),
        })),
      ];
      const primaryOrderSize: VehicleSize = resolved[0]?.vehicleSize ?? "M";
      const mainNames = resolved
        .filter((l) => !l.service.is_addon)
        .map((l) => l.service.name);
      const servicePackage =
        (mainNames.length > 0
          ? mainNames
          : resolved.length > 0
            ? resolved.map((l) => l.service.name)
            : customCart.map((c) => c.name))
          .join(", ")
          .trim() || "Layanan POS";

      /*
       * Paket layanan adalah gabungan semua nama yang dipilih kasir. Kolomnya
       * dulu varchar(150), padahal satu nama layanan bisa 39 karakter, jadi
       * empat layanan sudah melewati batas dan checkout gagal dengan pesan
       * trigger yang tidak menjelaskan apa pun. Kolomnya sekarang 500
       * karakter, dan batas ini hanya mencegah kasus yang tidak wajar agar
       * pesannya bisa ditulis dalam bahasa manusia.
       */
      if (servicePackage.length > 500) {
        setSubmitting(false);
        setError(
          `Daftar layanan yang dipilih terlalu panjang (${servicePackage.length} karakter, batas 500). Kurangi jumlah layanan atau pendekan nama layanannya.`,
        );
        return;
      }

      const result = await createPosOrder({
        p_license_plate: licensePlate.trim().toUpperCase(),
        p_vehicle_model: vehicleModel.trim(),
        p_vehicle_size: primaryOrderSize,
        p_customer_name: customerName.trim(),
        p_customer_phone: customerPhone.trim(),
        p_service_package: servicePackage,
        p_items: items,
        p_payment_method: paymentState === "unpaid" ? null : (paymentMethod as "cash" | "qris" | "bank_transfer"),
        p_payment_state: effectivePaymentState,
        p_start_work: startWork,
        p_team_ids: selectedTeam,
      });
      if (!result.ok) throw new Error(result.message);

      const order = result.data;
      if (!order.order_number) {
        throw new Error("Order tidak dapat dibuat.");
      }

      // Jika mode DP, langsung catat DP payment setelah order terbuat
      if (paymentState === "dp" && dpAmountNum > 0) {
        const supabase = createClient();
        const { error: dpErr } = await supabase.rpc("record_order_payment", {
          p_order_id: order.id as string,
          p_amount: dpAmountNum,
          p_payment_method: paymentMethod as "cash" | "qris" | "bank_transfer",
          p_payment_type: "dp",
          p_note: `DP saat checkout`,
        });
        if (dpErr) throw new Error(`Order dibuat, tapi DP gagal dicatat: ${dpErr.message}`);
      }

      const recordedState: PaymentState =
        paymentState === "dp" ? "dp"
        : (order.payment_state as PaymentState | null) ?? effectivePaymentState;

      const displayModel = vehicleModel.trim() || (resolved.length > 1 ? "Multi-Unit" : "Kendaraan");
      const displayPlate = licensePlate.trim().toUpperCase() || "-";

      const receipt = buildReceiptText({
        orderNumber: order.order_number as string,
        branchName,
        vehicleModel: displayModel,
        licensePlate: displayPlate,
        size: sizeLabel(primaryOrderSize),
        customerName: customerName.trim(),
        items: [
          ...resolved.map((l) => ({
            name: `${l.service.name} (${l.vehicleSize})${l.unitNote ? ` - ${l.unitNote}` : ""}`,
            qty: l.qty,
            price: l.price,
          })),
          ...customCart.map((c) => ({
            name: `${c.name} (Add-on)`,
            qty: c.qty,
            price: c.price,
          })),
        ],
        total: Number(order.total_price ?? total),
        paymentMethod: paymentState === "unpaid" ? "Bayar Nanti" : (PAYMENT_LABELS[paymentMethod] ?? paymentMethod),
        trackingToken: order.tracking_token as string,
      });

      setResult({
        orderId: order.id as string,
        orderNumber: order.order_number as string,
        trackingToken: order.tracking_token as string,
        total: Number(order.total_price ?? total),
        paymentState: recordedState,
        startedImmediately: startWork,
        receipt,
        thermal: {
          branchName,
          orderNumber: order.order_number as string,
          vehicleModel: displayModel,
          licensePlate: displayPlate,
          customerName: customerName.trim(),
          items: [
            ...resolved.map((l) => ({
              name: `${l.service.name} (${l.vehicleSize})`,
              quantity: l.qty,
              total: l.price * l.qty,
            })),
            ...customCart.map((c) => ({
              name: `${c.name} (Add-on)`,
              quantity: c.qty,
              total: c.price * c.qty,
            })),
          ],
          total: Number(order.total_price ?? total),
          paymentMethod: paymentState === "unpaid" ? "Bayar Nanti" : (PAYMENT_LABELS[paymentMethod] ?? paymentMethod),
          paid: recordedState === "paid",
          trackingUrl: publicTrackingUrl(order.tracking_token as string),
          complaintWa: complaintWa ?? null,
        },
        waHref:
          customerPhone.trim() === ""
            ? null
            : whatsappLink(customerPhone.trim(), receipt),
      });
      setStep("done");
      // Antrean order perlu disegarkan setelah order dibuat. Tanpa ini, kartu
      // "Lihat Antrean Order" membuka daftar yang belum memuat order yang baru
      // saja dibuat, dan kasir mengira order-nya hilang.
      router.refresh();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Terjadi kesalahan, coba lagi.",
      );
    } finally {
      kirimSekali.selesai();
      setSubmitting(false);
    }
  }

  if (!canCreate) {
    return (
      <div className="px-gutter py-6">
        <div className="clay-card p-6 flex flex-col items-center text-center gap-3">
          <div className="w-14 h-14 rounded-2xl bg-warning-surface flex items-center justify-center">
            <Icon name="lock" className="text-warning-text text-[28px]" />
          </div>
          <h2 className="font-headline-2 text-headline-2 text-text-primary">
            Akses Terbatas
          </h2>
          <p className="font-body text-body text-text-secondary">
            Peran Anda saat ini adalah <b>{roleLabel}</b>. Pembuatan order POS
            hanya dapat dilakukan oleh Owner, Admin Kasir, atau Maintainer.
          </p>
          <Link
            href="/pos/orders"
            className="mt-1 px-5 py-3 rounded-xl bg-primary text-white font-body-bold text-body-bold transition-transform"
          >
            Lihat Antrean Order
          </Link>
        </div>
      </div>
    );
  }

  if (step === "done" && result) {
    return (
      <div className="px-gutter py-6 pb-nav">
        <div className="clay-card p-6 flex flex-col items-center text-center gap-3">
          <div className="w-16 h-16 rounded-full bg-success-surface flex items-center justify-center">
            <Icon name="check_circle" className="text-success-text text-[34px]" />
          </div>
          <h2 className="font-headline-2 text-headline-2 text-text-primary">
            Order Berhasil Dibuat
          </h2>
          <p className="font-body text-body text-text-secondary">
            Order tercatat pada sistem dan siap dikerjakan.
          </p>
          <div className="w-full mt-1 p-4 rounded-2xl bg-surface-container-low text-left flex flex-col gap-1">
            <span className="font-caption text-caption text-text-muted">
              Nomor Order
            </span>
            <span className="font-body-bold text-body-bold text-text-primary">
              {result.orderNumber}
            </span>
            <span className="font-caption text-caption text-text-muted mt-2">
              Kode Lacak
            </span>
            <span className="font-body-bold text-body-bold text-text-primary">
              {result.trackingToken}
            </span>
            <span className="font-caption text-caption text-text-muted mt-2">
              Total
            </span>
            <span className="font-headline-2 text-headline-2 text-primary">
              {formatRupiah(result.total)}
            </span>
            <span className="font-caption text-caption text-text-muted mt-2">
              Status Pembayaran
            </span>
            <span className="font-body-bold text-body-bold text-text-primary">
              {result.paymentState === "paid"
                ? "Sudah Dibayar (Lunas)"
                : result.paymentState === "dp"
                ? "DP Diterima (Sebagian)"
                : "Belum Dibayar (Bayar Nanti)"}
            </span>
            {isEmployee && result.paymentState === "paid" ? (
              <div className="mt-3 p-3 rounded-xl bg-warning-surface text-warning-text font-caption text-caption flex items-start gap-2">
                <Icon name="savings" className="text-[18px] shrink-0" />
                <span>
                  Rp {formatRupiah(result.total)} tercatat sebagai kas titipan
                  atas nama Anda. Serahkan ke Admin Kasir saat shift dibuka.
                </span>
              </div>
            ) : result.paymentState === "dp" ? (
              <div className="mt-3 p-3 rounded-xl bg-info-surface text-info-text font-caption text-caption flex items-start gap-2">
                <Icon name="payments" className="text-[18px] shrink-0" />
                <span>
                  DP telah berhasil dicatat. Sisa tagihan dapat dilunasi nanti via menu{" "}
                  <b>Kas &rsaquo; Bayar Nanti</b>.
                </span>
              </div>
            ) : result.paymentState === "unpaid" ? (
              <div className="mt-3 p-3 rounded-xl bg-warning-surface text-warning-text font-caption text-caption flex items-start gap-2">
                <Icon name="hourglass_empty" className="text-[18px] shrink-0" />
                <span>
                  Tagihan belum lunas. Pelunasan bisa langsung dilakukan di tab{" "}
                  <b>Tagihan POS</b> atau di kartu <b>Antrean Order</b>.
                </span>
              </div>
            ) : null}
            {result.startedImmediately ? (
              <div className="mt-2 p-3 rounded-xl bg-success-surface text-success-text font-caption text-caption flex items-start gap-2">
                <Icon name="engineering" className="text-[18px] shrink-0" />
                <span>Order sudah berstatus &ldquo;Sedang Dikerjakan&rdquo;.</span>
              </div>
            ) : null}
          </div>
        </div>

        <div className="mt-4 flex flex-col gap-3">
          {result.waHref ? (
            <a
              href={result.waHref}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full py-4 lg:py-2.5 rounded-2xl lg:rounded-xl bg-whatsapp text-white font-body-bold text-body-bold flex items-center justify-center gap-2 transition-transform shadow-[0_8px_20px_-6px_rgba(37,211,102,0.6)]"
            >
              <Icon name="chat" className="text-[22px]" />
              Kirim Nota ke WhatsApp Pelanggan
            </a>
          ) : null}

          {/* Kontrol cetak thermal adalah salah satu dari tiga aksi utama
              setelah transaksi, dan kasir baru tidak akan menemukannya di
              balik elemen yang tertutup. */}
          {!isEmployee ? (
            <div className="rounded-2xl bg-surface-container-low p-3 flex flex-col gap-2">
              <span className="font-caption text-caption text-text-secondary flex items-center gap-1.5">
                <Icon name="print" className="text-[18px]" />
                Cetak struk ke printer thermal
              </span>
              <ThermalPrintButton receipt={result.thermal} />
            </div>
          ) : null}
          <Link
            href={`/invoice/${result.orderId}`}
            className="w-full py-4 lg:py-2.5 rounded-2xl lg:rounded-xl bg-brand-700 hover:bg-brand-800 text-white font-body-bold text-body-bold flex items-center justify-center gap-2 transition-colors shadow-sm"
          >
            <Icon name="description" className="text-[22px]" />
            {result.paymentState === "dp"
              ? "Cetak Invoice DP (Tanda Masuk)"
              : result.paymentState === "paid"
                ? "Cetak Invoice Pembayaran A4"
                : "Lihat Tagihan Invoice A4"}
          </Link>
          <Link
            href="/pos/orders"
            className="w-full py-4 lg:py-2.5 rounded-2xl lg:rounded-xl bg-primary text-white font-body-bold text-body-bold flex items-center justify-center gap-2 transition-transform"
          >
            <Icon name="list_alt" className="text-[22px]" />
            Lihat Antrean Order
          </Link>
          <button
            type="button"
            onClick={resetOrder}
            className="w-full py-4 lg:py-2.5 rounded-2xl lg:rounded-xl bg-surface-container-low text-text-primary font-body-bold text-body-bold transition-transform"
          >
            Buat Order Baru
          </button>
        </div>
      </div>
    );
  }

  /* ── Shared split-panel layout: catalog (left) + checkout (right) ──
   *
   * Di mobile: hanya section yang sesuai `step` yang terlihat (block/hidden).
   * Di desktop (lg:): keduanya tampil bersamaan dalam grid 5-kolom - katalog
   * mengambil 3 kolom, checkout 2 kolom. Step "done" masih dikembalikan lebih
   * awal di atas, jadi tidak masuk ke sini.
   */
  return (
    <>
    <OrderPaymentModal
      order={payingOrder}
      onClose={() => setPayingOrder(null)}
      onSuccess={() => router.refresh()}
    />

    {variantService ? (
      <Modal
        open={true}
        onClose={() => setVariantService(null)}
        title={`Pilih Ukuran — ${variantService.name}`}
      >
        <div className="p-4 flex flex-col gap-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <span className="font-caption text-caption text-text-muted">
                {CATEGORY_LABELS[variantService.category] ?? variantService.category}
              </span>
              <h3 className="font-headline-2 text-headline-2 text-text-primary">
                {variantService.name}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setVariantService(null)}
              aria-label="Tutup"
              className="w-9 h-9 rounded-xl bg-surface-container-low text-text-secondary flex items-center justify-center shrink-0"
            >
              <Icon name="close" className="text-[18px]" />
            </button>
          </div>

          {MOBIL_SIZES.some((sz) => isAvailableForSize(variantService, sz)) ? (
            <div className="flex flex-col gap-2">
              <span className="font-caption text-caption font-semibold text-text-secondary flex items-center gap-1.5">
                <Icon name="directions_car" className="text-[16px] text-primary" />
                Mobil
              </span>
              <div className="grid grid-cols-2 gap-2">
                {MOBIL_SIZES.filter((sz) => isAvailableForSize(variantService, sz)).map((sz) => {
                  const active = variantSize === sz;
                  return (
                    <button
                      key={sz}
                      type="button"
                      onClick={() => setVariantSize(sz)}
                      className={`p-3 rounded-[8px] border flex items-center justify-between transition-colors ${
                        active
                          ? "bg-primary text-white border-primary"
                          : "bg-surface text-text-primary border-border-strong hover:bg-surface-variant"
                      }`}
                    >
                      <span className="font-body-bold text-body-bold">Size {sz}</span>
                      <span className={`font-caption text-caption tabular-nums ${active ? "text-white/90" : "text-primary font-semibold"}`}>
                        {formatRupiah(priceForSize(variantService, sz))}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {MOTOR_SIZES.some((sz) => isAvailableForSize(variantService, sz)) ? (
            <div className="flex flex-col gap-2">
              <span className="font-caption text-caption font-semibold text-text-secondary flex items-center gap-1.5">
                <Icon name="two_wheeler" className="text-[16px] text-primary" />
                Motor
              </span>
              <div className="grid grid-cols-2 gap-2">
                {MOTOR_SIZES.filter((sz) => isAvailableForSize(variantService, sz)).map((sz) => {
                  const active = variantSize === sz;
                  return (
                    <button
                      key={sz}
                      type="button"
                      onClick={() => setVariantSize(sz)}
                      className={`p-3 rounded-[8px] border flex items-center justify-between transition-colors ${
                        active
                          ? "bg-primary text-white border-primary"
                          : "bg-surface text-text-primary border-border-strong hover:bg-surface-variant"
                      }`}
                    >
                      <span className="font-body-bold text-body-bold">{sz}</span>
                      <span className={`font-caption text-caption tabular-nums ${active ? "text-white/90" : "text-primary font-semibold"}`}>
                        {formatRupiah(priceForSize(variantService, sz))}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div className="grid grid-cols-3 gap-2 items-end">
            <div className="flex flex-col gap-1">
              <span className="font-caption text-caption text-text-secondary">Jumlah Unit</span>
              <div className="flex items-center justify-between h-11 rounded-[8px] border border-border-strong bg-surface px-1">
                <button
                  type="button"
                  onClick={() => setVariantQty((q) => Math.max(1, q - 1))}
                  className="w-8 h-8 rounded bg-surface-variant flex items-center justify-center"
                >
                  <Icon name="remove" className="text-[16px]" />
                </button>
                <span className="font-body-bold tabular-nums">{variantQty}</span>
                <button
                  type="button"
                  onClick={() => setVariantQty((q) => q + 1)}
                  className="w-8 h-8 rounded bg-primary text-white flex items-center justify-center"
                >
                  <Icon name="add" className="text-[16px]" />
                </button>
              </div>
            </div>
            <label className="col-span-2 flex flex-col gap-1">
              <span className="font-caption text-caption text-text-secondary">
                Plat / Catatan Unit (Opsional)
              </span>
              <input
                type="text"
                value={variantNote}
                onChange={(e) => setVariantNote(e.target.value)}
                placeholder="Contoh: B 1234 XY / NMAX Hitam"
                className="h-11 px-3 rounded-[8px] border border-border-strong bg-surface font-body text-body text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-accent"
              />
            </label>
          </div>

          <button
            type="button"
            onClick={() => {
              addToCart(variantService.id, variantSize, variantQty, variantNote);
              setVariantService(null);
            }}
            className="h-12 rounded-[8px] primary-gradient text-white font-body-bold text-body-bold flex items-center justify-center gap-2"
          >
            <Icon name="add_shopping_cart" className="text-[20px]" />
            Tambah {variantQty}x ({formatRupiah(priceForSize(variantService, variantSize) * variantQty)})
          </button>
        </div>
      </Modal>
    ) : null}

    <div className="md:grid md:grid-cols-3 md:min-h-screen md:gap-0">
      {/* ── Catalog / Tagihan section (2/3 kiri di tablet landscape & desktop) ── */}
      <div
        className={`${step === "catalog" ? "block" : "hidden"} md:block md:col-span-2 md:overflow-y-auto md:max-h-screen`}
      >
        <div className="pb-[calc(14rem+env(safe-area-inset-bottom))] md:pb-6">
          <div className="sticky top-0 z-40 bg-surface/90 backdrop-blur-md pt-safe md:pt-3 shadow-[0_1px_8px_rgba(0,0,0,0.04)]">
            <div className="h-16 px-gutter md:px-6 flex items-center justify-between gap-space-sm">
              <div className="flex items-center gap-space-sm min-w-0">
                <div className="w-8 h-8 rounded-lg bg-surface-container-low flex items-center justify-center shrink-0 p-1">
                  <svg
                    className="w-full h-full text-brand-600"
                    fill="none"
                    viewBox="0 0 40 40"
                  >
                    <path
                      d="M6 28L14 12H26L21 21H31L19 32L21 25H11L6 28Z"
                      fill="currentColor"
                    />
                  </svg>
                </div>
                <div className="flex flex-col min-w-0">
                  <span className="font-headline-2 text-headline-2 text-text-primary leading-tight">
                    POS Kasir
                  </span>
                  <span className="font-caption text-caption text-text-muted truncate">
                    {branchName}
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <div className="flex items-center bg-surface-container-low rounded-[8px] p-1 border border-border-subtle">
                  <button
                    type="button"
                    onClick={() => setPosTab("order")}
                    className={`px-3 h-9 rounded-[6px] font-caption text-caption font-semibold transition-colors ${
                      posTab === "order"
                        ? "bg-primary text-white"
                        : "text-text-secondary hover:text-text-primary"
                    }`}
                  >
                    Buat Order
                  </button>
                  <button
                    type="button"
                    onClick={() => setPosTab("unpaid")}
                    className={`px-3 h-9 rounded-[6px] font-caption text-caption font-semibold flex items-center gap-1.5 transition-colors ${
                      posTab === "unpaid"
                        ? "bg-primary text-white"
                        : "text-text-secondary hover:text-text-primary"
                    }`}
                  >
                    Tagihan
                    {unpaidOrders.length > 0 ? (
                      <span className={`px-1.5 py-0.5 rounded-full text-[10px] tabular-nums ${
                        posTab === "unpaid" ? "bg-white/20 text-white" : "bg-warning-surface text-warning-text"
                      }`}>
                        {unpaidOrders.length}
                      </span>
                    ) : null}
                  </button>
                </div>
                <Link
                  href="/pos/orders"
                  aria-label="Antrean order"
                  className="w-11 h-11 rounded-[8px] bg-surface-variant hover:bg-border-subtle flex items-center justify-center text-text-primary transition-colors duration-150"
                >
                  <Icon name="list_alt" className="text-[22px]" />
                </Link>
              </div>
            </div>
          </div>

          <div className="px-gutter md:px-6 py-4 flex flex-col gap-4">
            {!hasOpenShift && (
              <div className="p-4 rounded-[10px] bg-warning-surface border border-amber-300 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <Icon name="lock_clock" className="text-[22px] text-warning-text shrink-0 mt-0.5" />
                  <div>
                    <p className="font-body-bold text-[13px] text-warning-text">
                      Shift Kasir Belum Dibuka
                    </p>
                    <p className="font-caption text-[12px] text-text-secondary mt-0.5">
                      Buka kasir shift terlebih dahulu sebelum membuat atau mengkonfirmasi order POS agar kas &amp; laporan shift tercatat rapi.
                    </p>
                  </div>
                </div>
                {canOpenShift && (
                  <Link
                    href="/shift"
                    className="shrink-0 h-10 px-4 rounded-[8px] bg-amber-600 hover:bg-amber-700 text-white font-body-bold text-[12px] flex items-center justify-center gap-1.5"
                  >
                    <Icon name="point_of_sale" className="text-[16px]" />
                    Buka Kasir Shift
                  </Link>
                )}
              </div>
            )}

            {posTab === "unpaid" ? (
              <div className="flex flex-col gap-3">
                <div className="relative">
                  <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted text-[20px]" />
                  <input
                    value={unpaidSearch}
                    onChange={(e) => setUnpaidSearch(e.target.value)}
                    placeholder="Cari no. order, plat, nama pelanggan, atau layanan..."
                    className="w-full h-11 pl-10 pr-3 rounded-[8px] border border-border-strong bg-surface font-body text-body text-text-primary placeholder:text-text-muted outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  />
                </div>
                {filteredUnpaid.length === 0 ? (
                  <div className="clay-card rounded-[10px] p-8 flex flex-col items-center text-center gap-2">
                    <Icon name="check_circle" className="text-[38px] text-success-base" />
                    <p className="font-body-bold text-body-bold text-text-primary">
                      Semua Tagihan Sudah Lunas
                    </p>
                    <p className="font-caption text-caption text-text-muted">
                      Order dengan status Bayar Nanti atau DP akan muncul di sini untuk pelunasan cepat.
                    </p>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2.5">
                    {filteredUnpaid.map((o) => {
                      const remaining = Math.max(0, o.total_price - (o.paid_amount ?? 0));
                      return (
                        <div key={o.id} className="clay-card rounded-[10px] p-4 flex items-center justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <Link
                                href={`/pos/orders/${o.id}`}
                                className="font-caption text-caption font-mono text-primary font-semibold hover:underline"
                              >
                                {o.order_number}
                              </Link>
                              <span className="font-micro-badge text-micro-badge text-text-muted tabular-nums">
                                • {formatTimeWib(o.created_at)} WIB
                              </span>
                              <span className="px-2 py-0.5 rounded bg-warning-surface text-warning-text font-micro-badge text-micro-badge">
                                {o.payment_state === "partial" ? "DP / Cicil" : "Bayar Nanti"}
                              </span>
                            </div>
                            <p className="font-body-bold text-body-bold text-text-primary truncate mt-0.5">
                              {o.service_package || o.vehicle_model || "Order POS"}
                              {o.license_plate ? ` • ${o.license_plate}` : ""}
                            </p>
                            <p className="font-caption text-caption text-text-muted">
                              {o.customer_name || "Pelanggan"} • Total {formatRupiah(o.total_price)}
                              {(o.paid_amount ?? 0) > 0 ? ` (DP ${formatRupiah(o.paid_amount ?? 0)})` : ""}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={!hasOpenShift}
                            onClick={() => setPayingOrder(o)}
                            className="shrink-0 h-11 px-4 rounded-[8px] primary-gradient text-white font-caption text-caption font-semibold flex items-center gap-1.5 disabled:opacity-50"
                          >
                            <Icon name="payments" className="text-[18px]" />
                            Bayar {formatRupiah(remaining)}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              <>

            <div className="relative">
              <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted text-[20px]" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari layanan..."
                className="w-full h-11 pl-10 pr-3 rounded-[8px] border border-border-strong bg-surface font-body text-body text-text-primary placeholder:text-text-muted outline-none focus-visible:ring-2 focus-visible:ring-accent"
              />
            </div>

            <div className="flex gap-2 overflow-x-auto no-scrollbar -mx-gutter px-gutter">
              <button
                type="button"
                onClick={() => setActiveCategory("all")}
                className={`shrink-0 px-4 min-h-[44px] rounded-[8px] border font-caption text-caption flex items-center transition-colors duration-150 ${
                  activeCategory === "all"
                    ? "bg-primary text-white border-primary"
                    : "bg-surface text-text-secondary border-border-subtle hover:bg-surface-variant"
                }`}
              >
                Semua
              </button>
              {categories.map((category) => (
                <button
                  key={category}
                  type="button"
                  onClick={() => setActiveCategory(category)}
                  className={`shrink-0 px-4 min-h-[44px] rounded-[8px] border font-caption text-caption flex items-center transition-colors duration-150 ${
                    activeCategory === category
                      ? "bg-primary text-white border-primary"
                      : "bg-surface text-text-secondary border-border-subtle hover:bg-surface-variant"
                  }`}
                >
                  {CATEGORY_LABELS[category] ?? category}
                </button>
              ))}
            </div>

            <section className="flex flex-col gap-3">
              <h2 className="font-body-bold text-body-bold text-text-primary">
                Paket Utama
              </h2>
              {filteredMain.length === 0 ? (
                <p className="font-body text-body text-text-secondary py-4 text-center">
                  Tidak ada layanan yang cocok.
                </p>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  {filteredMain.map((service) => {
                    const countInCart = totalQtyForService(service.id);
                    const validCount = ALL_VEHICLE_SIZES.filter((sz) => isAvailableForSize(service, sz)).length;
                    return (
                      <button
                        key={service.id}
                        type="button"
                        onClick={() => handleServiceCardClick(service)}
                        className={`clay-card rounded-[10px] p-3.5 flex flex-col gap-2 text-left transition-all hover:border-brand-300 active:scale-[0.99] ${
                          countInCart > 0 ? "border-primary/60 bg-brand-50/30" : ""
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 w-full">
                          <div className="w-9 h-9 rounded-[8px] bg-brand-50 border border-brand-200 flex items-center justify-center shrink-0">
                            <Icon name={CATEGORY_ICONS[service.category] ?? "build"} className="text-primary text-[20px]" />
                          </div>
                          {countInCart > 0 ? (
                            <span className="px-2 py-0.5 rounded-full bg-primary text-white font-micro-badge text-micro-badge tabular-nums">
                              {countInCart}x
                            </span>
                          ) : (
                            <Icon
                              name={validCount > 1 ? "tune" : "add_circle"}
                              className="text-[18px] text-text-muted"
                            />
                          )}
                        </div>
                        <div className="flex flex-col">
                          <span className="font-body-bold text-body-bold text-text-primary leading-tight line-clamp-2">
                            {service.name}
                          </span>
                          <span className="font-caption text-caption text-text-muted">
                            {CATEGORY_LABELS[service.category] ?? service.category}
                          </span>
                        </div>
                        <span className="font-body-bold text-body-bold text-primary tabular-nums mt-auto">
                          {priceRangeLabel(service)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            {filteredAddon.length > 0 ? (
              <section className="flex flex-col gap-3">
                <h2 className="font-body-bold text-body-bold text-text-primary">
                  Layanan Tambahan
                </h2>
                <div className="flex flex-col gap-2">
                  {filteredAddon.map((service) => {
                    const countInCart = totalQtyForService(service.id);
                    return (
                      <button
                        key={service.id}
                        type="button"
                        onClick={() => handleServiceCardClick(service)}
                        className={`clay-card rounded-[10px] p-3 flex items-center gap-3 text-left transition-all hover:border-brand-300 ${
                          countInCart > 0 ? "border-primary/60 bg-brand-50/30" : ""
                        }`}
                      >
                        <div className="w-10 h-10 rounded-[8px] bg-surface-variant flex items-center justify-center shrink-0">
                          <Icon name="add_circle" className="text-primary text-[20px]" />
                        </div>
                        <div className="flex flex-col min-w-0 flex-1">
                          <span className="font-body-bold text-body-bold text-text-primary truncate">
                            {service.name}
                          </span>
                          <span className="font-body-bold text-body-bold text-primary tabular-nums">
                            {priceRangeLabel(service)}
                          </span>
                        </div>
                        {countInCart > 0 ? (
                          <span className="px-2.5 py-1 rounded-full bg-primary text-white font-caption text-caption font-semibold tabular-nums">
                            {countInCart}x
                          </span>
                        ) : (
                          <span className="w-10 h-10 rounded-[8px] bg-brand-50 border border-brand-200 text-primary flex items-center justify-center shrink-0">
                            <Icon name="add" className="text-[20px]" />
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </section>
            ) : null}

            {/* Add-on Produk / Belanja Luar Katalog */}
            <section className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="font-body-bold text-body-bold text-text-primary">
                    Produk / Add-on Tambahan
                  </h2>
                  <p className="font-caption text-[11px] text-text-muted">
                    Barang kecil / sparepart di luar katalog (misal: Lem 3M, Baut)
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowCustomForm((v) => !v)}
                  className="h-9 px-3 rounded-[8px] bg-brand-50 border border-brand-200 hover:bg-brand-100 text-primary font-body-bold text-[12px] flex items-center gap-1"
                >
                  <Icon name={showCustomForm ? "close" : "add"} className="text-[16px]" />
                  {showCustomForm ? "Tutup" : "Tambah Produk"}
                </button>
              </div>

              {showCustomForm && (
                <div className="clay-card rounded-[10px] p-3.5 border border-brand-200 bg-surface-container-low/50 flex flex-col gap-2.5">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <input
                      type="text"
                      value={customName}
                      onChange={(e) => setCustomName(e.target.value)}
                      placeholder="Nama produk (misal: Lem Besi 3M)"
                      className="sm:col-span-2 h-10 px-3 rounded-[8px] border border-border bg-surface font-body text-[13px] text-text-primary outline-none focus:border-primary"
                    />
                    <input
                      type="text"
                      inputMode="numeric"
                      value={customPriceInput}
                      onChange={(e) => setCustomPriceInput(e.target.value)}
                      placeholder="Harga (Rp)"
                      className="h-10 px-3 rounded-[8px] border border-border bg-surface font-body text-[13px] text-text-primary outline-none focus:border-primary tabular-nums"
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-2.5">
                    <input
                      type="text"
                      inputMode="numeric"
                      value={customQtyInput}
                      onChange={(e) => setCustomQtyInput(e.target.value)}
                      placeholder="Qty"
                      className="h-10 px-3 rounded-[8px] border border-border bg-surface font-body text-[13px] text-text-primary outline-none focus:border-primary tabular-nums"
                    />
                    <input
                      type="text"
                      value={customNote}
                      onChange={(e) => setCustomNote(e.target.value)}
                      placeholder="Catatan opsional"
                      className="col-span-2 h-10 px-3 rounded-[8px] border border-border bg-surface font-body text-[13px] text-text-primary outline-none focus:border-primary"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={addCustomItem}
                    disabled={!customName.trim() || customPriceInput.trim() === ""}
                    className="h-10 px-4 rounded-[8px] primary-gradient text-white font-body-bold text-[13px] disabled:opacity-50"
                  >
                    Masukkan ke Keranjang
                  </button>
                </div>
              )}

              {customCart.length > 0 && (
                <div className="flex flex-col gap-2">
                  {customCart.map((c) => (
                    <div
                      key={c.tempId}
                      className="clay-card rounded-[10px] p-3 flex items-center gap-3 border border-brand-200/70"
                    >
                      <div className="w-10 h-10 rounded-[8px] bg-amber-50 border border-amber-200 flex items-center justify-center shrink-0">
                        <Icon name="shopping_bag" className="text-amber-700 text-[18px]" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <span className="font-body-bold text-[13px] text-text-primary block truncate">
                          {c.name}
                        </span>
                        <span className="font-caption text-[11px] text-text-muted block">
                          {formatRupiah(c.price)} × {c.qty} {c.note ? `• ${c.note}` : ""}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => changeCustomQty(c.tempId, -1)}
                          className="w-9 h-9 rounded-[8px] bg-surface-variant border border-border-subtle flex items-center justify-center"
                        >
                          <Icon name="remove" className="text-[16px]" />
                        </button>
                        <span className="font-body-bold text-[13px] w-5 text-center tabular-nums">
                          {c.qty}
                        </span>
                        <button
                          type="button"
                          onClick={() => changeCustomQty(c.tempId, 1)}
                          className="w-9 h-9 rounded-[8px] bg-primary text-white flex items-center justify-center"
                        >
                          <Icon name="add" className="text-[16px]" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
              </>
            )}
          </div>

          {posTab === "order" && itemCount > 0 ? (
            <div className="fixed bottom-nav-offset left-0 right-0 z-action-bar px-gutter md:hidden">
              <div className="bg-surface rounded-[10px] px-4 py-3 border border-border-strong shadow-modal">
                <div className="flex items-center justify-between mb-2">
                  <span className="font-caption text-caption text-text-secondary tabular-nums">
                    {itemCount} item dipilih
                  </span>
                  <span className="font-headline-2 text-headline-2 text-primary tabular-nums">
                    {formatRupiah(total)}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={!hasOpenShift}
                  onClick={() => {
                    setError(null);
                    setStep("checkout");
                  }}
                  className="w-full min-h-[48px] rounded-[8px] bg-primary hover:bg-primary-hover text-white font-body-bold text-body-bold flex items-center justify-center gap-2 transition-colors duration-150 disabled:opacity-50"
                >
                  {hasOpenShift ? "Lanjut ke Checkout" : "Buka Shift Kasir Dulu"}
                  <Icon name={hasOpenShift ? "arrow_forward" : "lock_clock"} className="text-[20px]" />
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {/* Checkout section (1/3 kanan sticky di tablet landscape & desktop) */}
      <div
        className={`${step === "checkout" ? "block" : "hidden"} md:block md:col-span-1 md:sticky md:top-0 md:h-screen md:overflow-y-auto md:border-l md:border-border-subtle md:bg-surface`}
      >
        <div className="pb-[calc(15rem+env(safe-area-inset-bottom))] md:pb-6">
          <div className="sticky top-0 z-40 bg-surface border-b border-border-subtle pt-safe md:pt-2">
            <div className="h-14 px-gutter md:px-5 flex items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setStep("catalog");
                }}
                aria-label="Kembali ke katalog"
                className="w-11 h-11 rounded-[8px] bg-surface-variant hover:bg-border-subtle flex items-center justify-center text-text-primary transition-colors duration-150 md:hidden"
              >
                <Icon name="arrow_back" className="text-[22px]" />
              </button>
              <h1 className="font-headline-2 text-headline-2 text-text-primary">
                Checkout Order
              </h1>
            </div>
          </div>

          <div className="px-gutter md:px-5 py-4 flex flex-col gap-4">
            <section className="clay-card rounded-[10px] p-4 flex flex-col gap-3">
              <button
                type="button"
                onClick={() => setShowVehicleDetails((v) => !v)}
                className="flex items-center justify-between gap-2 text-left"
              >
                <span className="font-body-bold text-body-bold text-text-primary flex items-center gap-2">
                  <Icon name="directions_car" className="text-[20px] text-primary" />
                  Identitas Kendaraan
                  <span className="font-micro-badge text-micro-badge px-2 py-0.5 rounded bg-surface-variant text-text-muted">
                    {hasCoatingInCart ? "Disarankan (Coating)" : "Opsional"}
                  </span>
                </span>
                <Icon
                  name={showVehicleDetails || hasCoatingInCart ? "expand_less" : "expand_more"}
                  className="text-[20px] text-text-muted"
                />
              </button>
              {(showVehicleDetails || hasCoatingInCart) ? (
                <div className="grid grid-cols-2 gap-3">
                  <label className="flex flex-col gap-1">
                    <span className="font-caption text-caption text-text-secondary">
                      Nomor Plat (Opsional)
                    </span>
                    <input
                      value={licensePlate}
                      onChange={ubahTeks("licensePlate", setLicensePlate)}
                      placeholder="B 1234 XYZ"
                      className="h-11 px-3 rounded-[8px] border border-border-strong bg-surface font-body text-body text-text-primary uppercase outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="font-caption text-caption text-text-secondary">
                      Model (Opsional)
                    </span>
                    <input
                      value={vehicleModel}
                      onChange={ubahTeks("vehicleModel", setVehicleModel)}
                      placeholder="Avanza / NMAX"
                      className="h-11 px-3 rounded-[8px] border border-border-strong bg-surface font-body text-body text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    />
                  </label>
                </div>
              ) : (
                <p className="font-caption text-caption text-text-muted">
                  Bisa dikosongkan untuk order cuci cepat atau multi-unit. Ketuk untuk isi plat/model.
                </p>
              )}
            </section>

            {role !== "karyawan" && (
              <section className="clay-card rounded-[10px] p-4 flex flex-col gap-3">
                <h2 className="font-body-bold text-body-bold text-text-primary flex items-center gap-2">
                  <Icon name="person" className="text-[20px] text-primary" />
                  Data Pelanggan
                </h2>
                <label className="flex flex-col gap-1">
                  <span className="font-caption text-caption text-text-secondary flex items-center gap-1">
                    Nama Pelanggan
                    <span className="text-text-muted text-[11px]">(opsional)</span>
                  </span>
                  <input
                    value={customerName}
                    onChange={ubahTeks("customerName", setCustomerName)}
                    placeholder="Nama pelanggan"
                    className={`h-11 px-3 rounded-[8px] border bg-surface font-body text-body text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                      fieldError?.field === "customerName" ? "border-danger-base ring-1 ring-danger-base" : "border-border-strong"
                    }`}
                  />
                  {fieldError?.field === "customerName" ? (
                    <span className="font-caption text-caption text-danger-text">
                      {fieldError.message}
                    </span>
                  ) : null}
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-caption text-caption text-text-secondary flex items-center gap-1">
                    Nomor WhatsApp
                    <span className="text-text-muted text-[11px]">(opsional)</span>
                  </span>
                  <input
                    value={customerPhone}
                    onChange={ubahTeks("customerPhone", setCustomerPhone)}
                    inputMode="tel"
                    placeholder="08123456789"
                    className={`h-11 px-3 rounded-[8px] border bg-surface font-body text-body text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                      fieldError?.field === "customerPhone" ? "border-danger-base ring-1 ring-danger-base" : "border-border-strong"
                    }`}
                  />
                  {fieldError?.field === "customerPhone" ? (
                    <span className="font-caption text-caption text-danger-text">
                      {fieldError.message}
                    </span>
                  ) : null}
                </label>
              </section>
            )}

            <section className="clay-card rounded-[10px] p-4 flex flex-col gap-3">
              <h2 className="font-body-bold text-body-bold text-text-primary flex items-center gap-2">
                <Icon name="groups" className="text-[20px] text-primary" />
                Tim Teknisi
                <span className="font-caption text-caption text-text-muted ml-auto">
                  Maksimal 5
                </span>
              </h2>
              {teamOptions.length === 0 ? (
                <p className="font-body text-body text-text-secondary">
                  Belum ada teknisi aktif di cabang ini.
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {teamOptions.map((member) => {
                    const index = selectedTeam.indexOf(member.id);
                    const selected = index >= 0;
                    const locked = Boolean(member.busy) && !selected;
                    return (
                      <button
                        key={member.id}
                        type="button"
                        onClick={() => toggleMember(member.id)}
                        disabled={locked}
                        title={
                          locked
                            ? "Sedang mengerjakan unit lain. Selesaikan unit itu dulu."
                            : undefined
                        }
                        className={`px-3 min-h-[44px] rounded-[8px] border font-caption text-caption flex items-center gap-1 transition-colors duration-150 ${
                          selected
                            ? "bg-primary text-white border-primary"
                            : locked
                              ? "bg-surface-variant text-text-muted border-border-subtle opacity-60"
                              : "bg-surface text-text-secondary border-border-strong hover:bg-surface-variant"
                        }`}
                      >
                        {selected && index === 0 ? (
                          <Icon name="star" className="text-[14px]" />
                        ) : null}
                        {member.full_name}
                        {locked ? " (sibuk)" : ""}
                      </button>
                    );
                  })}
                </div>
              )}
              {teamOptions.some((m) => m.busy) ? (
                <p className="font-caption text-caption text-text-muted">
                  Teknisi bertanda sibuk sedang mengerjakan unit lain (atau menunggu Cek QC) dan otomatis bebas kembali begitu unit berstatus Siap Diambil / Selesai.
                </p>
              ) : null}
              {selectedTeam.length > 0 ? (
                <p className="font-caption text-caption text-text-muted">
                  Lead: {teamOptions.find((m) => m.id === selectedTeam[0])?.full_name}
                </p>
              ) : null}
            </section>

            <section className="clay-card rounded-[10px] p-4 flex flex-col gap-3">
              <h2 className="font-body-bold text-body-bold text-text-primary flex items-center gap-2">
                <Icon name="paid" className="text-[20px] text-primary" />
                Status Pembayaran
              </h2>
              <p className="font-caption text-caption text-text-muted">
                {isEmployee
                  ? <>Uang yang diterima dicatat sebagai <b className="text-text-primary">kas di tangan</b> atas nama Anda.</>
                  : <>Pilih status pembayaran untuk order ini.</>
                }
              </p>
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setPaymentState("paid")}
                  aria-pressed={paymentState === "paid"}
                  className={`px-2 py-3 min-h-[44px] rounded-[8px] border flex flex-col items-center gap-1 transition-colors duration-150 ${
                    paymentState === "paid"
                      ? "bg-primary text-white border-primary"
                      : "bg-surface text-text-secondary border-border-strong hover:bg-surface-variant"
                  }`}
                >
                  <Icon name="paid" className="text-[20px]" />
                  <span className="font-caption text-caption text-center leading-tight">Lunas</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPaymentState("dp")}
                  aria-pressed={paymentState === "dp"}
                  className={`px-2 py-3 min-h-[44px] rounded-[8px] border flex flex-col items-center gap-1 transition-colors duration-150 ${
                    paymentState === "dp"
                      ? "bg-brand-50 text-primary border-primary"
                      : "bg-surface text-text-secondary border-border-strong hover:bg-surface-variant"
                  }`}
                >
                  <Icon name="account_balance_wallet" className="text-[20px]" />
                  <span className="font-caption text-caption text-center leading-tight">DP Dulu</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPaymentState("unpaid")}
                  aria-pressed={paymentState === "unpaid"}
                  className={`px-2 py-3 min-h-[44px] rounded-[8px] border flex flex-col items-center gap-1 transition-colors duration-150 ${
                    paymentState === "unpaid"
                      ? "bg-warning-surface text-warning-text border-amber-300"
                      : "bg-surface text-text-secondary border-border-strong hover:bg-surface-variant"
                  }`}
                >
                  <Icon name="schedule" className="text-[20px]" />
                  <span className="font-caption text-caption text-center leading-tight">Bayar Nanti</span>
                </button>
              </div>

              {paymentState === "dp" && (
                <div className="flex flex-col gap-1">
                  <label className="font-caption text-caption text-text-secondary">
                    Nominal DP <span className="text-danger-text">*</span>
                  </label>
                  <div className="relative flex items-center h-11 rounded-[8px] border border-border-strong bg-surface px-3 focus-within:ring-2 focus-within:ring-accent">
                    <span className="font-body-bold text-primary pr-2">Rp</span>
                    <input
                      value={dpAmount}
                      onChange={(e) => setDpAmount(e.target.value.replace(/\D/g, ""))}
                      placeholder="0"
                      inputMode="numeric"
                      className="w-full h-full bg-transparent font-headline-2 text-headline-2 font-semibold text-text-primary tabular-nums focus:outline-none"
                    />
                  </div>
                  {dpAmountNum > 0 && (
                    <p className="font-caption text-caption text-text-muted tabular-nums">
                      Sisa tagihan: <b className="text-warning-text">{formatRupiah(total - dpAmountNum)}</b>
                    </p>
                  )}
                </div>
              )}

              {paymentState !== "unpaid" ? (
                <>
                  <div className="h-px bg-border-subtle" />
                  <h3 className="font-body-bold text-body-bold text-text-primary flex items-center gap-2">
                    <Icon name="payments" className="text-[20px] text-primary" />
                    Metode Pembayaran {paymentState === "dp" ? "(Untuk DP)" : ""}
                  </h3>
                  <div className="grid grid-cols-3 gap-2">
                    {Object.keys(PAYMENT_LABELS).map((method) => {
                      const active = paymentMethod === method;
                      return (
                        <button
                          key={method}
                          type="button"
                          onClick={() => setPaymentMethod(method)}
                          className={`py-3 min-h-[44px] rounded-[8px] border flex flex-col items-center gap-1 transition-colors duration-150 ${
                            active
                              ? "bg-primary text-white border-primary"
                              : "bg-surface text-text-secondary border-border-strong hover:bg-surface-variant"
                          }`}
                        >
                          <Icon name={PAYMENT_ICONS[method]} className="text-[20px]" />
                          <span className="font-caption text-caption">
                            {PAYMENT_LABELS[method]}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </>
              ) : null}

              <div className="flex items-start gap-2 p-3 rounded-[8px] bg-surface-variant border border-border-subtle">
                <Icon name={
                  paymentState === "paid" ? "check_circle"
                  : paymentState === "dp" ? "account_balance_wallet"
                  : "hourglass_empty"
                } className="text-[18px] text-primary mt-0.5" />
                <p className="font-caption text-caption text-text-secondary tabular-nums">
                  {paymentState === "paid" ? (
                    isEmployee
                      ? <>Pembayaran <b className="text-text-primary">{formatRupiah(total)}</b> dicatat sebagai kas di tangan Anda.</>
                      : <>Pembayaran <b className="text-text-primary">{formatRupiah(total)}</b> masuk kas cabang.</>
                  ) : paymentState === "dp" ? (
                    dpAmountNum > 0
                      ? <>DP <b className="text-text-primary">{formatRupiah(dpAmountNum)}</b> dicatat. Sisa <b className="text-warning-text">{formatRupiah(total - dpAmountNum)}</b> dilunasi di menu Kas.</>
                      : <>Masukkan nominal DP di atas.</>
                  ) : (
                    <>Tagihan <b>{formatRupiah(total)}</b> disimpan sebagai piutang. Pelunasan dicatat di menu Kas saat pelanggan membayar.</>
                  )}
                </p>
              </div>

              <div className="h-px bg-border-subtle" />
              <button
                type="button"
                onClick={() => setStartWork((prev) => !prev)}
                disabled={selectedTeam.length === 0}
                aria-pressed={startWork}
                className={`px-3 py-3 min-h-[44px] rounded-[8px] border flex items-center gap-3 transition-colors duration-150 disabled:opacity-50 ${
                  startWork
                    ? "bg-success-surface text-success-text border-emerald-200"
                    : "bg-surface text-text-secondary border-border-strong hover:bg-surface-variant"
                }`}
              >
                <Icon name={startWork ? "check_box" : "check_box_outline_blank"} className="text-[20px]" />
                <span className="flex flex-col items-start">
                  <span className="font-caption text-caption font-semibold">
                    Kerjakan Sekarang
                  </span>
                  <span className="font-micro-badge text-micro-badge opacity-80">
                    {selectedTeam.length === 0
                      ? "Pilih teknisi dulu"
                      : "Langsung berstatus Dikerjakan"}
                  </span>
                </span>
              </button>
            </section>

            <section className="clay-card rounded-[10px] p-4 flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <h2 className="font-body-bold text-body-bold text-text-primary">
                  Rincian Pesanan
                </h2>
                <span className="font-caption text-caption text-text-muted">
                  Ketuk harga untuk ubah
                </span>
              </div>
              {resolved.map((line) => (
                <div key={line.lineKey} className="flex flex-col gap-1 py-1 border-b border-border-subtle/50 last:border-b-0">
                  <div className="flex items-center justify-between font-body text-body gap-2">
                    <div className="flex items-center gap-1.5 min-w-0 flex-1">
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => changeLineQty(line.lineKey, -1)}
                          aria-label="Kurangi jumlah"
                          className="w-6 h-6 rounded bg-surface-variant border border-border-subtle flex items-center justify-center text-text-secondary"
                        >
                          <Icon name="remove" className="text-[13px]" />
                        </button>
                        <span className="w-5 text-center font-body-bold text-[13px] tabular-nums">
                          {line.qty}
                        </span>
                        <button
                          type="button"
                          onClick={() => changeLineQty(line.lineKey, 1)}
                          aria-label="Tambah jumlah"
                          className="w-6 h-6 rounded bg-surface-variant border border-border-subtle flex items-center justify-center text-primary"
                        >
                          <Icon name="add" className="text-[13px]" />
                        </button>
                      </div>
                      <span className="text-text-secondary truncate">
                        {line.service.name}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-brand-50 border border-brand-200 text-primary text-[10px] font-semibold shrink-0">
                        {line.vehicleSize}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const input = window.prompt(
                          `Harga khusus untuk "${line.service.name} (${line.vehicleSize})":\n(Kosongkan untuk pakai harga katalog: ${formatRupiah(line.catalogPrice)})`,
                          line.customPrice !== undefined ? String(line.customPrice) : ""
                        );
                        if (input === null) return;
                        const trimmed = input.trim();
                        const newPrice = trimmed === "" ? undefined : Number(trimmed.replace(/\D/g, ""));
                        if (trimmed !== "" && (isNaN(newPrice!) || newPrice! < 0)) return;

                        let note: string | undefined;
                        if (newPrice !== undefined && newPrice !== line.catalogPrice) {
                          const noteInput = window.prompt(
                            `Alasan penyesuaian harga (promo atau nego):\nContoh: "Promo akhir bulan", "Nego pelanggan"`,
                            line.discountNote ?? ""
                          );
                          if (noteInput === null) return;
                          note = noteInput.trim() || "Harga disesuaikan";
                        }

                        setCart(prev => prev.map(c =>
                          c.lineKey === line.lineKey
                            ? { ...c, customPrice: newPrice, discountNote: note }
                            : c
                        ));
                      }}
                      className="flex flex-col items-end hover:opacity-80 transition-opacity shrink-0"
                    >
                      <span className={`font-body-bold tabular-nums ${line.customPrice !== undefined ? "text-warning-text" : "text-text-primary"}`}>
                        {formatRupiah(line.price * line.qty)}
                      </span>
                      {line.customPrice !== undefined && (
                        <span className="font-micro-badge text-micro-badge text-text-muted line-through tabular-nums">
                          {formatRupiah(line.catalogPrice * line.qty)}
                        </span>
                      )}
                    </button>
                  </div>
                  {line.unitNote ? (
                    <span className="font-micro-badge text-micro-badge text-text-muted pl-16">
                      Unit: {line.unitNote}
                    </span>
                  ) : null}
                  {line.discountNote && (
                    <div className="flex items-center gap-1 px-2 py-0.5 bg-warning-surface border border-amber-200 rounded-[6px] w-fit">
                      <Icon name="local_offer" className="text-[12px] text-warning-text" />
                      <span className="font-micro-badge text-micro-badge text-warning-text">
                        {line.discountNote}
                      </span>
                    </div>
                  )}
                </div>
              ))}
              {customCart.map((c) => (
                <div key={c.tempId} className="flex items-center justify-between font-body text-body gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-700 text-[10px] font-body-bold shrink-0">
                      Produk
                    </span>
                    <span className="text-text-secondary truncate">
                      {c.qty}x {c.name}
                    </span>
                  </div>
                  <span className="font-body-bold text-text-primary tabular-nums shrink-0">
                    {formatRupiah(c.price * c.qty)}
                  </span>
                </div>
              ))}
              <div className="h-px bg-border-subtle my-1" />
              <div className="flex items-center justify-between">
                <span className="font-body-bold text-body-bold text-text-primary">
                  Total
                </span>
                <span className="font-headline-2 text-headline-2 text-primary tabular-nums">
                  {formatRupiah(total)}
                </span>
              </div>
              {resolved.some(l => l.customPrice !== undefined) && (
                <div className="flex items-center gap-1.5 px-2.5 py-1.5 bg-warning-surface border border-amber-200 rounded-[8px]">
                  <Icon name="local_offer" className="text-[14px] text-warning-text shrink-0" />
                  <span className="font-caption text-caption text-warning-text">
                    Ada penyesuaian harga. Pastikan sudah disetujui atasan.
                  </span>
                </div>
              )}
            </section>

            {error ? (
              <div className="p-3 rounded-[8px] bg-danger-surface border border-red-200 text-danger-text font-body text-body flex items-center gap-2">
                <Icon name="error" className="text-[20px]" />
                {error}
              </div>
            ) : null}
          </div>

          <div className="fixed bottom-nav-offset left-0 right-0 z-action-bar px-gutter py-3 bg-white/85 backdrop-blur-md border-t border-border-subtle/80 md:sticky md:bottom-0 md:left-auto md:right-auto md:px-4">
            <button
              type="button"
              disabled={submitting || !hasOpenShift}
              onClick={submitOrder}
              className="w-full min-h-[48px] px-4 rounded-[8px] primary-gradient clay-glow hover:opacity-95 text-white font-body-bold text-body-bold flex items-center justify-center gap-2 transition-opacity duration-150 disabled:opacity-50 tabular-nums"
            >
              <Icon name={submitting ? "hourglass_top" : hasOpenShift ? "check_circle" : "lock_clock"} className="text-[20px]" />
              {!hasOpenShift
                ? "Buka Shift Kasir Terlebih Dahulu"
                : submitting
                  ? "Memproses..."
                  : `${startWork ? "Simpan & Kerjakan" : "Simpan Order"} (${formatRupiah(total)})`}
            </button>
          </div>
        </div>
      </div>
    </div>
    </>
  );
}
