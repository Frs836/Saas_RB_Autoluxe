"use client";

import { useEffect, useRef } from "react";

export function GlobalErrorReporter() {
  const recentRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    function sendError(source: string, message: string, stack?: string) {
      const clean = (message || "").trim();
      if (!clean) return;
      // Abaikan error AbortError / ResizeObserver / non-fatal React hydration recovery
      if (
        clean.includes("ResizeObserver") ||
        clean.includes("AbortError") ||
        clean.includes("Failed to fetch dynamically imported module") ||
        clean.includes("Minified React error #418") ||
        clean.includes("Minified React error #423") ||
        clean.includes("Hydration failed")
      ) {
        return;
      }

      const now = Date.now();
      const last = recentRef.current.get(clean) ?? 0;
      if (now - last < 60_000) return; // dedup 1 menit per pesan
      recentRef.current.set(clean, now);

      void fetch("/api/telemetry/error", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source,
          message: clean,
          stack: stack ?? null,
          path: typeof window !== "undefined" ? window.location.pathname : null,
        }),
      }).catch(() => {});
    }

    function onWindowError(event: ErrorEvent) {
      sendError("window.error", event.message || "Uncaught error", event.error?.stack);
    }

    function onUnhandledRejection(event: PromiseRejectionEvent) {
      const reason = event.reason;
      const msg =
        reason instanceof Error
          ? reason.message
          : typeof reason === "string"
            ? reason
            : "Unhandled promise rejection";
      const stack = reason instanceof Error ? reason.stack : undefined;
      sendError("unhandledrejection", msg, stack);
    }

    window.addEventListener("error", onWindowError);
    window.addEventListener("unhandledrejection", onUnhandledRejection);
    return () => {
      window.removeEventListener("error", onWindowError);
      window.removeEventListener("unhandledrejection", onUnhandledRejection);
    };
  }, []);

  return null;
}
