import { redirect } from "next/navigation";

export default async function InternalTrackRedirectPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const publicBase = process.env.NEXT_PUBLIC_PUBLIC_WEB_URL
    ?.trim()
    .replace(/\/$/, "");

  if (publicBase) {
    redirect(`${publicBase}/tracking/${encodeURIComponent(token)}`);
  }

  return (
    <main className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-white rounded-2xl border border-slate-200 p-6 text-center shadow-sm flex flex-col gap-3">
        <h1 className="font-headline-2 text-[18px] text-slate-900 font-bold">
          Halaman Tracking Pelanggan Dipindahkan
        </h1>
        <p className="text-[13px] text-slate-600 leading-relaxed">
          Untuk keamanan sistem operasional, pelacakan status order pelanggan kini
          hanya tersedia melalui Website Resmi RB Autoluxe menggunakan kode
          tracking Anda:
        </p>
        <div className="py-2.5 px-4 rounded-xl bg-blue-50 border border-blue-200 font-mono font-bold text-blue-800 text-[16px] tracking-wider">
          {token.toUpperCase()}
        </div>
      </div>
    </main>
  );
}
