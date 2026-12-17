import { NextRequest, NextResponse } from "next/server";
import QRCode from "qrcode";
import { adminClient } from "@/lib/supabase/admin";
import { generateInvoiceSvg, type SvgInvoiceData } from "@/lib/invoice-svg";
import { buildTrackingQrValue, buildWarrantyQrValue } from "@/lib/coating-passport";

export const runtime = "nodejs";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const download = req.nextUrl.searchParams.get("download") === "1";
    const stageParam = req.nextUrl.searchParams.get("stage");

    const db = adminClient();

    // 1. Cari order berdasarkan id, tracking_token, atau order_number
    let query = db
      .from("orders")
      .select("id, order_number, branch_id, customer_name, customer_phone, license_plate, vehicle_model, vehicle_size, service_package, total_price, paid_amount, payment_method, payment_state, status, tracking_token, created_at, completed_at, paid_at");

    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);

    if (isUuid) {
      query = query.or(`id.eq.${id},tracking_token.eq.${id}`);
    } else {
      query = query.or(`order_number.eq.${id},tracking_token.eq.${id}`);
    }

    let { data: order, error } = await query.maybeSingle();

    if (error || !order) {
      // Coba cari jika id adalah invoice_id
      if (isUuid) {
        const { data: inv } = await db
          .from("invoices")
          .select("order_id")
          .eq("id", id)
          .maybeSingle();
        if (inv?.order_id) {
          const { data: ord } = await db
            .from("orders")
            .select("id, order_number, branch_id, customer_name, customer_phone, license_plate, vehicle_model, vehicle_size, service_package, total_price, paid_amount, payment_method, payment_state, status, tracking_token, created_at, completed_at, paid_at")
            .eq("id", inv.order_id)
            .maybeSingle();
          order = ord;
        }
      }
    }

    if (!order) {
      return new NextResponse("Order atau Invoice tidak ditemukan", { status: 404 });
    }

    // 2. Ambil data cabang, item order, riwayat pembayaran & garansi
    const [branchRes, itemsRes, paymentsRes, warrantyRes] = await Promise.all([
      db.from("branches").select("branch_name, address").eq("id", order.branch_id).maybeSingle(),
      (db as any).from("order_items").select("item_name, quantity, price").eq("order_id", order.id),
      db.from("order_payments").select("amount, payment_method, payment_type, created_at").eq("order_id", order.id).order("created_at", { ascending: true }),
      db.from("warranties").select("warranty_code").eq("order_id", order.id).maybeSingle(),
    ]);

    const branch = branchRes.data;
    const orderItems: any[] = itemsRes.data ?? [];
    const payments: any[] = paymentsRes.data ?? [];

    const totalPrice = Number(order.total_price) || 0;
    const dpPayment = payments.find((p: any) => p.payment_type === "dp");
    const pelunasanPayment = payments.find((p: any) => p.payment_type === "pelunasan");
    const totalPaid =
      order.payment_state === "paid"
        ? totalPrice
        : Number(order.paid_amount ?? payments.reduce((s: number, p: any) => s + Number(p.amount ?? 0), 0));

    const isDpView = stageParam === "dp" || (stageParam !== "pelunasan" && order.payment_state === "partial");
    const dpAmount = dpPayment ? Number(dpPayment.amount) : isDpView ? totalPaid : 0;
    const balanceDue = isDpView
      ? Math.max(0, totalPrice - dpAmount)
      : order.payment_state === "paid"
        ? 0
        : Math.max(0, totalPrice - totalPaid);

    const activePaymentMethod = isDpView
      ? dpPayment?.payment_method || order.payment_method || "cash"
      : pelunasanPayment?.payment_method || order.payment_method || "cash";

    const stageLabel = isDpView
      ? "INVOICE DP / TANDA MASUK"
      : order.payment_state === "paid"
        ? dpAmount > 0
          ? "INVOICE PELUNASAN (LUNAS)"
          : "INVOICE PEMBAYARAN (LUNAS)"
        : "TAGIHAN / BELUM BAYAR";

    const trackingToken = (order as any).tracking_token as string | null;
    const warrantyCode = !isDpView && order.payment_state === "paid"
      ? (warrantyRes.data?.warranty_code ?? null)
      : null;

    const [trackingQrDataUrl, warrantyQrDataUrl] = await Promise.all([
      trackingToken
        ? QRCode.toDataURL(buildTrackingQrValue(trackingToken), { width: 180, margin: 1 })
        : Promise.resolve(null),
      warrantyCode
        ? QRCode.toDataURL(buildWarrantyQrValue(warrantyCode), { width: 180, margin: 1 })
        : Promise.resolve(null),
    ]);

    const svgData: SvgInvoiceData = {
      orderId: order.id,
      orderNumber: order.order_number,
      invoiceNumber: `INV-${order.order_number}`,
      invoiceStageLabel: stageLabel,
      createdAt: order.created_at,
      paidAt: isDpView ? dpPayment?.created_at || order.created_at : order.paid_at,
      completedAt: order.completed_at,
      customerName: order.customer_name || "Pelanggan Terhormat",
      customerPhone: order.customer_phone || "-",
      customerAddress: "-",
      vehicleModel: order.vehicle_model || "-",
      licensePlate: order.license_plate || "-",
      vehicleSize: order.vehicle_size || "L",
      servicePackage: order.service_package || "Layanan Detailing",
      totalPrice,
      downPayment: dpAmount,
      balanceDue,
      paymentMethod: activePaymentMethod,
      paymentState: isDpView ? "partial" : order.payment_state,
      branchName: branch?.branch_name || "RB AUTOLUXE",
      branchAddress: branch?.address || "JL. PALANGKARAYA, TUGU, KEC. CIMANGGIS, DEPOK",
      hotline: "0813 2150 0974",
      trackingToken,
      trackingQrDataUrl,
      warrantyCode,
      warrantyQrDataUrl,
      items: orderItems.map((itm: any) => ({
        name: itm.item_name || "Layanan",
        size: order.vehicle_size || "L",
        quantity: Number(itm.quantity) || 1,
        price: Number(itm.price) || 0,
        total: (Number(itm.quantity) || 1) * (Number(itm.price) || 0),
      })),
    };

    const svgContent = generateInvoiceSvg(svgData);

    const headers = new Headers();
    headers.set("Content-Type", "image/svg+xml; charset=utf-8");
    headers.set("Cache-Control", "no-cache, no-store, must-revalidate");

    const filename = `Invoice-${order.order_number}.svg`;
    if (download) {
      headers.set("Content-Disposition", `attachment; filename="${filename}"`);
    } else {
      headers.set("Content-Disposition", `inline; filename="${filename}"`);
    }

    return new NextResponse(svgContent, {
      status: 200,
      headers,
    });
  } catch (err: any) {
    console.error("[api/invoice/svg] Error:", err);
    return new NextResponse(`Gagal generate invoice SVG: ${err?.message || "Unknown error"}`, { status: 500 });
  }
}
