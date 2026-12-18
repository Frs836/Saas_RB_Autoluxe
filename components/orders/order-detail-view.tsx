"use client";

import { useCallback, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatDateWib, formatRupiah, formatTimeWib } from "@/lib/format";
import { canvasToWebp, captureSquareCanvas, fileToSquareWebp } from "@/lib/attendance";
import { uploadImageToCloudinary } from "@/lib/cloudinary-upload";
import { createClient } from "@/lib/supabase/client";
import {
  PAYMENT_LABELS,
  isAvailableForSize,
  priceForSize,
  publicTrackingUrl,
  whatsappLink,
  type PosService,
  type VehicleSize,
} from "@/lib/pos";
import { Icon } from "@/components/ui/icon";
import { Modal } from "@/components/ui/modal";
import { OrderPaymentModal } from "@/components/pos/order-payment-modal";
import { FixPaymentMethodModal } from "@/components/pos/fix-payment-method-modal";
import { DeletePermanentOrderModal } from "@/components/pos/delete-permanent-order-modal";
import { WarrantyQrCard } from "@/components/garansi/warranty-qr-card";
import { TrackingQrBadge } from "@/components/garansi/tracking-qr-badge";
import {
  COATING_APPLICATION_AREAS,
  categoryNeedsQc,
  detectOrderServiceCategory,
  isCoatingServiceName,
  type WorkflowStep,
} from "@/lib/coating-passport";
import {
  applyOrderStatusAction,
  advanceHandoverAction,
  advanceOrderWorkflowStepAction,
  updateOrderDetailsAction,
  updateOrderItemsAction,
  type EditableOrderItemInput,
} from "@/app/actions/order-status";

export type InspectionPhoto = {
  id: string;
  phase: "before" | "process" | "after";
  photoPath: string;
  notes: string | null;
  inspectorId: string | null;
  inspectorName: string;
  createdAt: string;
};

export type OrderDetailOrder = {
  id: string;
  orderNumber: string;
  licensePlate: string;
  vehicleModel: string;
  vehicleSize: string;
  customerName: string;
  customerPhone: string | null;
  servicePackage: string;
  status: string;
  totalPrice: number;
  paidAmount?: number;
  paymentMethod: string | null;
  paymentState: string | null;
  trackingToken: string;
  createdAt: string;
  completedAt: string | null;
  cancellationReason: string | null;
  vehicleYearColor?: string | null;
  vin?: string | null;
  initialOdometerKm?: number | null;
  applicationAreas?: string[] | null;
  orderNotes?: string | null;
  workflowSteps?: WorkflowStep[] | null;
  currentStepIndex?: number | null;
  payments?: Array<{
    id: string;
    amount: number;
    paymentMethod: string;
    paymentType: string;
    note: string | null;
    createdAt: string;
  }>;
  createdByName: string;
  items: {
    id?: string;
    serviceId?: string | null;
    name: string;
    price: number;
    quantity: number;
    itemType?: "service" | "custom_product";
    itemNote?: string | null;
  }[];
  team: { id: string; full_name: string; is_lead: boolean }[];
};

export type OrderDetailWarranty = {
  warrantyCode: string;
  startDate: string;
  endDate: string;
  status: string;
  packageTier?: string | null;
  warrantyYears?: number | null;
  applicationAreas?: string[] | null;
  qcByName?: string | null;
};

export type TeamCandidate = { id: string; full_name: string; busy?: boolean };

export type ProductionCostItem = {
  itemName: string;
  quantity: number;
  unit: string;
  unitCost: number;
  costAmount: number;
};

type Props = {
  order: OrderDetailOrder;
  inspections: InspectionPhoto[];
  warranty: OrderDetailWarranty | null;
  origin: string;
  canUpload: boolean;
  canDecideQc: boolean;
  canDeleteAny: boolean;
  canManageTeam: boolean;
  canAddToActiveTeam: boolean;
  teamCandidates: TeamCandidate[];
  viewerId: string;
  branchName: string;
  productionCosts?: ProductionCostItem[];
  canEditDetails?: boolean;
  canEditItems?: boolean;
  canFixPaymentMethod?: boolean;
  canDeletePermanent?: boolean;
  catalogServices?: PosService[];
};

const PHASES = [
  { key: "before", label: "Kondisi Awal", short: "Before", icon: "photo_camera" },
  { key: "process", label: "Proses Pengerjaan", short: "Proses", icon: "handyman" },
  { key: "after", label: "Hasil Akhir", short: "After", icon: "verified" },
] as const;

type PhaseKey = (typeof PHASES)[number]["key"];

const STATUS_META: Record<string, { label: string; cls: string; step: number }> = {
  queued: { label: "Antre", cls: "bg-warning-surface text-warning-text border border-amber-200", step: 0 },
  in_progress: { label: "Dikerjakan", cls: "bg-brand-50 text-primary border border-brand-200", step: 1 },
  qc_review: { label: "Cek QC", cls: "bg-surface-variant text-text-secondary border border-border-subtle", step: 2 },
  completed: { label: "Selesai", cls: "bg-success-surface text-success-text border border-emerald-200", step: 3 },
  menunggu_diambil: { label: "Siap Diambil", cls: "bg-success-surface text-success-text border border-emerald-200", step: 4 },
  diserahkan: { label: "Diserahkan", cls: "bg-success-surface text-success-text border border-emerald-200", step: 5 },
  cancelled: { label: "Dibatalkan", cls: "bg-danger-surface text-danger-text border border-red-200", step: -1 },
};

const STORAGE_PUBLIC_BASE = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/inspection-photos`;

/*
 * Mengubah pesan database menjadi kalimat yang menjelaskan siapa yang boleh
 * mengunggah dan kenapa ditolak.
 *
 * Sebenarnya semua peran punya izin inspection.upload, tetapi server juga
 * memeriksa can_view_order. Owner, maintainer, dan admin kasir boleh mengunggah
 * di order mana pun, sedangkan karyawan hanya boleh di order yang ditugaskan
 * kepadanya. Tanpa keterangan ini, karyawan hanya melihat "Order ini bukan
 * tugas Anda" dan mengira halamannya rusak.
 */
function pesanInspeksi(pesan: string): string {
  if (pesan.includes("bukan tugas Anda")) {
    return "Order ini belum ditugaskan kepada Anda. Minta maintainer menambahkan Anda ke tim order ini lewat tombol Atur Tim. Foto inspeksi hanya bisa diunggah oleh orang yang mengerjakan order tersebut, atau oleh owner, maintainer, dan admin kasir.";
  }
  if (pesan.includes("sedang dikerjakan")) {
    return "Order ini belum berstatus sedang dikerjakan. Mulai kerjakan ordernya dulu lewat tombol Kerjakan, baru foto inspeksi bisa diunggah.";
  }
  if (pesan.includes("wajib diunggah lebih dulu")) {
    return "Foto kondisi awal (sebelum pengerjaan) harus diunggah lebih dulu baru foto berikutnya bisa ditambahkan.";
  }
  if (pesan.includes("minimal 5 karakter")) {
    return "Catatan kondisi kendaraan wajib diisi minimal 5 karakter agar teknisi berikutnya tahu apa yang perlu diperhatikan.";
  }
  if (pesan.includes("Maksimal 5 foto")) {
    return "Sudah ada 5 foto untuk tahap ini. Hapus salah satu bila ingin mengganti.";
  }
  if (pesan.includes("hanya bisa diunggah oleh")) {
    return "Anda masuk dengan akun yang sedang tidak aktif atau sesi sudah kedaluwarsa. Masuk ulang lalu coba lagi.";
  }
  return pesan;
}

export function OrderDetailView({
  order,
  inspections,
  warranty,
  origin,
  canUpload,
  canDecideQc,
  canDeleteAny,
  canManageTeam,
  canAddToActiveTeam,
  teamCandidates,
  viewerId,
  branchName,
  productionCosts = [],
  canEditDetails = false,
  canEditItems = false,
  canFixPaymentMethod = false,
  canDeletePermanent = false,
  catalogServices = [],
}: Props) {
  const router = useRouter();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  /**
   * Blob foto yang sudah diambil. <video> di-unmount begitu preview tampil,
   * jadi submit harus memakai blob ini, bukan videoRef yang sudah null.
   */
  const photoBlobRef = useRef<Blob | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [phase, setPhase] = useState<PhaseKey>("before");
  const [notes, setNotes] = useState("");
  const [cameraOpen, setCameraOpen] = useState(false);
  const [kameraGagal, setKameraGagal] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showPayModal, setShowPayModal] = useState(false);
  const [showFixMethodModal, setShowFixMethodModal] = useState(false);
  const [showDeletePermanentModal, setShowDeletePermanentModal] = useState(false);
  const [fixPaymentTarget, setFixPaymentTarget] = useState<{
    id: string;
    method: string;
    label: string;
  } | null>(null);
  const [editDetailsOpen, setEditDetailsOpen] = useState(false);
  const [editCustName, setEditCustName] = useState(order.customerName ?? "");
  const [editCustPhone, setEditCustPhone] = useState(order.customerPhone ?? "");
  const [editVehModel, setEditVehModel] = useState(order.vehicleModel ?? "");
  const [editPlate, setEditPlate] = useState(order.licensePlate ?? "");
  const [editVehSize, setEditVehSize] = useState(order.vehicleSize ?? "M");
  const [editOrderNotes, setEditOrderNotes] = useState(order.orderNotes ?? "");
  const [editRepriceItems, setEditRepriceItems] = useState(false);
  const [editDetailsBusy, setEditDetailsBusy] = useState(false);
  const [editDetailsError, setEditDetailsError] = useState<string | null>(null);

  function openEditDetailsModal() {
    setEditCustName(order.customerName ?? "");
    setEditCustPhone(order.customerPhone ?? "");
    setEditVehModel(order.vehicleModel ?? "");
    setEditPlate(order.licensePlate ?? "");
    setEditVehSize(order.vehicleSize ?? "M");
    setEditOrderNotes(order.orderNotes ?? "");
    setEditRepriceItems(false);
    setEditDetailsError(null);
    setEditDetailsOpen(true);
  }

  async function saveOrderDetails() {
    setEditDetailsBusy(true);
    setEditDetailsError(null);
    const res = await updateOrderDetailsAction({
      orderId: order.id,
      customerName: editCustName.trim(),
      customerPhone: editCustPhone.trim(),
      vehicleModel: editVehModel.trim(),
      licensePlate: editPlate.trim().toUpperCase(),
      vehicleSize: editVehSize,
      orderNotes: editOrderNotes.trim(),
      repriceItems: editRepriceItems,
    });
    setEditDetailsBusy(false);
    if (!res.ok) {
      setEditDetailsError(res.message);
      return;
    }
    setEditDetailsOpen(false);
    setSuccess("Data identitas & keterangan order diperbarui.");
    router.refresh();
  }

  async function advanceCustomStep(targetIdx: number) {
    setBusy(true);
    setError(null);
    setSuccess(null);
    const res = await advanceOrderWorkflowStepAction(order.id, targetIdx);
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setSuccess(
      res.warrantyCode
        ? `Tahap selesai & Garansi ${res.warrantyCode} terbit.`
        : `Tahap diperbarui ke: ${res.stepLabel ?? "-"}`,
    );
    router.refresh();
  }
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const [teamOpen, setTeamOpen] = useState(false);
  const [teamDraft, setTeamDraft] = useState<string[]>([]);
  const [teamBusy, setTeamBusy] = useState(false);
  const [teamError, setTeamError] = useState<string | null>(null);
  const [addMemberOpen, setAddMemberOpen] = useState(false);
  const [addMemberDraft, setAddMemberDraft] = useState<string[]>([]);
  const [addMemberBusy, setAddMemberBusy] = useState(false);
  const [addMemberError, setAddMemberError] = useState<string | null>(null);
  const [removeMemberBusy, setRemoveMemberBusy] = useState<string | null>(null);

  // Coating Passport modal state
  const [passportOpen, setPassportOpen] = useState(false);
  const [ppYearColor, setPpYearColor] = useState(order.vehicleYearColor ?? "");
  const [ppVin, setPpVin] = useState(order.vin ?? "");
  const [ppOdo, setPpOdo] = useState(order.initialOdometerKm ? String(order.initialOdometerKm) : "");
  const [ppAreas, setPpAreas] = useState<string[]>(order.applicationAreas ?? ["Exterior Body"]);
  const [ppBusy, setPpBusy] = useState(false);
  const isCoatingOrder =
    isCoatingServiceName(order.servicePackage) ||
    order.items.some((it) => isCoatingServiceName(it.name));

  async function saveCoatingPassport() {
    setPpBusy(true);
    setError(null);
    const supabase = createClient();
    const { error: rpcErr } = await (supabase as any).rpc("update_order_coating_passport", {
      p_order_id: order.id,
      p_vehicle_year_color: ppYearColor.trim() || null,
      p_vin: ppVin.trim().toUpperCase() || null,
      p_initial_odometer_km: ppOdo.trim() ? Number(ppOdo.replace(/\D/g, "")) : null,
      p_application_areas: ppAreas.length > 0 ? ppAreas : null,
    });
    setPpBusy(false);
    if (rpcErr) {
      setError(rpcErr.message);
      return;
    }
    setPassportOpen(false);
    setSuccess("Data Coating Passport berhasil disimpan.");
    router.refresh();
  }

  // Modal kirim nota WhatsApp
  const [waModalOpen, setWaModalOpen] = useState(false);
  const [waPhone, setWaPhone] = useState(order.customerPhone ?? "");

  // Modal edit / tambah item order (DP / Bayar Nanti / Add-on tengah jalan)
  const [editItemsOpen, setEditItemsOpen] = useState(false);
  const [draftItems, setDraftItems] = useState<EditableOrderItemInput[]>([]);
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [selectedAddServiceId, setSelectedAddServiceId] = useState("");
  const [customAddName, setCustomAddName] = useState("");
  const [customAddPrice, setCustomAddPrice] = useState("");
  const [customAddQty, setCustomAddQty] = useState("1");
  const [customAddNote, setCustomAddNote] = useState("");

  function openEditItemsModal() {
    setDraftItems(
      order.items.map((it) => ({
        service_id: it.serviceId ?? null,
        is_custom: it.itemType === "custom_product" || !it.serviceId,
        name: it.name,
        price: it.price,
        qty: it.quantity,
        note: it.itemNote ?? undefined,
      })),
    );
    setEditError(null);
    setSelectedAddServiceId("");
    setCustomAddName("");
    setCustomAddPrice("");
    setCustomAddQty("1");
    setCustomAddNote("");
    setEditItemsOpen(true);
  }

  function addCatalogServiceToDraft() {
    const svc = catalogServices.find((s) => s.id === selectedAddServiceId);
    if (!svc) return;
    const svcPrice = priceForSize(svc, order.vehicleSize as VehicleSize);
    setDraftItems((prev) => {
      const idx = prev.findIndex((x) => !x.is_custom && x.service_id === svc.id);
      if (idx >= 0) {
        return prev.map((x, i) => (i === idx ? { ...x, qty: x.qty + 1 } : x));
      }
      return [
        ...prev,
        { service_id: svc.id, is_custom: false, name: svc.name, price: svcPrice, qty: 1 },
      ];
    });
    setSelectedAddServiceId("");
  }

  function addCustomProductToDraft() {
    const name = customAddName.trim();
    const price = Number(customAddPrice.replace(/\D/g, ""));
    const qty = Math.max(1, Number(customAddQty.replace(/\D/g, "")) || 1);
    if (!name || isNaN(price) || price < 0) return;
    setDraftItems((prev) => [
      ...prev,
      {
        service_id: null,
        is_custom: true,
        name,
        price,
        qty,
        note: customAddNote.trim() || undefined,
      },
    ]);
    setCustomAddName("");
    setCustomAddPrice("");
    setCustomAddQty("1");
    setCustomAddNote("");
  }

  async function saveEditedItems() {
    if (draftItems.length === 0) {
      setEditError("Order minimal harus memiliki 1 item pesanan.");
      return;
    }
    setEditBusy(true);
    setEditError(null);
    const res = await updateOrderItemsAction(order.id, draftItems);
    setEditBusy(false);
    if (!res.ok) {
      setEditError(res.message);
      return;
    }
    setEditItemsOpen(false);
    setSuccess("Rincian pesanan & invoice berhasil diperbarui.");
    router.refresh();
  }

  const meta = STATUS_META[order.status] ?? STATUS_META.queued;
  const trackUrl = publicTrackingUrl(order.trackingToken);

  const photoUrl = (path: string) =>
    path.startsWith("http") ? path : `${STORAGE_PUBLIC_BASE}/${path}`;

  const hasBefore = inspections.some((i) => i.phase === "before");

  /*
   * Foto inspeksi mengikuti tahap pengerjaan.
   *
   * Kondisi awal dan proses diambil saat unit masih dikerjakan, karena itu
   * bukti rakitan. Foto hasil akhir baru sah kalau pengerjaan sudah selesai
   * atau unit sudah siap diambil. Mengambil foto "after" saat pekerjaan masih
   * berjalan membuat bukti berantakan dan bercampur dengan pekerjaan yang
   * belum selesai, sehingga keputusan assessor penerbitan garansi ikut
   * bermasalah.
   */
  const pekerjaanBerjalan = order.status === "queued" || order.status === "in_progress";
  const pekerjaanSelesai =
    order.status === "completed" ||
    order.status === "menunggu_diambil" ||
    order.status === "diserahkan";

  const faseBoleh = (key: PhaseKey): boolean => {
    if (key === "after") return pekerjaanSelesai && hasBefore;
    return pekerjaanBerjalan;
  };

  const adaFaseBoleh = PHASES.some((p) => faseBoleh(p.key));

  const grouped = PHASES.map((p) => ({
    ...p,
    photos: inspections
      .filter((i) => i.phase === p.key)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
  }));

  const closeCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setCameraOpen(false);
    setPreview(null);
    // Blob ikut dibuang supaya foto fase sebelumnya tidak ikut terkirim saat
    // teknisi berganti fase atau mengambil ulang foto.
    photoBlobRef.current = null;
  }, []);

  const openCamera = useCallback(async () => {
    setError(null);
    setKameraGagal(false);
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Browser ini tidak mendukung kamera.");
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
        audio: false,
      });
      streamRef.current = stream;
      setCameraOpen(true);
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play();
        }
      });
    } catch (err) {
      /*
       * Kamera tidak selalu bisa dibuka: di komputer tanpa kamera web, saat
       * izin ditolak, atau saat halaman dibuka lewat alamat IP yang bukan
       * konteks aman. Sebelumnya kasus ini hanya menampilkan pesan galat dan
       * membuat teknisi buntu tanpa jalan lain. Sekarang jendela tetap dibuka
       * dengan pemilih berkas, dan alasannya disebutkan.
       */
      setKameraGagal(true);
      setCameraOpen(true);
      setError(
        err instanceof Error && err.name === "NotAllowedError"
          ? "Izin kamera ditolak. Pilih foto dari galeri di bawah, atau izinkan akses kamera lewat pengaturan browser lalu muat ulang halaman ini."
          : "Kamera tidak dapat dibuka di perangkat ini. Pilih foto dari galeri di bawah sebagai pengganti.",
      );
    }
  }, []);

  /*
   * Memilih foto dari berkas perangkat. Jalur ini selalu ada, jadi teknisi
   * tidak pernah kehilangan cara mengirim foto hanya karena kamera bermasalah.
   */
  const pilihBerkas = useCallback(async (file: File) => {
    setError(null);
    try {
      const blob = await fileToSquareWebp(file, 1024, 0.8);
      photoBlobRef.current = blob;
      setPreview(URL.createObjectURL(blob));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal membaca berkas foto.");
    }
  }, []);

  const capture = useCallback(async () => {
    setError(null);
    try {
      if (!videoRef.current) throw new Error("Kamera belum siap.");
      const blob = await canvasToWebp(captureSquareCanvas(videoRef.current, 1024), 0.8);
      photoBlobRef.current = blob;
      setPreview(URL.createObjectURL(blob));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal mengambil foto.");
    }
  }, []);

  const submitInspection = useCallback(async () => {
    setError(null);
    setSuccess(null);
    if (notes.trim().length < 5) {
      setError("Catatan kondisi kendaraan minimal 5 karakter.");
      return;
    }

    setBusy(true);
    try {
      const supabase = createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error("Sesi berakhir. Silakan masuk kembali.");

      // Foto sudah berupa webp persegi sejak capture, jadi blob itu langsung
      // diunggah. Membaca ulang videoRef tidak akan berhasil karena <video>
      // sudah di-unmount begitu preview tampil.
      const blob = photoBlobRef.current;
      if (!blob) throw new Error("Ambil foto inspeksi terlebih dahulu.");

      // Foto inspeksi kini diunggah ke Cloudinary (bucket publik) alih-alih
      // Supabase Storage. Cloudinary mengembalikan URL absolut (https) yang
      // disimpan langsung ke kolom photo_url lewat RPC add_order_inspection;
      // foto lawas berupa path relatif tetap ditangani oleh photoUrl().
      const { secureUrl } = await uploadImageToCloudinary(blob);

      const { error: rpcError } = await supabase.rpc("add_order_inspection", {
        p_order_id: order.id,
        p_phase: phase,
        p_photo_path: secureUrl,
        p_notes: notes.trim(),
      });
      if (rpcError) {
        throw new Error(pesanInspeksi(rpcError.message));
      }

      setNotes("");
      closeCamera();
      setSuccess("Foto inspeksi tersimpan.");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal menyimpan inspeksi.");
    } finally {
      setBusy(false);
    }
  }, [closeCamera, notes, order.id, phase, router]);

  async function changeStatus(next: string) {
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      // Tahap serah terima punya jalurnya sendiri, karena transisinya bukan
      // keputusan QC melainkan catatan dari fisik kendaraan.
      const serahTerima = next === "menunggu_diambil" || next === "diserahkan";
      type OrderStatus = "queued" | "in_progress" | "qc_review" | "completed" | "cancelled" | "menunggu_diambil" | "diserahkan";
      let result;
      if (serahTerima) {
        result = await advanceHandoverAction(order.id, next as "menunggu_diambil" | "diserahkan");
      } else {
        result = await applyOrderStatusAction(order.id, next as OrderStatus);
      }
      if (!result.ok) throw new Error(result.message);

      setSuccess(
        next === "completed"
          ? "QC disetujui."
          : next === "in_progress"
            ? "Order dikembalikan ke teknisi untuk dikerjakan ulang."
            : "Status order diperbarui.",
      );
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal mengubah status.");
    } finally {
      setBusy(false);
    }
  }

  async function simpanTim() {
    if (teamBusy) return;
    setTeamBusy(true);
    setTeamError(null);
    try {
      const supabase = createClient();
      const { error: rpcError } = await supabase.rpc("set_order_team", {
        p_order_id: order.id,
        p_profile_ids: teamDraft,
      });
      if (rpcError) throw new Error(rpcError.message);
      setTeamOpen(false);
      setSuccess(
        teamDraft.length === 0
          ? "Tim teknisi dikosongkan."
          : `Tim teknisi diperbarui (${teamDraft.length} orang).`,
      );
      router.refresh();
    } catch (err) {
      setTeamError(err instanceof Error ? err.message : "Gagal menyimpan tim.");
    } finally {
      setTeamBusy(false);
    }
  }

  async function tambahAnggota() {
    if (addMemberBusy || addMemberDraft.length === 0) return;
    setAddMemberBusy(true);
    setAddMemberError(null);
    try {
      const supabase = createClient();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { error } = await (supabase as any).rpc("add_order_team_member", {
        p_order_id: order.id,
        p_profile_ids: addMemberDraft,
      });
      if (error) throw new Error(error.message);
      setAddMemberOpen(false);
      setAddMemberDraft([]);
      setSuccess(`${addMemberDraft.length} anggota ditambahkan ke tim.`);
      router.refresh();
    } catch (err) {
      setAddMemberError(err instanceof Error ? err.message : "Gagal menambah anggota.");
    } finally {
      setAddMemberBusy(false);
    }
  }

  async function lepasAnggota(profileId: string, namaAnggota: string) {
    const alasan = window.prompt(`Alasan melepas ${namaAnggota} dari tim:`, "Pindah ke unit lain");
    if (alasan === null) return;
    setRemoveMemberBusy(profileId);
    try {
      const supabase = createClient();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { error } = await (supabase as any).rpc("remove_order_team_member", {
        p_order_id: order.id,
        p_profile_id: profileId,
        p_reason: alasan.trim() || "Dilepas dari tim",
      });
      if (error) throw new Error(error.message);
      setSuccess(`${namaAnggota} dilepas dari tim.`);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal melepas anggota.");
    } finally {
      setRemoveMemberBusy(null);
    }
  }

  async function deletePhoto(id: string) {
    setBusy(true);
    setError(null);
    try {
      const supabase = createClient();
      const { error: rpcError } = await supabase.rpc("delete_order_inspection", {
        p_inspection_id: id,
      });
      if (rpcError) throw new Error(rpcError.message);
      setSuccess("Foto dihapus.");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal menghapus foto.");
    } finally {
      setBusy(false);
    }
  }

  const primaryActions: { label: string; icon: string; status: string; cls: string }[] = [];
  // Pengerjaan wajib punya teknisi. Tombol Mulai Pengerjaan dimatikan dan
  // alasannya ditulis, karena server juga akan menolak permintaannya.
  const butuhTeknisi = order.status === "queued" && order.team.length === 0;

  // Deteksi kategori layanan - selaras 100% dengan SQL (membaca service_package & semua item)
  const detectedCat = detectOrderServiceCategory(
    order.servicePackage,
    order.items.map((it) => it.name),
  );
  type ServiceCat = "coating_graphene"|"coating_premium"|"coating_light"|"detailing_full"|"detailing_polish"|"detailing_interior"|"wash_premium"|"wash_super"|"wash_jamur"|"wash_basic";
  const serviceCategory = (
    detectedCat === "coating_graphene"
      ? "coating_graphene"
      : detectedCat === "coating_premium"
        ? "coating_premium"
        : detectedCat === "coating_light"
          ? "coating_light"
          : detectedCat === "detailing" || detectedCat === "maintenance_coating"
            ? "detailing_full"
            : detectedCat === "wash_premium"
              ? "wash_premium"
              : "wash_basic"
  ) as ServiceCat;

  // ATURAN RESMI: Hanya COATING yang wajib QC & Garansi!
  const needsQc = categoryNeedsQc(detectedCat);
  const hasWarranty = categoryNeedsQc(detectedCat);

  const catLabel =
    serviceCategory.startsWith("coating") ? "Coating" :
    serviceCategory.startsWith("detailing") ? "Detailing" :
    serviceCategory === "wash_premium" ? "Premium Wash" :
    serviceCategory === "wash_super" ? "Super Wash" :
    serviceCategory === "wash_jamur" ? "Jamur Kaca" : "Wash";

  const catIcon =
    serviceCategory.startsWith("coating") ? "auto_awesome" :
    serviceCategory.startsWith("detailing") ? "healing" : "water_drop";

  const catColor =
    serviceCategory.startsWith("coating") ? "bg-purple-50 text-purple-700" :
    serviceCategory.startsWith("detailing") ? "bg-orange-50 text-orange-700" :
    "bg-brand-50 text-brand-700";

  // Progress steps
  type ProgressStep = { key: string; label: string; icon: string };
  const PTAIL: ProgressStep[] = [
    { key: "menunggu_pembayaran", label: "Bayar", icon: "payments" },
    { key: "menunggu_diambil",    label: "Siap Diambil", icon: "local_shipping" },
    { key: "diserahkan",          label: hasWarranty ? "Diserahkan + Garansi" : "Diserahkan", icon: "verified" },
  ];

  const progressSteps: ProgressStep[] =
    serviceCategory === "wash_basic" ? [
      {key:"queued",label:"Antre",icon:"schedule"},
      {key:"in_progress",label:"Pencucian",icon:"water_drop"},
      {key:"completed",label:"Pengeringan",icon:"task_alt"},
      ...PTAIL,
    ] : serviceCategory === "wash_super" ? [
      {key:"queued",label:"Antre",icon:"schedule"},
      {key:"in_progress",label:"Pencucian",icon:"water_drop"},
      {key:"completed",label:"Waxing & Pengeringan",icon:"task_alt"},
      ...PTAIL,
    ] : serviceCategory === "wash_premium" ? [
      {key:"queued",label:"Antre",icon:"schedule"},
      {key:"in_progress",label:"Pencucian",icon:"water_drop"},
      {key:"completed",label:"Waxing → Quick Polish",icon:"task_alt"},
      ...PTAIL,
    ] : serviceCategory === "wash_jamur" ? [
      {key:"queued",label:"Antre",icon:"schedule"},
      {key:"in_progress",label:"Pencucian",icon:"water_drop"},
      {key:"completed",label:"Treatment Jamur Kaca",icon:"task_alt"},
      ...PTAIL,
    ] : serviceCategory === "detailing_polish" ? [
      {key:"queued",label:"Antre",icon:"schedule"},
      {key:"in_progress",label:"Paint Correction / Poles",icon:"healing"},
      {key:"completed",label:"Poles Selesai",icon:"task_alt"},
      ...PTAIL,
    ] : serviceCategory === "detailing_interior" ? [
      {key:"queued",label:"Antre",icon:"schedule"},
      {key:"in_progress",label:"Interior Deep Clean",icon:"healing"},
      {key:"completed",label:"Interior Selesai",icon:"task_alt"},
      ...PTAIL,
    ] : serviceCategory === "detailing_full" ? [
      {key:"queued",label:"Antre",icon:"schedule"},
      {key:"in_progress",label:"Interior + Polish + Detail",icon:"healing"},
      {key:"completed",label:"Detailing Selesai",icon:"task_alt"},
      ...PTAIL,
    ] : serviceCategory === "coating_light" ? [
      {key:"queued",label:"Antre & Checking",icon:"schedule"},
      {key:"in_progress",label:"Poles → Coating → Glass",icon:"auto_awesome"},
      {key:"qc_review",label:"QC",icon:"fact_check"},
      {key:"completed",label:"Finishing",icon:"task_alt"},
      ...PTAIL,
    ] : serviceCategory === "coating_premium" ? [
      {key:"queued",label:"Antre & Checking",icon:"schedule"},
      {key:"in_progress",label:"Engine Bay → Interior → Poles → Coating",icon:"auto_awesome"},
      {key:"qc_review",label:"QC",icon:"fact_check"},
      {key:"completed",label:"Finishing",icon:"task_alt"},
      ...PTAIL,
    ] : [
      // coating_graphene
      {key:"queued",label:"Antre & Checking",icon:"schedule"},
      {key:"in_progress",label:"Engine Bay → Wheel/Rim → Poles → Coating → Glass",icon:"auto_awesome"},
      {key:"qc_review",label:"QC",icon:"fact_check"},
      {key:"completed",label:"Finishing",icon:"task_alt"},
      ...PTAIL,
    ];

  const currentStepIdx = progressSteps.findIndex((s) => s.key === order.status);

  if (order.status === "queued" && canUpload) {
    primaryActions.push({
      label: "Mulai Pengerjaan",
      icon: "play_arrow",
      status: "in_progress",
      cls: "bg-primary text-white",
    });
  }
  if (order.status === "in_progress" && canUpload) {
    if (!needsQc) {
      // Wash & Detailing: selesaikan langsung tanpa QC
      primaryActions.push({
        label: `Selesaikan (${catLabel} Selesai)`,
        icon: "task_alt",
        status: "completed",
        cls: "bg-success-base text-white",
      });
    } else {
      // Hanya Coating: ajukan QC
      primaryActions.push({
        label: `Ajukan QC ${catLabel}`,
        icon: "fact_check",
        status: "qc_review",
        cls: "bg-primary text-white",
      });
    }
  }
  if (order.status === "completed") {
    primaryActions.push({
      label: "Tandai Menunggu Diambil",
      icon: "hourglass_top",
      status: "menunggu_diambil",
      cls: "bg-warning-base text-white",
    });
  }
  if (order.status === "menunggu_diambil") {
    primaryActions.push({
      label: "Kendaraan Sudah Diserahkan",
      icon: "task_alt",
      status: "diserahkan",
      cls: "bg-success-base text-white",
    });
  }
  if (order.status === "qc_review") {
    // Jika order non-coating terlanjur berada di qc_review, izinkan langsung diselesaikan
    if (!needsQc && canUpload) {
      primaryActions.push({
        label: `Selesaikan (${catLabel} Selesai)`,
        icon: "task_alt",
        status: "completed",
        cls: "bg-success-base text-white",
      });
    }
    if (canDecideQc) {
      primaryActions.push({
        label: "QC Lulus",
        icon: "verified",
        status: "completed",
        cls: "bg-success-base text-white hover:opacity-90",
      });
      primaryActions.push({
        label: "Revisi QC",
        icon: "undo",
        status: "in_progress",
        cls: "bg-warning-surface text-warning-text border border-amber-200",
      });
    }
  }

  const actionControls = (primaryActions.length > 0 || canUpload) && (
    <div className="flex flex-col gap-2.5">
      {error ? (
        <p className="p-2.5 rounded-[8px] bg-danger-surface border border-red-200 text-danger-text font-caption text-caption flex items-center gap-1.5">
          <Icon name="error" className="text-[16px] shrink-0" />
          <span>{error}</span>
        </p>
      ) : null}
      {success ? (
        <p className="p-2.5 rounded-[8px] bg-success-surface border border-emerald-200 text-success-text font-caption text-caption flex items-center gap-1.5">
          <Icon name="check_circle" className="text-[16px] shrink-0" />
          <span>{success}</span>
        </p>
      ) : null}

      {primaryActions.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {(() => {
            const steps = Array.isArray(order.workflowSteps) ? order.workflowSteps : [];
            const curIdx = Math.min(Math.max(0, order.currentStepIndex ?? 0), Math.max(0, steps.length - 1));
            const nextStep = steps.length > 0 && curIdx + 1 < steps.length ? steps[curIdx + 1] : null;
            if (order.status === "in_progress" && nextStep && (nextStep.phase === "in_progress" || nextStep.phase === "qc_review" || nextStep.phase === "completed")) {
              return (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void advanceCustomStep(curIdx + 1)}
                  className="flex-1 min-w-[140px] min-h-[44px] py-2.5 px-3 rounded-[8px] font-body-bold text-body-bold flex items-center justify-center gap-1.5 transition-colors duration-150 disabled:opacity-50 bg-primary text-white"
                >
                  <Icon name={nextStep.phase === "qc_review" ? "fact_check" : "arrow_forward"} className="text-[18px]" />
                  Lanjut: {nextStep.label}
                </button>
              );
            }
            return primaryActions.map((action) => (
              <button
                key={action.status}
                type="button"
                disabled={busy || (butuhTeknisi && action.status === "in_progress")}
                title={
                  butuhTeknisi && action.status === "in_progress"
                    ? "Pilih teknisi dulu lewat tombol Atur Tim."
                    : undefined
                }
                onClick={() => changeStatus(action.status)}
                className={`flex-1 min-w-[140px] min-h-[44px] py-2.5 px-3 rounded-[8px] font-body-bold text-body-bold flex items-center justify-center gap-1.5 transition-colors duration-150 disabled:opacity-50 ${action.cls}`}
              >
                <Icon name={action.icon} className="text-[18px]" />
                {action.label}
              </button>
            ));
          })()}
        </div>
      ) : null}

      {(order.paymentState === "unpaid" || order.paymentState === "partial") &&
        order.status !== "cancelled" &&
        order.status !== "diserahkan" ? (
          <>
            <button
              type="button"
              onClick={() => setShowPayModal(true)}
              className="w-full min-h-[44px] py-2.5 px-3 rounded-[8px] bg-amber-600 hover:bg-amber-700 text-white font-body-bold text-body-bold flex items-center justify-center gap-1.5 transition-colors"
            >
              <Icon name="payments" className="text-[18px]" />
              Terima Pembayaran ({formatRupiah(Math.max(0, order.totalPrice - (order.paidAmount ?? 0)))})
            </button>
            <OrderPaymentModal
              order={
                showPayModal
                  ? {
                      id: order.id,
                      order_number: order.orderNumber,
                      license_plate: order.licensePlate,
                      vehicle_model: order.vehicleModel,
                      service_package: order.servicePackage,
                      customer_name: order.customerName,
                      total_price: order.totalPrice,
                      paid_amount: order.paidAmount ?? 0,
                      payment_state: order.paymentState,
                    }
                  : null
              }
              onClose={() => setShowPayModal(false)}
              onSuccess={() => router.refresh()}
            />
          </>
        ) : null}

      {butuhTeknisi ? (
        <p className="px-1 font-caption text-caption text-warning-text flex items-center gap-1">
          <Icon name="info" className="text-[16px] shrink-0" />
          Pilih minimal satu teknisi lewat Atur Tim sebelum memulai pengerjaan.
        </p>
      ) : null}

      {canUpload && !cameraOpen && adaFaseBoleh ? (
        <button
          type="button"
          onClick={() => {
            setPhase(pekerjaanSelesai && hasBefore ? "after" : "before");
            void openCamera();
          }}
          className="w-full min-h-[44px] py-2.5 rounded-[8px] bg-brand-50 hover:bg-brand-100 text-primary flex items-center justify-center gap-2 border border-brand-200 transition-colors duration-150 font-body-bold text-body-bold"
        >
          <Icon name="add_a_photo" className="text-[20px]" />
          Tambah Foto Inspeksi
        </button>
      ) : null}

      {canUpload && !cameraOpen && !adaFaseBoleh ? (
        <p className="font-caption text-caption text-text-muted text-center py-1">
          {order.status === "cancelled"
            ? "Order dibatalkan, inspeksi foto sudah tidak dibuka."
            : "Foto kondisi awal diambil saat pengerjaan berjalan. Foto hasil akhir dibuka setelah pengerjaan selesai."}
        </p>
      ) : null}
    </div>
  );

  return (
    <div className="flex flex-col w-full min-h-screen">
      <div className="sticky top-0 z-40 bg-white/80 backdrop-blur-md border-b border-border-subtle/80 shadow-[0_2px_10px_rgba(15,23,42,0.04)] pt-safe lg:pt-2">
        <div className="h-14 px-gutter lg:px-6 flex items-center gap-3">
          <button
            type="button"
            onClick={() => router.back()}
            aria-label="Kembali ke antrean"
            className="w-11 h-11 rounded-[8px] bg-surface-variant hover:bg-border-subtle flex items-center justify-center text-text-primary transition-colors duration-150"
          >
            <Icon name="arrow_back" className="text-[22px]" />
          </button>
          <div className="flex flex-col min-w-0">
            <span className="font-headline-2 text-headline-2 text-text-primary font-mono">
              {order.orderNumber}
            </span>
            <span className="font-caption text-caption text-text-muted truncate">
              {branchName}
            </span>
          </div>
          <span
            className={`ml-auto px-2.5 py-0.5 rounded-[6px] font-caption text-caption ${meta.cls}`}
          >
            {meta.label}
          </span>
        </div>
      </div>

      <div className="px-gutter py-4 lg:px-6 lg:py-6 pb-48 lg:pb-8 flex flex-col gap-4 lg:grid lg:grid-cols-2 lg:gap-6 lg:items-start">
        {/* Left column: order info + items + photos */}
        <div className="lg:col-span-1 flex flex-col gap-4">
        <section className="clay-card rounded-[10px] p-4 flex flex-col gap-3">
          <div className="flex items-start gap-3">
            <div className="w-12 h-12 rounded-[8px] bg-surface-variant flex items-center justify-center shrink-0 text-primary">
              <Icon name={(order.vehicleSize ?? "").startsWith("Motor") ? "two_wheeler" : "directions_car"} className="text-[26px]" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="font-headline-2 text-headline-2 text-text-primary truncate">
                  {order.vehicleModel}
                </h1>
                <span className="font-micro-badge text-micro-badge px-2 py-0.5 rounded-[6px] bg-surface-variant border border-border-subtle text-text-secondary font-mono shrink-0">
                  {order.licensePlate}
                </span>
              </div>
              <p className="font-caption text-caption text-primary mt-0.5 truncate">
                {order.servicePackage}
              </p>
              <p className="font-caption text-caption text-text-muted mt-0.5 truncate">
                {order.customerName}
                {order.customerPhone ? ` - ${order.customerPhone}` : ""}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-[8px] bg-surface-variant border border-border-subtle px-3 py-2.5">
              <p className="font-caption text-caption text-text-muted">Total</p>
              <p className="font-headline-2 text-headline-2 text-primary tabular-nums">
                {formatRupiah(order.totalPrice)}
              </p>
            </div>
            <div className="rounded-[8px] bg-surface-variant border border-border-subtle px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="font-caption text-caption text-text-muted">Pembayaran</p>
                {canFixPaymentMethod && order.paymentState !== "unpaid" && order.status !== "cancelled" ? (
                  <button
                    type="button"
                    onClick={() => setShowFixMethodModal(true)}
                    className="font-micro-badge text-micro-badge text-primary hover:underline"
                  >
                    Ubah Metode
                  </button>
                ) : null}
              </div>
              <p className="font-body-bold text-body-bold text-text-primary">
                {order.paymentState === "unpaid"
                  ? "Belum dibayar"
                  : (PAYMENT_LABELS[order.paymentMethod ?? ""] ?? "-")}
              </p>
              <FixPaymentMethodModal
                order={
                  showFixMethodModal
                    ? {
                        id: order.id,
                        order_number: order.orderNumber,
                        payment_method: fixPaymentTarget?.method ?? order.paymentMethod,
                        paymentId: fixPaymentTarget?.id ?? null,
                        paymentLabel: fixPaymentTarget?.label ?? null,
                      }
                    : null
                }
                onClose={() => {
                  setShowFixMethodModal(false);
                  setFixPaymentTarget(null);
                }}
                onSuccess={() => router.refresh()}
              />
            </div>
          </div>

          {order.orderNotes ? (
            <div className="p-3 rounded-[8px] bg-amber-50/90 border border-amber-200 flex items-start gap-2">
              <Icon name="notes" className="text-[18px] text-amber-700 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="font-caption text-[11px] font-body-bold uppercase tracking-wider text-amber-800">
                  Keterangan Order
                </p>
                <p className="font-body text-[13px] text-amber-950 whitespace-pre-wrap">
                  {order.orderNotes}
                </p>
              </div>
            </div>
          ) : null}

          {Array.isArray(order.payments) && order.payments.length > 0 ? (
            <div className="p-3 rounded-[8px] bg-surface-container-low border border-border flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="font-caption text-[11px] font-body-bold uppercase tracking-wider text-text-secondary flex items-center gap-1">
                  <Icon name="receipt_long" className="text-[15px] text-primary" />
                  Riwayat Pembayaran Bertahap ({order.payments.length}x)
                </span>
                <span className="font-caption text-[11px] text-text-muted tabular-nums">
                  Masuk: {formatRupiah(order.paidAmount ?? 0)}
                </span>
              </div>
              <div className="flex flex-col gap-1.5">
                {order.payments.map((pay, idx) => {
                  const typeLabel =
                    pay.paymentType === "dp"
                      ? "DP"
                      : pay.paymentType === "pelunasan"
                        ? "Pelunasan"
                        : `Termin #${idx + 1}`;
                  const methodLabel = PAYMENT_LABELS[pay.paymentMethod] ?? pay.paymentMethod;
                  return (
                    <div
                      key={pay.id}
                      className="flex items-center justify-between gap-2 text-[12px] py-1.5 px-2.5 rounded-[6px] bg-surface border border-border-subtle"
                    >
                      <div className="min-w-0">
                        <p className="font-body-bold text-text-primary truncate">
                          {typeLabel} • {methodLabel}
                        </p>
                        <p className="font-caption text-[11px] text-text-muted">
                          {formatDateWib(pay.createdAt)} {formatTimeWib(pay.createdAt)} WIB
                          {pay.note ? ` • ${pay.note}` : ""}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-body-bold text-success-text tabular-nums">
                          {formatRupiah(pay.amount)}
                        </span>
                        {canFixPaymentMethod && order.status !== "cancelled" ? (
                          <button
                            type="button"
                            onClick={() => {
                              setFixPaymentTarget({
                                id: pay.id,
                                method: pay.paymentMethod,
                                label: `${typeLabel} (${formatRupiah(pay.amount)})`,
                              });
                              setShowFixMethodModal(true);
                            }}
                            className="px-2 py-1 rounded bg-brand-50 border border-brand-200 text-primary text-[11px] font-body-bold hover:bg-brand-100"
                          >
                            Ubah
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {order.items.length > 0 ? (
            <div className="flex flex-col gap-1.5 pt-1">
              {order.items.map((item, idx) => (
                <div
                  key={item.id ?? `${item.name}-${idx}`}
                  className="flex items-center justify-between gap-2 font-body text-body"
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    {item.itemType === "custom_product" && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-700 text-[10px] font-body-bold shrink-0">
                        Produk
                      </span>
                    )}
                    <span className="text-text-secondary truncate">
                      {item.quantity}x {item.name}
                    </span>
                  </div>
                  <span className="text-text-primary font-body-bold shrink-0 tabular-nums">
                    {formatRupiah(item.price * item.quantity)}
                  </span>
                </div>
              ))}
            </div>
          ) : null}

          {(canEditDetails || canEditItems || canDeletePermanent) && (
            <div className="pt-1 flex flex-wrap gap-2">
              {canEditDetails && order.status !== "cancelled" && (
                <button
                  type="button"
                  onClick={openEditDetailsModal}
                  className="min-h-[38px] px-3 rounded-[8px] bg-brand-50 border border-brand-200 hover:bg-brand-100 text-primary font-caption text-caption font-body-bold flex items-center gap-1.5 transition-colors"
                >
                  <Icon name="edit" className="text-[17px]" />
                  Edit Data Order
                </button>
              )}
              {canEditItems && order.status !== "cancelled" && order.status !== "diserahkan" && (
                <button
                  type="button"
                  onClick={openEditItemsModal}
                  className="min-h-[38px] px-3 rounded-[8px] bg-amber-50 border border-amber-200 hover:bg-amber-100 text-amber-800 font-caption text-caption font-body-bold flex items-center gap-1.5 transition-colors"
                >
                  <Icon name="edit_note" className="text-[17px]" />
                  Edit / Tambah Item &amp; Add-on Invoice
                </button>
              )}
              {canDeletePermanent && (
                <button
                  type="button"
                  onClick={() => setShowDeletePermanentModal(true)}
                  className="min-h-[38px] px-3 rounded-[8px] bg-danger-surface border border-red-200 hover:bg-red-100 text-danger-text font-caption text-caption font-body-bold flex items-center gap-1.5 transition-colors"
                >
                  <Icon name="delete_forever" className="text-[17px]" />
                  Hapus Permanen Order
                </button>
              )}
            </div>
          )}

          {productionCosts && productionCosts.length > 0 ? (
            <div className="mt-2 p-3 rounded-[8px] bg-brand-50 border border-brand-200 flex flex-col gap-2">
              <div className="flex items-center justify-between text-caption font-bold text-text-primary">
                <span className="flex items-center gap-1.5">
                  <Icon name="science" className="text-[16px] text-primary" />
                  Modal Bahan Terpakai (HPP)
                </span>
                <span className="text-danger-text tabular-nums">
                  {formatRupiah(productionCosts.reduce((acc, c) => acc + c.costAmount, 0))}
                </span>
              </div>
              <div className="flex flex-col gap-1 text-xs">
                {productionCosts.map((c, i) => (
                  <div key={i} className="flex items-center justify-between text-text-secondary">
                    <span className="truncate">{c.quantity} {c.unit} {c.itemName}</span>
                    <span className="text-text-primary font-medium shrink-0 tabular-nums">{formatRupiah(c.costAmount)}</span>
                  </div>
                ))}
              </div>
              <div className="pt-1.5 border-t border-brand-200 flex items-center justify-between text-xs font-semibold text-success-text tabular-nums">
                <span>Margin Kotor Jasa:</span>
                <span>
                  {formatRupiah(order.totalPrice - productionCosts.reduce((acc, c) => acc + c.costAmount, 0))} (
                  {order.totalPrice > 0
                    ? Math.round(((order.totalPrice - productionCosts.reduce((acc, c) => acc + c.costAmount, 0)) / order.totalPrice) * 100)
                    : 0}
                  %)
                </span>
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {order.team.length > 0 ? (
              order.team.map((m) => (
                <div key={m.id} className="flex items-center gap-1.5">
                  <span className="px-2 py-1 rounded-[6px] bg-surface-variant border border-border-subtle text-text-secondary font-caption text-caption flex items-center gap-1">
                    {m.is_lead && <Icon name="star" className="text-[12px] text-primary" />}
                    {m.full_name}
                  </span>
                  {canAddToActiveTeam && ["in_progress", "qc_review"].includes(order.status) && order.team.length > 1 && (
                    <button
                      type="button"
                      disabled={removeMemberBusy === m.id}
                      onClick={() => void lepasAnggota(m.id, m.full_name)}
                      title={`Lepas ${m.full_name} dari tim`}
                      className="w-7 h-7 rounded-[6px] bg-danger-surface border border-red-200 text-danger-text flex items-center justify-center hover:opacity-85 transition-opacity disabled:opacity-50"
                    >
                      <Icon name="close" className="text-[14px]" />
                    </button>
                  )}
                </div>
              ))
            ) : (
              <span className="px-2 py-1 rounded-[6px] bg-surface-variant border border-border-subtle text-text-secondary font-caption text-caption">
                Belum ada teknisi
              </span>
            )}
            {canManageTeam ? (
              <button
                type="button"
                onClick={() => {
                  setTeamDraft(order.team.map((m) => m.id));
                  setTeamError(null);
                  setTeamOpen(true);
                }}
                className="min-h-[36px] px-3 rounded-[8px] bg-brand-50 border border-brand-200 hover:bg-brand-100 text-primary font-caption text-caption flex items-center gap-1 transition-colors duration-150"
              >
                <Icon name="group_add" className="text-[16px]" />
                Atur Tim
              </button>
            ) : null}
            {canAddToActiveTeam && ["in_progress", "qc_review"].includes(order.status) && (
              <button
                type="button"
                onClick={() => { setAddMemberDraft([]); setAddMemberError(null); setAddMemberOpen(true); }}
                className="min-h-[36px] px-3 rounded-[8px] bg-success-surface border border-emerald-200 text-success-text font-caption text-caption flex items-center gap-1 hover:opacity-90 transition-opacity"
              >
                <Icon name="person_add" className="text-[16px]" />
                Tambah Anggota
              </button>
            )}
            <span className="px-2 py-1 rounded-[6px] bg-surface-variant border border-border-subtle text-text-secondary font-caption text-caption tabular-nums">
              Dibuat {formatDateWib(order.createdAt)} {formatTimeWib(order.createdAt)}
            </span>
          </div>

          <div className="flex gap-2 flex-wrap">
            <Link
              href={`/invoice/${order.id}`}
              className="min-h-[44px] px-3 py-2 rounded-[8px] bg-primary hover:bg-primary-hover text-white font-caption text-caption flex items-center gap-1 transition-colors duration-150"
            >
              <Icon name="description" className="text-[16px]" />
              {order.paymentState === "partial"
                ? "Cetak Invoice DP"
                : order.paymentState === "paid" && (hasWarranty || warranty)
                  ? "Invoice & Garansi PDF"
                  : "Invoice PDF"}
            </Link>
            <a
              href={trackUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[44px] px-3 py-2 rounded-[8px] bg-brand-50 border border-brand-200 hover:bg-brand-100 text-primary font-caption text-caption flex items-center gap-1 transition-colors duration-150"
            >
              <Icon name="link" className="text-[16px]" />
              Lacak Pelanggan
            </a>
            <button
              type="button"
              onClick={() => {
                setWaPhone(order.customerPhone ?? "");
                setWaModalOpen(true);
              }}
              className="min-h-[44px] px-3 py-2 rounded-[8px] bg-success-surface border border-emerald-200 text-success-text font-caption text-caption flex items-center gap-1 hover:opacity-90 transition-opacity"
            >
              <Icon name="chat" className="text-[16px]" />
              Kirim Nota WA
            </button>
          </div>

          {/* Modal Kirim Nota WA */}
          {waModalOpen && (
            <Modal
              open={waModalOpen}
              onClose={() => setWaModalOpen(false)}
              title="Kirim Nota ke WhatsApp"
            >
              <label className="flex flex-col gap-1">
                <span className="font-caption text-caption text-text-secondary">Nomor WhatsApp Pelanggan</span>
                <input
                  type="tel"
                  inputMode="tel"
                  value={waPhone}
                  onChange={(e) => setWaPhone(e.target.value)}
                  placeholder="08123456789"
                  className="h-11 px-3 rounded-[8px] border border-border-strong bg-surface font-body text-body text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-accent"
                />
                <span className="font-micro-badge text-micro-badge text-text-muted">Format: 08xxxxxxxxxx</span>
              </label>
              <div className="p-3 rounded-xl bg-surface-container-low">
                <p className="font-caption text-caption text-text-muted">Isi nota yang akan dikirim:</p>
                <p className="font-body text-body text-text-primary mt-1 text-sm whitespace-pre-wrap">
                  {`✅ ${order.orderNumber} - ${order.vehicleModel} (${order.licensePlate})\n` +
                   `📋 ${order.servicePackage}\n` +
                   `💰 ${formatRupiah(order.totalPrice)}\n` +
                   `🔗 Lacak: ${trackUrl}`}
                </p>
              </div>
              <a
                href={waPhone.trim() ? whatsappLink(
                  waPhone.trim(),
                  `Halo, ini nota pengerjaan kendaraan Anda di RB AUTOLUXE:\n\n` +
                  `✅ No. Order: ${order.orderNumber}\n` +
                  `🚗 Kendaraan: ${order.vehicleModel} (${order.licensePlate})\n` +
                  `📋 Layanan: ${order.servicePackage}\n` +
                  `💰 Total: ${formatRupiah(order.totalPrice)}\n` +
                  `📊 Status: ${meta.label}\n\n` +
                  `🔗 Lacak pengerjaan: ${trackUrl}\n\n` +
                  `Terima kasih telah mempercayakan kendaraan Anda kepada kami! 🙏`
                ) : "#"}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => { if (!waPhone.trim()) { e.preventDefault(); return; } setWaModalOpen(false); }}
                className={`w-full py-3 rounded-xl font-body-bold text-body-bold flex items-center justify-center gap-2 transition-transform ${
                  waPhone.trim() ? "bg-whatsapp text-white shadow-[0_8px_20px_-6px_rgba(37,211,102,0.6)]" : "bg-surface-container text-text-muted opacity-60"
                }`}
              >
                <Icon name="chat" className="text-[20px]" />
                Buka WhatsApp
              </a>
            </Modal>
          )}

          {order.cancellationReason ? (
            <p className="font-caption text-caption text-danger-text">
              Alasan pembatalan: {order.cancellationReason}
            </p>
          ) : null}
        </section>

        </div>{/* end left column */}

        {/* Right column: progress timeline + actions (sticky on desktop) */}
        <div className="lg:col-span-1 flex flex-col gap-4 lg:sticky lg:top-20">

        {/* Action controls - desktop only (card in sidebar) */}
        {actionControls ? (
          <section className="hidden lg:block clay-card p-4">
            {actionControls}
          </section>
        ) : null}

        {/* Progress bar adaptif per jenis layanan */}
        {order.status !== "cancelled" && (
          <section className="clay-card p-4 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <h2 className="font-headline-2 text-headline-2 text-text-primary">Progres Pengerjaan</h2>
              <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-micro-badge text-micro-badge ${catColor}`}>
                <Icon name={catIcon} className="text-[12px]" />
                {catLabel}
              </span>
            </div>
            <ol className="flex flex-col">
              {progressSteps.map((step, idx) => {
                const done   = currentStepIdx >= 0 && idx < currentStepIdx;
                const active = idx === currentStepIdx;
                const reached = done || active;
                const isLast = idx === progressSteps.length - 1;
                return (
                  <li key={step.key} className="flex gap-3">
                    <div className="flex flex-col items-center">
                      <span className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 font-micro-badge text-micro-badge ${
                        active  ? "primary-gradient text-on-primary"
                        : done  ? "bg-success-surface text-success-text"
                        : "bg-surface-container text-text-muted"
                      }`}>
                        <Icon name={done ? "check" : step.icon} className="text-[16px]" />
                      </span>
                      {!isLast && (
                        <span className={`w-0.5 flex-1 min-h-[20px] ${done ? "bg-success-base" : "bg-surface-container"}`} />
                      )}
                    </div>
                    <div className="pb-4">
                      <p className={`font-caption text-caption ${reached ? "text-text-primary font-semibold" : "text-text-muted"}`}>
                        {step.label}
                      </p>
                      {active && (
                        <span className="font-micro-badge text-micro-badge text-brand-600">● Sedang berlangsung</span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>
        )}
        </div>{/* end right column */}

        {/* Inspection photos: lg goes back to left column (auto-placed by grid) */}
        <section className="clay-card p-4 flex flex-col gap-3 lg:col-span-1">
          <div className="flex items-center justify-between">
            <h2 className="font-headline-2 text-headline-2 text-text-primary">
              Inspeksi &amp; Sertifikat
            </h2>
            <span className="font-caption text-caption text-text-muted">
              {inspections.length} foto
            </span>
          </div>

          {order.trackingToken ? (
            <TrackingQrBadge trackingToken={order.trackingToken} compact />
          ) : null}

          {warranty ? (
            <WarrantyQrCard
              warrantyCode={warranty.warrantyCode}
              startDate={warranty.startDate}
              endDate={warranty.endDate}
              status={warranty.status}
              packageTier={warranty.packageTier}
              warrantyYears={warranty.warrantyYears}
              applicationAreas={warranty.applicationAreas ?? order.applicationAreas}
              qcByName={warranty.qcByName}
            />
          ) : null}

          {isCoatingOrder ? (
            <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/40 px-3 py-2.5 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="font-caption font-semibold text-text-primary flex items-center gap-1.5">
                  <Icon name="verified_user" className="text-[16px] text-primary" />
                  Coating Passport
                </p>
                <p className="font-micro-badge text-micro-badge text-text-secondary truncate">
                  {[
                    order.vehicleYearColor || "Thn/Warna -",
                    order.initialOdometerKm ? `${order.initialOdometerKm.toLocaleString("id-ID")} km` : "Odo -",
                    order.vin ? `VIN: ${order.vin}` : null,
                  ]
                    .filter(Boolean)
                    .join(" • ")}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPassportOpen(true)}
                className="shrink-0 px-2.5 py-1.5 rounded-lg bg-white border border-indigo-200 text-indigo-800 text-[11px] font-semibold hover:bg-indigo-50"
              >
                {order.vehicleYearColor || order.vin || order.initialOdometerKm ? "Ubah" : "Lengkapi"}
              </button>
            </div>
          ) : null}

          {passportOpen ? (
            <Modal open={passportOpen} onClose={() => setPassportOpen(false)} title="Data Coating Passport">
              <div className="flex flex-col gap-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <label className="flex flex-col gap-1">
                    <span className="font-caption text-caption text-text-secondary">Tahun &amp; Warna</span>
                    <input
                      value={ppYearColor}
                      onChange={(e) => setPpYearColor(e.target.value)}
                      placeholder="cth. 2023 Hitam Metalik"
                      className="h-10 px-3 rounded-[8px] border border-border-strong bg-surface font-body text-body text-text-primary"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="font-caption text-caption text-text-secondary">Odometer Awal (KM)</span>
                    <input
                      value={ppOdo}
                      onChange={(e) => setPpOdo(e.target.value.replace(/\D/g, ""))}
                      inputMode="numeric"
                      placeholder="cth. 12500"
                      className="h-10 px-3 rounded-[8px] border border-border-strong bg-surface font-body text-body text-text-primary"
                    />
                  </label>
                </div>
                <label className="flex flex-col gap-1">
                  <span className="font-caption text-caption text-text-secondary">No. Rangka (VIN)</span>
                  <input
                    value={ppVin}
                    onChange={(e) => setPpVin(e.target.value.toUpperCase())}
                    placeholder="cth. MHF..."
                    className="h-10 px-3 rounded-[8px] border border-border-strong bg-surface font-mono text-body text-text-primary uppercase"
                  />
                </label>
                <div className="flex flex-col gap-1.5">
                  <span className="font-caption text-caption text-text-secondary">Area Aplikasi</span>
                  <div className="flex flex-wrap gap-1.5">
                    {COATING_APPLICATION_AREAS.map((area) => {
                      const active = ppAreas.includes(area);
                      return (
                        <button
                          key={area}
                          type="button"
                          onClick={() =>
                            setPpAreas((prev) =>
                              prev.includes(area) ? prev.filter((a) => a !== area) : [...prev, area],
                            )
                          }
                          className={`px-2.5 py-1.5 rounded-[8px] text-[12px] font-medium border ${
                            active
                              ? "bg-primary text-white border-primary"
                              : "bg-surface text-text-secondary border-border-strong"
                          }`}
                        >
                          {area}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setPassportOpen(false)}
                    className="px-4 py-2 rounded-[8px] border border-border-strong text-text-secondary text-[13px] font-medium"
                  >
                    Batal
                  </button>
                  <button
                    type="button"
                    disabled={ppBusy}
                    onClick={saveCoatingPassport}
                    className="px-4 py-2 rounded-[8px] primary-gradient text-white text-[13px] font-semibold disabled:opacity-50"
                  >
                    {ppBusy ? "Menyimpan..." : "Simpan Passport"}
                  </button>
                </div>
              </div>
            </Modal>
          ) : null}

          <div className="flex gap-2">
            {PHASES.map((p) => {
              const count = inspections.filter((i) => i.phase === p.key).length;
              return (
                <div
                  key={p.key}
                  className="flex-1 rounded-xl bg-surface-container-low px-2 py-2 text-center"
                >
                  <p className="font-micro-badge text-micro-badge text-text-muted uppercase">
                    {p.short}
                  </p>
                  <p className="font-headline-1 text-headline-1 text-text-primary">
                    {count}
                  </p>
                </div>
              );
            })}
          </div>

          {grouped.map((group) => (
            <div key={group.key} className="flex flex-col gap-2">
              <div className="flex items-center gap-1.5">
                <Icon name={group.icon} className="text-[16px] text-brand-600" />
                <span className="font-caption text-caption font-semibold text-text-primary">
                  {group.label}
                </span>
                {!hasBefore && group.key === "after" ? (
                  <span className="font-micro-badge text-micro-badge text-warning-text">
                    perlu foto awal dulu
                  </span>
                ) : null}
              </div>

              {group.photos.length === 0 ? (
                <p className="font-caption text-caption text-text-muted pl-1">
                  Belum ada foto pada tahap ini.
                </p>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  {group.photos.map((photo) => (
                    <div
                      key={photo.id}
                      className="rounded-2xl overflow-hidden bg-surface-container"
                    >
                      {brokenImages[photo.id] ? (
                        <div className="aspect-[4/3] flex flex-col items-center justify-center gap-1 text-text-muted">
                          <Icon name="broken_image" className="text-[22px]" />
                          <span className="font-micro-badge text-micro-badge text-center px-2">
                            Foto tidak tersedia
                          </span>
                        </div>
                      ) : (
                        <img
                          src={photoUrl(photo.photoPath)}
                          alt={`${group.label} - ${photo.notes ?? order.licensePlate}`}
                          onError={() =>
                            setBrokenImages((prev) => ({ ...prev, [photo.id]: true }))
                          }
                          className="aspect-[4/3] w-full object-cover"
                          loading="lazy"
                        />
                      )}
                      <div className="px-2 py-1.5 bg-surface">
                        <p className="font-caption text-caption text-text-secondary line-clamp-2">
                          {photo.notes ?? "-"}
                        </p>
                        <div className="flex items-center justify-between gap-1 mt-0.5">
                          <span className="font-micro-badge text-micro-badge text-text-muted truncate">
                            {photo.inspectorName}
                          </span>
                          {(canDeleteAny || photo.inspectorId === viewerId) &&
                          order.status !== "completed" ? (
                            <button
                              type="button"
                              onClick={() => deletePhoto(photo.id)}
                              disabled={busy}
                              aria-label="Hapus foto"
                              className="text-danger-text disabled:opacity-50"
                            >
                              <Icon name="delete" className="text-[15px]" />
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </section>
      </div>

      {/* Mobile floating action bar (hidden on desktop - shown in right column card) */}
      {actionControls ? (
        <div className="lg:hidden fixed bottom-nav-offset left-0 right-0 z-action-bar px-gutter pb-3 pt-3 bg-surface/95 backdrop-blur-md border-t border-outline-variant">
          {actionControls}
        </div>
      ) : null}

      <Modal open={teamOpen} onClose={() => setTeamOpen(false)} title="Atur Tim Teknisi">
          <div className="flex flex-col gap-3">

            <p className="font-caption text-caption text-text-muted">
              Pilih karyawan lapangan yang mengerjakan order ini. Orang pertama
              menjadi lead dan tercatat sebagai petugas order.
            </p>

            {teamError ? (
              <p className="p-2 rounded-xl bg-danger-surface text-danger-text font-caption text-caption">
                {teamError}
              </p>
            ) : null}

            {teamCandidates.length === 0 ? (
              <p className="font-body text-body text-text-secondary">
                Belum ada karyawan aktif di cabang order ini.
              </p>
            ) : (
              <div className="flex flex-col gap-1">
                {teamCandidates.map((candidate) => {
                  const selected = teamDraft.includes(candidate.id);
                  const isLead = teamDraft[0] === candidate.id;
                  const locked = Boolean(candidate.busy) && !selected;
                  return (
                    <button
                      key={candidate.id}
                      type="button"
                      disabled={locked}
                      title={
                        locked
                          ? "Sedang mengerjakan unit lain. Selesaikan unit itu dulu."
                          : undefined
                      }
                      onClick={() =>
                        setTeamDraft((prev) =>
                          prev.includes(candidate.id)
                            ? prev.filter((id) => id !== candidate.id)
                            : [...prev, candidate.id],
                        )
                      }
                      className={`min-h-12 px-3 rounded-xl flex items-center gap-2 text-left ${
                        selected
                          ? "bg-brand-50 text-brand-700"
                          : locked
                            ? "bg-surface-container-low text-text-muted opacity-60"
                            : "bg-surface-container-low text-text-secondary"
                      }`}
                    >
                      <Icon
                        name={selected ? "check_box" : "check_box_outline_blank"}
                        className="text-[20px]"
                      />
                      <span className="font-body text-body flex-1 truncate">
                        {candidate.full_name}
                        {locked ? " (sibuk)" : ""}
                      </span>
                      {isLead ? (
                        <span className="font-micro-badge text-micro-badge px-1.5 py-0.5 rounded bg-brand-500 text-white">
                          Lead
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            )}

            {teamCandidates.some((c) => c.busy) ? (
              <p className="font-caption text-caption text-text-muted">
                Teknisi bertanda sibuk sedang mengerjakan unit lain dan baru bisa dipilih
                setelah unit itu selesai.
              </p>
            ) : null}

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setTeamOpen(false)}
                className="flex-1 h-12 rounded-xl bg-surface-container text-text-secondary font-body-bold text-body-bold"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={() => void simpanTim()}
                disabled={teamBusy}
                className="flex-1 h-12 rounded-xl bg-primary text-white font-body-bold text-body-bold disabled:opacity-60"
              >
                {teamBusy ? "Menyimpan..." : "Simpan Tim"}
              </button>
            </div>
          </div>
        </Modal>

      <Modal open={addMemberOpen} onClose={() => setAddMemberOpen(false)} title="Tambah Anggota Tim">
          <div className="flex flex-col gap-3">
            <p className="font-caption text-caption text-text-muted">
              Order {order.orderNumber} sedang dikerjakan. Pilih teknisi yang akan ditambahkan ke tim.
            </p>
            {addMemberError && (
              <p className="p-2 rounded-xl bg-danger-surface text-danger-text font-caption text-caption">{addMemberError}</p>
            )}
            <div className="flex flex-col gap-1">
              {teamCandidates
                .filter(c => !order.team.some(m => m.id === c.id))
                .map(candidate => {
                  const selected = addMemberDraft.includes(candidate.id);
                  return (
                    <button
                      key={candidate.id}
                      type="button"
                      disabled={Boolean(candidate.busy)}
                      onClick={() => setAddMemberDraft(prev =>
                        prev.includes(candidate.id)
                          ? prev.filter(id => id !== candidate.id)
                          : [...prev, candidate.id]
                      )}
                      className={`flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl transition-colors text-left ${
                        selected ? "bg-primary text-white" :
                        candidate.busy ? "bg-surface-container-low text-text-muted opacity-60 cursor-not-allowed" :
                        "bg-surface-container-low text-text-secondary"
                      }`}
                    >
                      <span className="font-body text-body truncate">{candidate.full_name}</span>
                      {candidate.busy && <span className="font-micro-badge text-micro-badge bg-warning-surface text-warning-text px-2 py-0.5 rounded-full shrink-0">Sibuk</span>}
                      {selected && <Icon name="check_circle" className="text-[20px] text-white shrink-0" />}
                    </button>
                  );
                })
              }
            </div>
            <div className="flex gap-3 pt-1">
              <button type="button" onClick={() => setAddMemberOpen(false)} className="flex-1 h-12 rounded-xl bg-surface-container text-text-secondary font-body-bold text-body-bold">Batal</button>
              <button type="button" onClick={() => void tambahAnggota()} disabled={addMemberBusy || addMemberDraft.length === 0} className="flex-1 h-12 rounded-xl bg-primary text-white font-body-bold text-body-bold disabled:opacity-60">
                {addMemberBusy ? "Menambahkan..." : `Tambah ${addMemberDraft.length > 0 ? addMemberDraft.length + " Orang" : ""}`}
              </button>
            </div>
          </div>
        </Modal>

      {editItemsOpen && (
        <Modal
          open={editItemsOpen}
          onClose={() => !editBusy && setEditItemsOpen(false)}
          title="Edit / Tambah Item Pesanan"
        >
          <div className="flex flex-col gap-4 max-h-[75vh] overflow-y-auto pr-0.5">
            {editError && (
              <div className="p-2.5 rounded-[8px] bg-danger-surface border border-red-200 text-danger-text text-[12px]">
                {editError}
              </div>
            )}

            <div className="flex flex-col gap-2">
              <span className="font-body-bold text-[13px] text-text-primary">
                Daftar Item Saat Ini
              </span>
              {draftItems.map((it, idx) => (
                <div
                  key={`${it.name}-${idx}`}
                  className="p-2.5 rounded-[8px] border border-border bg-surface-container-low/50 flex flex-col gap-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        {it.is_custom && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-700 text-[10px] font-body-bold">
                            Produk
                          </span>
                        )}
                        <span className="font-body-bold text-[13px] text-text-primary truncate">
                          {it.name}
                        </span>
                      </div>
                      <span className="font-caption text-[11px] text-text-muted">
                        Subtotal: {formatRupiah(it.price * it.qty)}
                      </span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          setDraftItems((prev) =>
                            prev
                              .map((x, i) => (i === idx ? { ...x, qty: x.qty - 1 } : x))
                              .filter((x) => x.qty > 0),
                          )
                        }
                        className="w-8 h-8 rounded-[6px] border border-border bg-surface flex items-center justify-center"
                      >
                        <Icon name="remove" className="text-[16px]" />
                      </button>
                      <span className="w-6 text-center font-body-bold text-[13px] tabular-nums">
                        {it.qty}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setDraftItems((prev) =>
                            prev.map((x, i) => (i === idx ? { ...x, qty: x.qty + 1 } : x)),
                          )
                        }
                        className="w-8 h-8 rounded-[6px] bg-primary text-white flex items-center justify-center"
                      >
                        <Icon name="add" className="text-[16px]" />
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      inputMode="numeric"
                      value={String(it.price)}
                      onChange={(e) => {
                        const val = Number(e.target.value.replace(/\D/g, "")) || 0;
                        setDraftItems((prev) =>
                          prev.map((x, i) =>
                            i === idx ? { ...x, price: val, custom_price: val } : x,
                          ),
                        );
                      }}
                      placeholder="Harga (Rp)"
                      className="h-8 px-2 rounded-[6px] border border-border bg-surface text-[12px] tabular-nums"
                    />
                    <input
                      type="text"
                      value={it.note ?? ""}
                      onChange={(e) =>
                        setDraftItems((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, note: e.target.value } : x)),
                        )
                      }
                      placeholder="Catatan item"
                      className="h-8 px-2 rounded-[6px] border border-border bg-surface text-[12px]"
                    />
                  </div>
                </div>
              ))}
            </div>

            {catalogServices.length > 0 && (
              <div className="flex flex-col gap-2 pt-2 border-t border-border-subtle">
                <span className="font-body-bold text-[12px] text-text-secondary">
                  + Tambah Layanan Katalog ({order.vehicleSize})
                </span>
                <div className="flex gap-2">
                  <select
                    value={selectedAddServiceId}
                    onChange={(e) => setSelectedAddServiceId(e.target.value)}
                    className="flex-1 h-10 px-2.5 rounded-[8px] border border-border bg-surface text-[13px] text-text-primary"
                  >
                    <option value="">-- Pilih layanan / jasa tambahan --</option>
                    {catalogServices
                      .filter((s) => isAvailableForSize(s, order.vehicleSize as VehicleSize))
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({formatRupiah(priceForSize(s, order.vehicleSize as VehicleSize))})
                        </option>
                      ))}
                  </select>
                  <button
                    type="button"
                    disabled={!selectedAddServiceId}
                    onClick={addCatalogServiceToDraft}
                    className="h-10 px-3 rounded-[8px] bg-brand-50 border border-brand-200 text-primary font-body-bold text-[12px] disabled:opacity-50"
                  >
                    Tambah
                  </button>
                </div>
              </div>
            )}

            <div className="flex flex-col gap-2 pt-2 border-t border-border-subtle">
              <span className="font-body-bold text-[12px] text-text-secondary">
                + Tambah Produk / Barang Luar Katalog
              </span>
              <div className="grid grid-cols-3 gap-2">
                <input
                  type="text"
                  value={customAddName}
                  onChange={(e) => setCustomAddName(e.target.value)}
                  placeholder="Nama (misal: Lem 3M)"
                  className="col-span-2 h-9 px-2.5 rounded-[8px] border border-border bg-surface text-[13px]"
                />
                <input
                  type="text"
                  inputMode="numeric"
                  value={customAddPrice}
                  onChange={(e) => setCustomAddPrice(e.target.value)}
                  placeholder="Harga (Rp)"
                  className="h-9 px-2.5 rounded-[8px] border border-border bg-surface text-[13px] tabular-nums"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <input
                  type="text"
                  inputMode="numeric"
                  value={customAddQty}
                  onChange={(e) => setCustomAddQty(e.target.value)}
                  placeholder="Qty"
                  className="h-9 px-2.5 rounded-[8px] border border-border bg-surface text-[13px] tabular-nums"
                />
                <input
                  type="text"
                  value={customAddNote}
                  onChange={(e) => setCustomAddNote(e.target.value)}
                  placeholder="Catatan opsional"
                  className="col-span-2 h-9 px-2.5 rounded-[8px] border border-border bg-surface text-[13px]"
                />
              </div>
              <button
                type="button"
                disabled={!customAddName.trim() || customAddPrice.trim() === ""}
                onClick={addCustomProductToDraft}
                className="h-9 px-3 rounded-[8px] bg-amber-50 border border-amber-200 text-amber-800 font-body-bold text-[12px] disabled:opacity-50"
              >
                + Masukkan Produk ke Daftar
              </button>
            </div>

            {(() => {
              const newTotal = draftItems.reduce((s, it) => s + it.price * it.qty, 0);
              const paid = order.paidAmount ?? 0;
              const remaining = Math.max(0, newTotal - paid);
              return (
                <div className="p-3 rounded-[8px] bg-surface-container-low border border-border flex flex-col gap-1 text-[13px]">
                  <div className="flex justify-between">
                    <span className="text-text-secondary">Total Tagihan Baru</span>
                    <span className="font-body-bold text-primary tabular-nums">{formatRupiah(newTotal)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-text-secondary">Sudah Dibayar (DP)</span>
                    <span className="font-body-bold text-success-text tabular-nums">{formatRupiah(paid)}</span>
                  </div>
                  <div className="flex justify-between pt-1 border-t border-border-subtle">
                    <span className="font-body-bold text-text-primary">Sisa Tagihan</span>
                    <span className="font-body-bold text-danger-text tabular-nums">{formatRupiah(remaining)}</span>
                  </div>
                </div>
              );
            })()}

            <div className="flex gap-2 justify-end pt-1">
              <button
                type="button"
                disabled={editBusy}
                onClick={() => setEditItemsOpen(false)}
                className="h-10 px-4 rounded-[8px] border border-border text-text-secondary font-body-bold text-[13px]"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={editBusy || draftItems.length === 0}
                onClick={saveEditedItems}
                className="h-10 px-4 rounded-[8px] primary-gradient text-white font-body-bold text-[13px] disabled:opacity-50"
              >
                {editBusy ? "Menyimpan..." : "Simpan & Update Invoice"}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {editDetailsOpen && (
        <Modal
          open={editDetailsOpen}
          onClose={() => !editDetailsBusy && setEditDetailsOpen(false)}
          title={`Edit Data Order ${order.orderNumber}`}
        >
          <div className="flex flex-col gap-3 max-h-[75vh] overflow-y-auto pr-0.5">
            {editDetailsError && (
              <div className="p-2.5 rounded-[8px] bg-danger-surface border border-red-200 text-danger-text text-[12px]">
                {editDetailsError}
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <label className="flex flex-col gap-1">
                <span className="font-caption text-caption text-text-secondary">Nama Pelanggan</span>
                <input
                  value={editCustName}
                  onChange={(e) => setEditCustName(e.target.value)}
                  className="h-10 px-3 rounded-[8px] border border-border-strong bg-surface text-[13px]"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-caption text-caption text-text-secondary">No. WhatsApp</span>
                <input
                  value={editCustPhone}
                  onChange={(e) => setEditCustPhone(e.target.value)}
                  className="h-10 px-3 rounded-[8px] border border-border-strong bg-surface text-[13px]"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-caption text-caption text-text-secondary">Model Kendaraan</span>
                <input
                  value={editVehModel}
                  onChange={(e) => setEditVehModel(e.target.value)}
                  className="h-10 px-3 rounded-[8px] border border-border-strong bg-surface text-[13px]"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-caption text-caption text-text-secondary">Plat Nomor</span>
                <input
                  value={editPlate}
                  onChange={(e) => setEditPlate(e.target.value.toUpperCase())}
                  className="h-10 px-3 rounded-[8px] border border-border-strong bg-surface font-mono text-[13px] uppercase"
                />
              </label>
            </div>
            <label className="flex flex-col gap-1">
              <span className="font-caption text-caption text-text-secondary">Ukuran Kendaraan</span>
              <select
                value={editVehSize}
                onChange={(e) => setEditVehSize(e.target.value)}
                className="h-10 px-3 rounded-[8px] border border-border-strong bg-surface text-[13px]"
              >
                {["S", "M", "L", "XL", "Motor S", "Motor M", "Motor L", "Motor XL"].map((sz) => (
                  <option key={sz} value={sz}>
                    {sz}
                  </option>
                ))}
              </select>
            </label>
            {order.status !== "diserahkan" && (
              <label className="flex items-center gap-2 text-[12px] text-text-secondary">
                <input
                  type="checkbox"
                  checked={editRepriceItems}
                  onChange={(e) => setEditRepriceItems(e.target.checked)}
                  className="w-4 h-4 rounded text-primary"
                />
                Hitung ulang harga layanan katalog sesuai ukuran kendaraan baru
              </label>
            )}
            <label className="flex flex-col gap-1">
              <span className="font-caption text-caption text-text-secondary">Keterangan / Catatan Order</span>
              <textarea
                rows={2}
                value={editOrderNotes}
                onChange={(e) => setEditOrderNotes(e.target.value)}
                placeholder="Catatan khusus order..."
                className="px-3 py-2 rounded-[8px] border border-border-strong bg-surface text-[13px] resize-none"
              />
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={editDetailsBusy}
                onClick={() => setEditDetailsOpen(false)}
                className="px-4 py-2 rounded-[8px] border border-border-strong text-text-secondary text-[13px] font-medium"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={editDetailsBusy}
                onClick={() => void saveOrderDetails()}
                className="px-4 py-2 rounded-[8px] primary-gradient text-white text-[13px] font-semibold disabled:opacity-50"
              >
                {editDetailsBusy ? "Menyimpan..." : "Simpan Data Order"}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {showDeletePermanentModal && (
        <DeletePermanentOrderModal
          order={{
            id: order.id,
            order_number: order.orderNumber,
            license_plate: order.licensePlate,
            vehicle_model: order.vehicleModel,
            service_package: order.servicePackage,
            status: order.status,
          }}
          onClose={() => setShowDeletePermanentModal(false)}
          onSuccess={() => {
            router.replace("/pos/orders");
            router.refresh();
          }}
        />
      )}

      {cameraOpen ? (
        <div className="fixed inset-0 z-[60] bg-black/70 backdrop-blur-sm flex flex-col items-center justify-center gap-3 p-6">
          <div className="flex gap-2 w-full max-w-[420px]">
            {PHASES.map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => {
                  photoBlobRef.current = null;
                  setPreview(null);
                  setPhase(p.key);
                }}
                disabled={!faseBoleh(p.key)}
                className={`flex-1 py-2 rounded-xl font-caption text-caption flex items-center justify-center gap-1 disabled:opacity-40 ${
                  phase === p.key
                    ? "bg-brand-50 text-white"
                    : "bg-white/5 border border-white/10"
                }`}
              >
                {p.short}
              </button>
            ))}
          </div>

          <label className="w-full max-w-[420px]">
            <span className="sr-only">Catatan kondisi kendaraan</span>
            <input
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Catatan kondisi kendaraan (minimal 5 karakter)"
              className="w-full h-12 px-3 rounded-xl bg-white/5 text-white font-body text-body outline-none placeholder:text-white/50 border border-white/10"
            />
          </label>

          {preview ? (
            <img
              src={preview}
              alt="Pratinjau foto inspeksi"
              className="w-full max-w-[420px] aspect-square object-cover rounded-[10px]"
            />
          ) : kameraGagal ? (
            /*
             * Kamera tidak hidup, dulu tampilkan kotak video hitam yang
             * tidak pernah berisi apa pun dan tombol jepret yang tidak
             * melakukan apa-apa. Sekarang jelas keadaannya.
             */
            <div className="w-full max-w-[420px] aspect-square rounded-[10px] bg-white/10 flex flex-col items-center justify-center gap-2 px-gutter text-center">
              <Icon name="no_photography" className="text-[40px] text-white/70" />
              <span className="font-caption text-caption text-white/80">
                Kamera tidak aktif. Pilih foto dari perangkat di bawah.
              </span>
            </div>
          ) : (
            <video
              ref={videoRef}
              playsInline
              muted
              className="w-full max-w-[420px] aspect-square object-cover rounded-[10px]"
            />
          )}

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={closeCamera}
              className="h-12 px-5 rounded-full bg-white/15 text-white font-body-bold text-body-bold"
            >
              Batal
            </button>

            {preview ? (
              <button
                type="button"
                onClick={submitInspection}
                disabled={busy}
                className="h-12 px-6 rounded-full bg-success-base text-white font-body-bold text-body-bold disabled:opacity-60"
              >
                {busy ? "Menyimpan..." : "Simpan Foto"}
              </button>
            ) : (
              <>
                {!kameraGagal ? (
                  <button
                    type="button"
                    onClick={capture}
                    disabled={busy}
                    aria-label="Ambil foto"
                    className="h-14 w-14 rounded-full bg-brand-100/50 border2 border-brand-200/50 flex items-center justify-center clay-glow disabled:opacity-60"
                  >
                    <Icon name="photo_camera" className="text-[28px]" />
                  </button>
                ) : null}

                {/*
                 * Jalur kedua selalu ada. Atribut capture membuat perangkat
                 * seluler membuka kamera, sementara di komputer ia membuka
                 * pemilih berkas.
                 */}
                <label className="h-12 px-5 rounded-full bg-white/15 text-white font-body-bold text-body-bold flex items-center gap-2 cursor-pointer transition-transform">
                  <Icon name="photo_library" className="text-[20px]" />
                  Pilih Foto
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    className="sr-only"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (file) void pilihBerkas(file);
                    }}
                  />
                </label>
              </>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
