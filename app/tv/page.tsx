import { createClient } from "@/lib/supabase/server";
import { TvBoardClient, type TvOrderCard } from "@/components/tv/tv-board-client";

export const dynamic = "force-dynamic";
export const metadata = { title: "TV Status Antrean - RB AUTOLUXE" };

export default async function TvDisplayPage({
  searchParams,
}: {
  searchParams: Promise<{ branch?: string; token?: string }>;
}) {
  const { branch, token } = await searchParams;
  const supabase = await createClient();

  if (!branch || !token) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex flex-col items-center justify-center p-6 text-center gap-3">
        <h1 className="text-2xl font-black">Layar TV Ruang Tunggu RB AUTOLUXE</h1>
        <p className="text-slate-400 max-w-md text-sm">
          Buka halaman ini menggunakan URL lengkap dari menu{" "}
          <b>Pengaturan Alarm &amp; TV Board</b> (`?branch=...&amp;token=...`).
        </p>
      </div>
    );
  }

  const { data } = await (supabase as any).rpc("get_tv_board_orders", {
    p_branch_id: branch,
    p_token: token,
  });

  if (!data?.authorized) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex flex-col items-center justify-center p-6 text-center gap-3">
        <h1 className="text-2xl font-black text-red-400">Token TV Tidak Valid</h1>
        <p className="text-slate-400 max-w-md text-sm">
          Salin ulang Link TV terbaru dari menu <b>Pengaturan Alarm &amp; TV Board</b>.
        </p>
      </div>
    );
  }

  return (
    <TvBoardClient
      branchId={branch}
      token={token}
      initialBranchName={(data.branch_name as string) || "RB AUTOLUXE"}
      initialOrders={(Array.isArray(data.orders) ? data.orders : []) as TvOrderCard[]}
    />
  );
}
