"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { formatTimeWib, initials } from "@/lib/format";
import { roleLabel } from "@/lib/rbac";
import {
  clearDirectThreadAction,
  deleteDirectChatMessageAction,
  sendDirectChatMessageAction,
} from "@/app/actions/chat";
import { useToast } from "@/components/toast";
import { Icon } from "@/components/ui/icon";
import type { ChatMember } from "@/components/chat/branch-chat-view";

export type DirectThread = {
  id: string;
  branchId: string;
  userAId: string;
  userBId: string;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
};

type DirectMessage = {
  id: string;
  threadId: string;
  senderId: string;
  body: string | null;
  mediaType: "text" | "image" | "audio";
  mediaPath: string | null;
  audioDurationSec: number | null;
  replyToId: string | null;
  readAt: string | null;
  createdAt: string;
};

const QUICK_EMOJIS = [
  "👍", "👌", "✅", "🚗", "🧽", "✨", "🔥", "🚨",
  "🙏", "😊", "😂", "😅", "🤝", "💪", "⚡", "🛠️",
  "📸", "📍", "⏰", "💰", "🧾", "❗", "❓", "🎉",
];

function mediaPublicUrl(path: string | null): string | null {
  if (!path) return null;
  if (path.startsWith("http")) return path;
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!base) return null;
  return `${base}/storage/v1/object/public/chat-media/${path
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/")}`;
}

export function DirectChatPanel({
  branchId,
  currentUserId,
  currentUserRole,
  members,
  initialThreads,
  initialThreadId = null,
}: {
  branchId: string;
  currentUserId: string;
  currentUserRole: string;
  members: ChatMember[];
  initialThreads: DirectThread[];
  initialThreadId?: string | null;
}) {
  const toast = useToast();
  const supabase = useMemo(() => createClient(), []);
  const memberById = useMemo(
    () => new Map(members.map((m) => [m.id, m])),
    [members],
  );

  const [threads, setThreads] = useState<DirectThread[]>(initialThreads);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(initialThreadId);
  const [search, setSearch] = useState("");
  const [openingId, setOpeningId] = useState<string | null>(null);

  const [messages, setMessages] = useState<DirectMessage[]>([]);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [text, setText] = useState("");
  const [replyTarget, setReplyTarget] = useState<DirectMessage | null>(null);
  const [showEmoji, setShowEmoji] = useState(false);
  const [sending, setSending] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Voice Note state
  const [recording, setRecording] = useState(false);
  const [recSeconds, setRecSeconds] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recChunksRef = useRef<Blob[]>([]);
  const recTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recSecondsRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const activeThread = threads.find((t) => t.id === activeThreadId) ?? null;
  const isParticipant = activeThread
    ? activeThread.userAId === currentUserId || activeThread.userBId === currentUserId
    : false;
  const isMonitorMode = Boolean(activeThread && !isParticipant && currentUserRole === "maintainer");

  // Load messages + subscribe realtime when activeThreadId changes
  useEffect(() => {
    if (!activeThreadId) {
      setMessages([]);
      return;
    }

    let cancelled = false;
    setLoadingMsgs(true);
    setReplyTarget(null);

    (supabase as any)
      .from("direct_chat_messages")
      .select(
        "id, thread_id, sender_id, body, media_type, media_path, audio_duration_sec, reply_to_id, read_at, created_at",
      )
      .eq("thread_id", activeThreadId)
      .order("created_at", { ascending: true })
      .limit(120)
      .then(({ data }: { data: any[] | null }) => {
        if (cancelled) return;
        setMessages(
          (data ?? []).map((row) => ({
            id: row.id as string,
            threadId: row.thread_id as string,
            senderId: row.sender_id as string,
            body: (row.body as string | null) ?? null,
            mediaType: (row.media_type as "text" | "image" | "audio") ?? "text",
            mediaPath: (row.media_path as string | null) ?? null,
            audioDurationSec: (row.audio_duration_sec as number | null) ?? null,
            replyToId: (row.reply_to_id as string | null) ?? null,
            readAt: (row.read_at as string | null) ?? null,
            createdAt: row.created_at as string,
          })),
        );
        setLoadingMsgs(false);
        requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }));
      });

    if (isParticipant) {
      void (supabase as any).rpc("mark_direct_thread_read", {
        p_thread_id: activeThreadId,
      });
    }

    const channel = supabase
      .channel(`dm-thread-${activeThreadId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "direct_chat_messages",
          filter: `thread_id=eq.${activeThreadId}`,
        },
        (payload) => {
          const row = payload.new as any;
          const mapped: DirectMessage = {
            id: row.id as string,
            threadId: row.thread_id as string,
            senderId: row.sender_id as string,
            body: (row.body as string | null) ?? null,
            mediaType: (row.media_type as "text" | "image" | "audio") ?? "text",
            mediaPath: (row.media_path as string | null) ?? null,
            audioDurationSec: (row.audio_duration_sec as number | null) ?? null,
            replyToId: (row.reply_to_id as string | null) ?? null,
            readAt: (row.read_at as string | null) ?? null,
            createdAt: row.created_at as string,
          };
          setMessages((prev) => (prev.some((m) => m.id === mapped.id) ? prev : [...prev, mapped]));
          if (isParticipant && mapped.senderId !== currentUserId) {
            void (supabase as any).rpc("mark_direct_thread_read", {
              p_thread_id: activeThreadId,
            });
          }
          requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }));
        },
      )
      .on(
        "postgres_changes",
        {
          event: "DELETE",
          schema: "public",
          table: "direct_chat_messages",
          filter: `thread_id=eq.${activeThreadId}`,
        },
        (payload) => {
          const oldId = (payload.old as any)?.id as string | undefined;
          if (oldId) setMessages((prev) => prev.filter((m) => m.id !== oldId));
        },
      )
      .subscribe();

    return () => {
      cancelled = true;
      void channel.unsubscribe();
    };
  }, [activeThreadId, currentUserId, isParticipant, supabase]);

  async function openDirectWith(otherUserId: string) {
    setOpeningId(otherUserId);
    const { data: threadId, error } = await (supabase as any).rpc(
      "get_or_create_direct_thread",
      { p_branch_id: branchId, p_other_profile_id: otherUserId },
    );
    setOpeningId(null);
    if (error || !threadId) {
      toast.gagal("Gagal buka chat", error?.message ?? "Tidak bisa membuka chat pribadi");
      return;
    }
    const tid = threadId as string;
    const [a, b] = currentUserId < otherUserId ? [currentUserId, otherUserId] : [otherUserId, currentUserId];
    setThreads((prev) =>
      prev.some((t) => t.id === tid)
        ? prev
        : [{ id: tid, branchId, userAId: a, userBId: b, lastMessageAt: null, lastMessagePreview: null }, ...prev],
    );
    setActiveThreadId(tid);
  }

  async function handleSendText() {
    if (!activeThread || !isParticipant || sending) return;
    const clean = text.trim();
    if (!clean) return;
    setSending(true);
    const res = await sendDirectChatMessageAction({
      threadId: activeThread.id,
      branchId,
      body: clean,
      mediaType: "text",
      replyToId: replyTarget?.id ?? null,
    });
    setSending(false);
    if (!res.ok) {
      toast.gagal("Gagal kirim", res.message);
      return;
    }
    setText("");
    setReplyTarget(null);
    setShowEmoji(false);
    setThreads((prev) =>
      prev.map((t) =>
        t.id === activeThread.id
          ? { ...t, lastMessageAt: new Date().toISOString(), lastMessagePreview: clean.slice(0, 120) }
          : t,
      ),
    );
  }

  async function handleImagePicked(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !activeThread || !isParticipant) return;
    setSending(true);
    try {
      const path = `dm/${branchId}/${activeThread.id}/${Date.now()}-${Math.random().toString(36).slice(2, 7)}.webp`;
      const { error: upErr } = await supabase.storage
        .from("chat-media")
        .upload(path, file, { contentType: file.type || "image/webp" });
      if (upErr) throw upErr;

      const res = await sendDirectChatMessageAction({
        threadId: activeThread.id,
        branchId,
        body: text.trim(),
        mediaType: "image",
        mediaPath: path,
        replyToId: replyTarget?.id ?? null,
      });
      if (!res.ok) throw new Error(res.message);
      setText("");
      setReplyTarget(null);
    } catch (err) {
      toast.gagal("Gagal kirim foto", err instanceof Error ? err.message : "Upload gagal");
    } finally {
      setSending(false);
    }
  }

  async function startVoiceNote() {
    if (!activeThread || !isParticipant || recording) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mr = new MediaRecorder(stream);
      recChunksRef.current = [];
      recSecondsRef.current = 0;
      setRecSeconds(0);
      mr.ondataavailable = (ev) => {
        if (ev.data.size > 0) recChunksRef.current.push(ev.data);
      };
      mr.onstop = () => {
        for (const t of stream.getTracks()) t.stop();
      };
      mr.start();
      mediaRecorderRef.current = mr;
      setRecording(true);
      recTimerRef.current = setInterval(() => {
        recSecondsRef.current += 1;
        setRecSeconds(recSecondsRef.current);
      }, 1000);
    } catch {
      toast.gagal("Mikrofon tidak diizinkan", "Aktifkan izin mikrofon di pengaturan aplikasi.");
    }
  }

  async function stopAndSendVoiceNote(send: boolean) {
    if (recTimerRef.current) clearInterval(recTimerRef.current);
    const mr = mediaRecorderRef.current;
    setRecording(false);
    if (!mr) return;

    await new Promise<void>((resolve) => {
      const prevOnStop = mr.onstop;
      mr.onstop = (ev) => {
        if (typeof prevOnStop === "function") prevOnStop.call(mr, ev);
        resolve();
      };
      mr.stop();
    });

    if (!send || !activeThread || !isParticipant) {
      recChunksRef.current = [];
      setRecSeconds(0);
      return;
    }

    setSending(true);
    try {
      const blob = new Blob(recChunksRef.current, { type: "audio/webm" });
      const path = `dm/${branchId}/${activeThread.id}/vn-${Date.now()}.webm`;
      const { error: upErr } = await supabase.storage
        .from("chat-media")
        .upload(path, blob, { contentType: "audio/webm" });
      if (upErr) throw upErr;

      const res = await sendDirectChatMessageAction({
        threadId: activeThread.id,
        branchId,
        body: "",
        mediaType: "audio",
        mediaPath: path,
        audioDurationSec: Math.max(1, recSecondsRef.current),
        replyToId: replyTarget?.id ?? null,
      });
      if (!res.ok) throw new Error(res.message);
      setReplyTarget(null);
    } catch (err) {
      toast.gagal("Gagal kirim Voice Note", err instanceof Error ? err.message : "Upload gagal");
    } finally {
      mediaRecorderRef.current = null;
      recChunksRef.current = [];
      setRecSeconds(0);
      setSending(false);
    }
  }

  async function handleDeleteMsg(msgId: string) {
    setDeletingId(msgId);
    const res = await deleteDirectChatMessageAction(msgId);
    setDeletingId(null);
    if (!res.ok) {
      toast.gagal("Gagal hapus pesan", res.message ?? "Tidak diizinkan");
      return;
    }
    setMessages((prev) => prev.filter((m) => m.id !== msgId));
  }

  async function handleClearThread() {
    if (!activeThread || currentUserRole !== "maintainer") return;
    if (!window.confirm("Hapus seluruh isi percakapan pribadi ini?")) return;
    const res = await clearDirectThreadAction(activeThread.id);
    if (!res.ok) {
      toast.gagal("Gagal reset", res.message ?? "Error");
      return;
    }
    setMessages([]);
    setThreads((prev) =>
      prev.map((t) =>
        t.id === activeThread.id ? { ...t, lastMessageAt: null, lastMessagePreview: null } : t,
      ),
    );
    toast.sukses("Direset", "Seluruh pesan percakapan pribadi berhasil dihapus.");
  }

  // Thread list view
  if (!activeThread) {
    const q = search.trim().toLowerCase();
    const otherMembers = members.filter(
      (m) =>
        m.id !== currentUserId &&
        (q === "" || m.fullName.toLowerCase().includes(q) || roleLabel(m.role).toLowerCase().includes(q)),
    );
    const myThreadByPartner = new Map<string, DirectThread>();
    const monitorThreads: DirectThread[] = [];
    for (const t of threads) {
      if (t.userAId === currentUserId) myThreadByPartner.set(t.userBId, t);
      else if (t.userBId === currentUserId) myThreadByPartner.set(t.userAId, t);
      else if (currentUserRole === "maintainer" && t.lastMessageAt) monitorThreads.push(t);
    }

    return (
      <div className="flex-1 overflow-y-auto px-3 py-3 flex flex-col gap-4 bg-surface-container-low/40">
        <div className="relative">
          <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted text-[18px]" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari rekan cabang untuk chat pribadi..."
            className="w-full h-10 pl-9 pr-3 rounded-xl bg-surface border border-border-subtle font-body text-body text-text-primary outline-none focus:ring-2 focus:ring-brand-400"
          />
        </div>

        {/* Monitor section ONLY for Maintainer */}
        {currentUserRole === "maintainer" && monitorThreads.length > 0 ? (
          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between px-1">
              <span className="font-caption text-caption font-bold text-amber-800 flex items-center gap-1.5">
                <Icon name="visibility" className="text-[16px]" />
                Monitor DM Karyawan (Hanya Baca &amp; Hapus)
              </span>
              <span className="font-micro-badge text-micro-badge text-text-muted">
                {monitorThreads.length} percakapan
              </span>
            </div>
            <div className="flex flex-col gap-1.5">
              {monitorThreads.map((t) => {
                const ua = memberById.get(t.userAId);
                const ub = memberById.get(t.userBId);
                const label = `${ua?.fullName ?? "Staf A"} ↔ ${ub?.fullName ?? "Staf B"}`;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setActiveThreadId(t.id)}
                    className="w-full text-left p-3 rounded-xl bg-amber-50/70 border border-amber-200 hover:bg-amber-50 flex items-center justify-between gap-2 transition-colors"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-body-bold text-[13px] text-text-primary truncate">
                        {label}
                      </p>
                      <p className="font-caption text-[11px] text-text-secondary truncate mt-0.5">
                        {t.lastMessagePreview || "Ada pesan"}
                      </p>
                    </div>
                    <div className="flex flex-col items-end shrink-0 gap-1">
                      {t.lastMessageAt ? (
                        <span className="text-[10px] text-text-muted tabular-nums">
                          {formatTimeWib(t.lastMessageAt)} WIB
                        </span>
                      ) : null}
                      <span className="px-1.5 py-0.5 rounded bg-amber-200/70 text-amber-900 text-[10px] font-semibold">
                        Pantau
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        ) : null}

        {/* Rekan sesama cabang */}
        <section className="flex flex-col gap-2">
          <span className="font-caption text-caption font-bold text-text-secondary px-1">
            Chat Pribadi Sesama Cabang ({otherMembers.length})
          </span>
          {otherMembers.length === 0 ? (
            <p className="font-caption text-caption text-text-muted text-center py-6">
              Tidak ada rekan yang cocok.
            </p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {otherMembers.map((m) => {
                const existing = myThreadByPartner.get(m.id);
                return (
                  <button
                    key={m.id}
                    type="button"
                    disabled={openingId === m.id}
                    onClick={() => openDirectWith(m.id)}
                    className="w-full text-left p-3 rounded-xl bg-surface border border-border-subtle hover:border-brand-300 flex items-center gap-3 transition-colors disabled:opacity-60"
                  >
                    {m.avatarUrl ? (
                      <img
                        src={m.avatarUrl}
                        alt={m.fullName}
                        className="w-10 h-10 rounded-full object-cover border border-border-subtle shrink-0"
                      />
                    ) : (
                      <div className="w-10 h-10 rounded-full bg-brand-50 text-primary font-body-bold text-caption flex items-center justify-center shrink-0">
                        {initials(m.fullName)}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-body-bold text-[13px] text-text-primary truncate">
                          {m.fullName}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-surface-variant text-text-muted text-[10px] shrink-0">
                          {roleLabel(m.role)}
                        </span>
                      </div>
                      <p className="font-caption text-[11px] text-text-muted truncate mt-0.5">
                        {existing?.lastMessagePreview ?? "Ketuk untuk mulai chat pribadi"}
                      </p>
                    </div>
                    {existing?.lastMessageAt ? (
                      <span className="text-[10px] text-text-muted tabular-nums shrink-0">
                        {formatTimeWib(existing.lastMessageAt)}
                      </span>
                    ) : (
                      <Icon name="chevron_right" className="text-[18px] text-text-muted shrink-0" />
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>
    );
  }

  // Active DM thread view
  const partnerId =
    activeThread.userAId === currentUserId ? activeThread.userBId : activeThread.userAId;
  const partner = memberById.get(partnerId);
  const userA = memberById.get(activeThread.userAId);
  const userB = memberById.get(activeThread.userBId);

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#efeae2]">
      {/* Sub-header DM */}
      <div className="bg-surface border-b border-border px-3 py-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setActiveThreadId(null)}
            className="w-9 h-9 rounded-lg bg-surface-variant flex items-center justify-center text-text-primary shrink-0"
            aria-label="Daftar Chat Pribadi"
          >
            <Icon name="arrow_back" className="text-[18px]" />
          </button>
          <div className="min-w-0">
            <h2 className="font-body-bold text-[13px] text-text-primary truncate">
              {isMonitorMode
                ? `${userA?.fullName ?? "Staf A"} ↔ ${userB?.fullName ?? "Staf B"}`
                : partner?.fullName ?? "Chat Pribadi"}
            </h2>
            <p className="font-caption text-[11px] text-text-muted truncate">
              {isMonitorMode
                ? "Mode Pantau Maintainer • Hanya Baca & Hapus"
                : partner
                  ? roleLabel(partner.role)
                  : "Percakapan Pribadi"}
            </p>
          </div>
        </div>
        {currentUserRole === "maintainer" && messages.length > 0 ? (
          <button
            type="button"
            onClick={handleClearThread}
            className="h-8 px-2.5 rounded-lg bg-danger-surface text-danger-text font-caption text-[11px] font-semibold flex items-center gap-1 shrink-0"
          >
            <Icon name="delete_sweep" className="text-[15px]" />
            Reset
          </button>
        ) : null}
      </div>

      {/* Message List */}
      <div className="flex-1 overflow-y-auto px-3 py-3 flex flex-col gap-2">
        {loadingMsgs ? (
          <p className="text-center font-caption text-caption text-text-muted py-6">
            Memuat pesan...
          </p>
        ) : messages.length === 0 ? (
          <p className="text-center font-caption text-caption text-text-muted py-8">
            Belum ada pesan. Mulai percakapan pribadi di bawah.
          </p>
        ) : (
          messages.map((msg) => {
            const isMine = msg.senderId === currentUserId;
            const sender = memberById.get(msg.senderId);
            const url = mediaPublicUrl(msg.mediaPath);
            const canDelete = isMine || currentUserRole === "maintainer";
            const replied = msg.replyToId ? messages.find((m) => m.id === msg.replyToId) : null;

            return (
              <div
                key={msg.id}
                id={`dm-msg-${msg.id}`}
                className={`flex flex-col max-w-[82%] ${isMine ? "self-end items-end" : "self-start items-start"}`}
              >
                <div
                  className={`rounded-2xl px-3 py-2 shadow-xs border ${
                    isMine
                      ? "bg-[#d9fdd3] border-[#c2efc0] rounded-tr-xs"
                      : "bg-white border-border-subtle rounded-tl-xs"
                  }`}
                >
                  {isMonitorMode || !isMine ? (
                    <span className="font-body-bold text-[11px] text-primary block mb-0.5">
                      {sender?.fullName ?? "Staf"}
                    </span>
                  ) : null}

                  {replied ? (
                    <div className="mb-1 px-2 py-1 rounded bg-black/5 border-l-2 border-primary text-[11px] text-text-secondary line-clamp-1">
                      {replied.body || (replied.mediaType === "image" ? "📷 Foto" : "🎤 Voice Note")}
                    </div>
                  ) : null}

                  {msg.mediaType === "image" && url ? (
                    <img src={url} alt="Foto DM" className="max-h-56 rounded-lg mb-1 object-cover" />
                  ) : null}

                  {msg.mediaType === "audio" && url ? (
                    <audio controls src={url} className="max-w-[220px] h-9 mb-1" />
                  ) : null}

                  {msg.body ? (
                    <p className="font-body text-[13px] text-text-primary whitespace-pre-wrap break-words">
                      {msg.body}
                    </p>
                  ) : null}

                  <div className="flex items-center justify-end gap-1.5 mt-1">
                    <span className="text-[10px] text-text-muted tabular-nums">
                      {formatTimeWib(msg.createdAt)}
                    </span>
                    {!isMonitorMode ? (
                      <button
                        type="button"
                        onClick={() => setReplyTarget(msg)}
                        aria-label="Balas"
                        className="text-text-muted hover:text-primary"
                      >
                        <Icon name="reply" className="text-[14px]" />
                      </button>
                    ) : null}
                    {canDelete ? (
                      <button
                        type="button"
                        disabled={deletingId === msg.id}
                        onClick={() => handleDeleteMsg(msg.id)}
                        aria-label="Hapus pesan"
                        className="text-text-muted hover:text-danger-text"
                      >
                        <Icon name="delete" className="text-[14px]" />
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      {/* Footer: Monitor Notice OR Composer */}
      {isMonitorMode ? (
        <div className="bg-amber-50 border-t border-amber-200 px-3 py-2.5 flex items-center gap-2 text-amber-900 font-caption text-caption">
          <Icon name="visibility" className="text-[18px] shrink-0" />
          <span>
            Mode Pantau Maintainer: Anda hanya dapat membaca dan menghapus pesan di percakapan ini (tidak bisa mengirim pesan).
          </span>
        </div>
      ) : (
        <div className="bg-surface border-t border-border p-2 flex flex-col gap-1.5">
          {replyTarget ? (
            <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-surface-container-low border-l-4 border-primary">
              <span className="text-[11px] text-text-secondary truncate">
                Membalas: {replyTarget.body || (replyTarget.mediaType === "image" ? "📷 Foto" : "🎤 Voice Note")}
              </span>
              <button type="button" onClick={() => setReplyTarget(null)} className="text-text-muted">
                <Icon name="close" className="text-[16px]" />
              </button>
            </div>
          ) : null}

          {showEmoji ? (
            <div className="flex flex-wrap gap-1 p-1.5 rounded-lg bg-surface-container-low">
              {QUICK_EMOJIS.map((em) => (
                <button
                  key={em}
                  type="button"
                  onClick={() => setText((prev) => prev + em)}
                  className="w-8 h-8 rounded hover:bg-surface-variant text-lg"
                >
                  {em}
                </button>
              ))}
            </div>
          ) : null}

          {recording ? (
            <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-danger-surface text-danger-text">
              <span className="font-caption text-caption font-semibold">
                🎤 Merekam... {recSeconds} dtk
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => stopAndSendVoiceNote(false)}
                  className="px-2.5 py-1 rounded bg-white text-text-secondary text-[12px]"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={() => stopAndSendVoiceNote(true)}
                  className="px-3 py-1 rounded bg-primary text-white text-[12px] font-semibold"
                >
                  Kirim VN
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setShowEmoji((v) => !v)}
                className="w-9 h-9 rounded-full bg-surface-variant text-text-secondary flex items-center justify-center shrink-0"
                aria-label="Emoji"
              >
                <Icon name="mood" className="text-[20px]" />
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-9 h-9 rounded-full bg-surface-variant text-text-secondary flex items-center justify-center shrink-0"
                aria-label="Kirim Foto"
              >
                <Icon name="photo_camera" className="text-[20px]" />
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handleImagePicked}
                className="hidden"
              />
              <input
                type="text"
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void handleSendText();
                  }
                }}
                placeholder="Tulis pesan pribadi..."
                className="flex-1 h-10 px-3 rounded-full bg-surface-container-low border border-border-subtle font-body text-body text-text-primary outline-none"
              />
              {text.trim() ? (
                <button
                  type="button"
                  disabled={sending}
                  onClick={handleSendText}
                  className="w-10 h-10 rounded-full primary-gradient text-white flex items-center justify-center shrink-0 disabled:opacity-50"
                  aria-label="Kirim"
                >
                  <Icon name="send" className="text-[18px]" />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={sending}
                  onClick={startVoiceNote}
                  className="w-10 h-10 rounded-full bg-brand-50 text-primary flex items-center justify-center shrink-0"
                  aria-label="Rekam Voice Note"
                >
                  <Icon name="mic" className="text-[20px]" />
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
