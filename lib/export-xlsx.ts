import type * as XlsxTypes from "xlsx";
import { Filesystem, Directory } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { isCapacitorNative } from "@/lib/capacitor-notifications";

/**
 * Menyimpan workbook Excel (.xlsx) di browser maupun di APK Capacitor.
 * Di Android WebView, XLSX.writeFile (blob:<a download>) sering gagal/macet,
 * jadi file ditulis ke cache lokal lalu dibuka lewat native Share sheet.
 */
export async function exportWorkbookXlsx(
  XLSX: typeof XlsxTypes,
  wb: XlsxTypes.WorkBook,
  filename: string,
): Promise<void> {
  const safeFilename = filename.replace(/[<>:"/\\|?*]+/g, "_");

  if (isCapacitorNative()) {
    const base64 = XLSX.write(wb, { bookType: "xlsx", type: "base64" }) as string;
    const saved = await Filesystem.writeFile({
      path: safeFilename,
      data: base64,
      directory: Directory.Cache,
    });
    await Share.share({
      title: safeFilename,
      url: saved.uri,
      dialogTitle: "Simpan atau Bagikan File Excel",
    });
    return;
  }

  XLSX.writeFile(wb, safeFilename);
}
