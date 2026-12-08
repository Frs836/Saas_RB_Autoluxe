"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { formatTimeWib, initials } from "@/lib/format";
import { roleLabel } from "@/lib/rbac";
import {
  clearAllBranchChatAction,
  deleteBranchChatMessageAction,
  sendBranchChatMessageAction,
  toggleBranchChatMuteAction,
} from "@/app/actions/chat";
import { useToast } from "@/components/toast";
import { Icon } from "@/components/ui/icon";
import { Modal } from "@/components/ui/modal";
import { DirectChatPanel, type DirectThread } from "@/components/chat/direct-chat-panel";

export type ChatMember = {
  id: string;
  fullName: string;
  role: string;
  avatarUrl: string | null;
};

export type ChatReceipt = {
  messageId: string;
  profileId: string;
  deliveredAt: string;
  readAt: string | null;
};

export type ChatMessage = {
  id: string;
  branchId: string;
  senderId: string;
  body: string | null;
  mediaType: "text" | "image" | "audio";
  mediaPath: string | null;
  mediaExpired: boolean;
  audioDurationSec: number | null;
  isUrgent: boolean;
  pinnedUntil: string | null;
  mentionedProfileIds: string[];
  replyToId?: string | null;
  mentionAll?: boolean;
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

async function compressChatImage(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const maxDim = 1280;
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return file;
  ctx.drawImage(bitmap, 0, 0, w, h);
  return await new Promise<Blob>((resolve) => {
    canvas.toBlob(
      (b) => resolve(b ?? file),
      "image/webp",
      0.78,
    );
  });
}

export function BranchChatView({
  branchId,
  branchName,
  branches,
  canSwitchBranch,
  currentUserId,
  currentUserRole,
  members,
  initialMessages,
  initialReceipts,
  initialMuted,
  initialDmThreads = [],
  initialDmThreadId = null,
}: {
  branchId: string;
  branchName: string;
  branches: { id: string; name: string }[];
  canSwitchBranch: boolean;
  currentUserId: string;
  currentUserRole: string;
  members: ChatMember[];
  initialMessages: ChatMessage[];
  initialReceipts: ChatReceipt[];
  initialMuted: boolean;
  initialDmThreads?: DirectThread[];
  initialDmThreadId?: string | null;
}) {
  const router = useRouter();
  const toast = useToast();
  const supabase = useMemo(() => createClient(), []);
  const [chatTab, setChatTab] = useState<"group" | "dm">(initialDmThreadId ? "dm" : "group");

  const [messages, setMessages] = useState<ChatMessage[]>(initialMessages);
  const [receipts, setReceipts] = useState<ChatReceipt[]>(initialReceipts);
  const [isMuted, setIsMuted] = useState(initialMuted);
  const [muteBusy, setMuteBusy] = useState(false);

  const [text, setText] = useState("");
  const [isUrgent, setIsUrgent] = useState(false);
  const [mentionedIds, setMentionedIds] = useState<string[]>([]);
  const [replyTarget, setReplyTarget] = useState<ChatMessage | null>(null);
  const [showEmoji, setShowEmoji] = useState(false);
  const [sending, setSending] = useState(false);

  // Modals: Group Info, Avatar/Image Zoom, Message Read Info
  const [groupInfoOpen, setGroupInfoOpen] = useState(false);
  const [zoomMedia, setZoomMedia] = useState<{
    url: string;
    title: string;
    subtitle?: string;
  } | null>(null);
  const [infoMessageId, setInfoMessageId] = useState<string | null>(null);
  const [deleteTargetMsg, setDeleteTargetMsg] = useState<ChatMessage | null>(null);
  const [clearAllOpen, setClearAllOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const isMaintainer = currentUserRole === "maintainer";

  // Voice Note state
  const [recording, setRecording] = useState(false);
  const [recSeconds, setRecSeconds] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recChunksRef = useRef<Blob[]>([]);
  const recTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const memberById = useMemo(
    () => new Map(members.map((m) => [m.id, m])),
    [members],
  );

  const messageById = useMemo(
    () => new Map(messages.map((m) => [m.id, m])),
    [messages],
  );

  // Sync props saat pindah cabang
  useEffect(() => {
    setMessages(initialMessages);
    setReceipts(initialReceipts);
    setIsMuted(initialMuted);
  }, [branchId, initialMessages, initialReceipts, initialMuted]);

  // Scroll ke bawah saat pesan bertambah
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length]);

  // Realtime subscription untuk pesan baru & status baca
  useEffect(() => {
    const channel = supabase
      .channel(`branch-chat-${branchId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "branch_chat_messages",
          filter: `branch_id=eq.${branchId}`,
        },
        (payload) => {
          const row = payload.new as any;
          const mapped: ChatMessage = {
            id: row.id,
            branchId: row.branch_id,
            senderId: row.sender_id,
            body: row.body,
            mediaType: row.media_type ?? "text",
            mediaPath: row.media_path ?? null,
            mediaExpired: Boolean(row.media_expired),
            audioDurationSec: row.audio_duration_sec ?? null,
            isUrgent: Boolean(row.is_urgent),
            pinnedUntil: row.pinned_until ?? null,
            mentionedProfileIds: row.mentioned_profile_ids ?? [],
            replyToId: row.reply_to_id ?? null,
            mentionAll: Boolean(row.mention_all),
            createdAt: row.created_at,
          };
          setMessages((prev) =>
            prev.some((m) => m.id === mapped.id) ? prev : [...prev, mapped],
          );
          if (mapped.senderId !== currentUserId) {
            void (supabase as any).rpc("mark_branch_chat_read", {
              p_branch_id: branchId,
            });
          }
        },
      )
      .on(
        "postgres_changes",
        {
          event: "DELETE",
          schema: "public",
          table: "branch_chat_messages",
        },
        (payload) => {
          const oldRow = payload.old as { id?: string; branch_id?: string };
          if (oldRow?.id) {
            setMessages((prev) => prev.filter((m) => m.id !== oldRow.id));
          }
        },
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "branch_chat_receipts",
        },
        (payload) => {
          const r = payload.new as any;
          if (!r?.message_id) return;
          const mapped: ChatReceipt = {
            messageId: r.message_id,
            profileId: r.profile_id,
            deliveredAt: r.delivered_at,
            readAt: r.read_at ?? null,
          };
          setReceipts((prev) => {
            const idx = prev.findIndex(
              (x) =>
                x.messageId === mapped.messageId &&
                x.profileId === mapped.profileId,
            );
            if (idx >= 0) {
              return prev.map((x, i) => (i === idx ? mapped : x));
            }
            return [...prev, mapped];
          });
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [branchId, currentUserId, supabase]);

  // Mention autocomplete saat ketik @
  const mentionQuery = useMemo(() => {
    const m = text.match(/(?:^|\s)@([^\s@]*)$/);
    return m ? m[1].toLowerCase() : null;
  }, [text]);

  const mentionCandidates = useMemo(() => {
    if (mentionQuery === null) return [];
    return members
      .filter(
        (m) =>
          m.id !== currentUserId &&
          m.fullName.toLowerCase().includes(mentionQuery),
      )
      .slice(0, 6);
  }, [mentionQuery, members, currentUserId]);

  const showMentionAllOption =
    mentionQuery !== null && "all".startsWith(mentionQuery);

  function insertMention(member: ChatMember) {
    const nextText = text.replace(
      /(?:^|\s)@([^\s@]*)$/,
      (full) => `${full.startsWith(" ") ? " " : ""}@${member.fullName} `,
    );
    setText(nextText);
    setMentionedIds((prev) =>
      prev.includes(member.id) ? prev : [...prev, member.id],
    );
    inputRef.current?.focus();
  }

  function insertMentionAll() {
    const nextText = text.replace(
      /(?:^|\s)@([^\s@]*)$/,
      (full) => `${full.startsWith(" ") ? " " : ""}@all `,
    );
    setText(nextText);
    inputRef.current?.focus();
  }

  // Pinned urgent messages (maks 7 hari)
  const pinnedUrgentMessages = useMemo(() => {
    const nowMs = Date.now();
    return messages.filter(
      (m) =>
        m.isUrgent &&
        m.pinnedUntil &&
        new Date(m.pinnedUntil).getTime() > nowMs,
    );
  }, [messages]);

  async function handleConfirmDeleteMessage() {
    if (!deleteTargetMsg || deleteBusy) return;
    setDeleteBusy(true);
    const res = await deleteBranchChatMessageAction(deleteTargetMsg.id);
    setDeleteBusy(false);
    if (!res.ok) {
      toast.gagal("Gagal menghapus pesan", res.message ?? "Coba lagi.");
      return;
    }
    setMessages((prev) => prev.filter((m) => m.id !== deleteTargetMsg.id));
    setDeleteTargetMsg(null);
    toast.sukses("Pesan dihapus");
  }

  async function handleConfirmClearAll() {
    if (!isMaintainer || deleteBusy) return;
    setDeleteBusy(true);
    const res = await clearAllBranchChatAction(branchId);
    setDeleteBusy(false);
    if (!res.ok) {
      toast.gagal("Gagal membersihkan chat", res.message ?? "Coba lagi.");
      return;
    }
    setMessages([]);
    setReceipts([]);
    setClearAllOpen(false);
    setGroupInfoOpen(false);
    toast.sukses("Seluruh chat & media grup berhasil dihapus");
  }

  async function handleToggleMute() {
    setMuteBusy(true);
    const nextMuted = !isMuted;
    const res = await toggleBranchChatMuteAction(branchId, nextMuted);
    setMuteBusy(false);
    if (!res.ok) {
      toast.gagal("Gagal ubah notifikasi", res.message);
      return;
    }
    setIsMuted(nextMuted);
    toast.info(
      nextMuted ? "Grup Chat Di-Mute" : "Notifikasi Grup Aktif",
      nextMuted
        ? "Hanya @mention dan pesan Urgent yang akan tetap berbunyi."
        : "Semua pesan masuk grup akan mengirim notifikasi.",
    );
  }

  async function handleSendText() {
    if (!text.trim() || sending) return;
    setSending(true);
    const validMentions = mentionedIds.filter((id) => {
      const m = memberById.get(id);
      return m ? text.includes(`@${m.fullName}`) : false;
    });
    const res = await sendBranchChatMessageAction({
      branchId,
      body: text,
      mediaType: "text",
      isUrgent,
      mentionedProfileIds: validMentions,
      replyToId: replyTarget?.id ?? null,
      mentionAll: /\B@all\b/i.test(text),
    });
    setSending(false);
    if (!res.ok) {
      toast.gagal("Gagal kirim pesan", res.message);
      return;
    }
    setText("");
    setIsUrgent(false);
    setMentionedIds([]);
    setReplyTarget(null);
    setShowEmoji(false);
  }

  async function handleUploadImage(file: File) {
    setSending(true);
    try {
      const compressed = await compressChatImage(file);
      const path = `${branchId}/${currentUserId}-${Date.now()}.webp`;
      const { error: upErr } = await supabase.storage
        .from("chat-media")
        .upload(path, compressed, { contentType: "image/webp" });
      if (upErr) throw new Error(upErr.message);

      const res = await sendBranchChatMessageAction({
        branchId,
        body: text.trim(),
        mediaType: "image",
        mediaPath: path,
        isUrgent,
        mentionedProfileIds: mentionedIds,
        replyToId: replyTarget?.id ?? null,
        mentionAll: /\B@all\b/i.test(text),
      });
      if (!res.ok) throw new Error(res.message);
      setText("");
      setIsUrgent(false);
      setMentionedIds([]);
      setReplyTarget(null);
    } catch (err) {
      toast.gagal(
        "Gagal kirim foto",
        err instanceof Error ? err.message : "Upload gagal",
      );
    } finally {
      setSending(false);
    }
  }

  async function startVoiceRecording() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/mp4")
          ? "audio/mp4"
          : "";
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 24000 })
        : new MediaRecorder(stream);

      recChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) recChunksRef.current.push(ev.data);
      };
      recorder.start();
      mediaRecorderRef.current = recorder;
      setRecSeconds(0);
      setRecording(true);
      recTimerRef.current = setInterval(() => {
        setRecSeconds((s) => {
          if (s >= 119) {
            void stopAndSendVoice();
            return 120;
          }
          return s + 1;
        });
      }, 1000);
    } catch {
      toast.gagal(
        "Mikrofon tidak tersedia",
        "Izinkan akses mikrofon untuk merekam Voice Note.",
      );
    }
  }

  function cancelVoiceRecording() {
    if (recTimerRef.current) clearInterval(recTimerRef.current);
    const rec = mediaRecorderRef.current;
    if (rec) {
      rec.stream.getTracks().forEach((t) => t.stop());
      if (rec.state !== "inactive") rec.stop();
    }
    mediaRecorderRef.current = null;
    recChunksRef.current = [];
    setRecording(false);
    setRecSeconds(0);
  }

  async function stopAndSendVoice() {
    if (recTimerRef.current) clearInterval(recTimerRef.current);
    const rec = mediaRecorderRef.current;
    if (!rec) return;
    const duration = Math.max(1, recSeconds);

    setRecording(false);
    setSending(true);

    await new Promise<void>((resolve) => {
      rec.onstop = () => resolve();
      if (rec.state !== "inactive") rec.stop();
      else resolve();
    });
    rec.stream.getTracks().forEach((t) => t.stop());

    try {
      const blob = new Blob(recChunksRef.current, {
        type: rec.mimeType || "audio/webm",
      });
      const ext = blob.type.includes("mp4") ? "m4a" : "webm";
      const path = `${branchId}/vn-${currentUserId}-${Date.now()}.${ext}`;
      const { error: upErr } = await supabase.storage
        .from("chat-media")
        .upload(path, blob, { contentType: blob.type || "audio/webm" });
      if (upErr) throw new Error(upErr.message);

      const res = await sendBranchChatMessageAction({
        branchId,
        body: "",
        mediaType: "audio",
        mediaPath: path,
        audioDurationSec: duration,
        isUrgent,
        mentionedProfileIds: [],
        replyToId: replyTarget?.id ?? null,
      });
      if (!res.ok) throw new Error(res.message);
      setIsUrgent(false);
      setReplyTarget(null);
    } catch (err) {
      toast.gagal(
        "Gagal kirim Voice Note",
        err instanceof Error ? err.message : "Upload gagal",
      );
    } finally {
      mediaRecorderRef.current = null;
      recChunksRef.current = [];
      setRecSeconds(0);
      setSending(false);
    }
  }

  const receiptsByMsg = useMemo(() => {
    const map = new Map<string, ChatReceipt[]>();
    for (const r of receipts) {
      const arr = map.get(r.messageId) ?? [];
      arr.push(r);
      map.set(r.messageId, arr);
    }
    return map;
  }, [receipts]);

  const infoMessage = infoMessageId
    ? messages.find((m) => m.id === infoMessageId) ?? null
    : null;
  const infoReceipts = infoMessageId ? receiptsByMsg.get(infoMessageId) ?? [] : [];

  return (
    <div className="flex flex-col h-[calc(100dvh-var(--nav-h)-env(safe-area-inset-bottom))] md:h-dvh bg-[#efeae2]">
      {/* Header Grup Chat (klik untuk detail anggota) */}
      <header className="sticky top-0 z-30 bg-surface border-b border-border px-3 py-2 flex flex-col gap-2 shadow-2xs pt-safe">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <Link
              href="/dashboard"
              className="w-9 h-9 rounded-[8px] bg-surface-variant flex items-center justify-center text-text-primary shrink-0 md:hidden"
              aria-label="Kembali"
            >
              <Icon name="arrow_back" className="text-[20px]" />
            </Link>
            <button
              type="button"
              onClick={() => setGroupInfoOpen(true)}
              className="flex items-center gap-2.5 min-w-0 flex-1 text-left hover:opacity-85 transition-opacity"
            >
              <div className="w-10 h-10 rounded-full primary-gradient text-white flex items-center justify-center shrink-0">
                <Icon name={chatTab === "dm" ? "person" : "groups"} className="text-[22px]" />
              </div>
              <div className="min-w-0 flex-1">
                <h1 className="font-body-bold text-[14px] text-text-primary truncate">
                  {chatTab === "dm" ? `Chat Pribadi • ${branchName}` : `Grup ${branchName}`}
                </h1>
                <p className="font-caption text-[11px] text-text-muted truncate">
                  {members.length} anggota • Ketuk untuk lihat anggota
                </p>
              </div>
            </button>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {canSwitchBranch && branches.length > 1 && (
              <select
                value={branchId}
                onChange={(e) => router.push(`/chat?branch=${e.target.value}`)}
                className="h-9 px-2 rounded-[8px] border border-border bg-surface-container-low text-[12px] text-text-primary max-w-[110px]"
              >
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            )}
            {chatTab === "group" && (
              <button
                type="button"
                disabled={muteBusy}
                onClick={handleToggleMute}
                title={isMuted ? "Unmute Notifikasi" : "Mute Notifikasi"}
                className={`h-9 px-2 rounded-[8px] border text-[12px] font-body-bold flex items-center gap-1 transition-colors ${
                  isMuted
                    ? "bg-amber-50 border-amber-200 text-amber-800"
                    : "bg-surface-variant border-border text-text-secondary"
                }`}
              >
                <Icon
                  name={isMuted ? "notifications_off" : "notifications_active"}
                  className="text-[18px]"
                />
                <span className="hidden sm:inline">
                  {isMuted ? "Muted" : "Notif On"}
                </span>
              </button>
            )}
            <div className="flex items-center bg-surface-container-low rounded-[8px] p-0.5 border border-border-subtle shrink-0">
              <button
                type="button"
                onClick={() => setChatTab("group")}
                className={`px-2.5 h-8 rounded-[6px] font-caption text-[11px] font-semibold transition-colors ${
                  chatTab === "group" ? "bg-primary text-white" : "text-text-secondary"
                }`}
              >
                Grup
              </button>
              <button
                type="button"
                onClick={() => setChatTab("dm")}
                className={`px-2.5 h-8 rounded-[6px] font-caption text-[11px] font-semibold transition-colors ${
                  chatTab === "dm" ? "bg-primary text-white" : "text-text-secondary"
                }`}
              >
                Pribadi
              </button>
            </div>
          </div>
        </div>
      </header>

      {chatTab === "dm" ? (
        <DirectChatPanel
          branchId={branchId}
          currentUserId={currentUserId}
          currentUserRole={currentUserRole}
          members={members}
          initialThreads={initialDmThreads}
          initialThreadId={initialDmThreadId}
        />
      ) : (
      <>

      {/* Banner Pinned Urgent (7 Hari) */}
      {pinnedUrgentMessages.length > 0 && (
        <div className="bg-rose-50 border-b border-rose-200 px-3 py-2 flex items-center gap-2 overflow-x-auto no-scrollbar">
          <Icon name="push_pin" className="text-rose-600 text-[16px] shrink-0" />
          <div className="flex gap-2">
            {pinnedUrgentMessages.slice(-3).map((pm) => {
              const sender = memberById.get(pm.senderId);
              return (
                <button
                  key={pm.id}
                  type="button"
                  onClick={() => {
                    document
                      .getElementById(`chat-msg-${pm.id}`)
                      ?.scrollIntoView({ behavior: "smooth", block: "center" });
                  }}
                  className="shrink-0 px-2.5 py-1 rounded-[8px] bg-white border border-rose-200 text-left max-w-[260px]"
                >
                  <span className="text-[10px] font-body-bold text-rose-700 block">
                    URGENT • {sender?.fullName ?? "Staf"}
                  </span>
                  <span className="text-[11px] text-text-primary truncate block">
                    {pm.body || (pm.mediaType === "image" ? "📷 Foto Urgent" : "🎤 Voice Note Urgent")}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Message List */}
      <div className="flex-1 overflow-y-auto px-3 py-3 flex flex-col gap-2.5">
        {messages.length === 0 ? (
          <div className="m-auto text-center p-6 rounded-[12px] bg-white/80 border border-border max-w-xs">
            <Icon name="forum" className="text-[36px] text-primary mx-auto mb-2" />
            <p className="font-body-bold text-[14px] text-text-primary">
              Belum ada pesan di Grup {branchName}
            </p>
            <p className="font-caption text-[12px] text-text-muted mt-1">
              Mulai koordinasi cepat dengan seluruh staf cabang di sini.
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            const isOwn = msg.senderId === currentUserId;
            const sender = memberById.get(msg.senderId);
            const msgReceipts = (receiptsByMsg.get(msg.id) ?? []).filter(
              (r) => r.profileId !== msg.senderId,
            );
            const isRead = msgReceipts.some((r) => Boolean(r.readAt));
            const isDelivered = msgReceipts.length > 0;
            const mediaUrl = mediaPublicUrl(msg.mediaPath);

            return (
              <div
                key={msg.id}
                id={`chat-msg-${msg.id}`}
                className={`flex items-end gap-2 ${isOwn ? "justify-end" : "justify-start"}`}
              >
                {!isOwn && (
                  <button
                    type="button"
                    onClick={() => {
                      if (sender?.avatarUrl) {
                        setZoomMedia({
                          url: sender.avatarUrl,
                          title: sender.fullName,
                          subtitle: roleLabel(sender.role),
                        });
                      }
                    }}
                    className="w-8 h-8 rounded-full bg-brand-100 text-primary font-body-bold text-[11px] flex items-center justify-center shrink-0 overflow-hidden border border-white shadow-xs"
                    title="Ketuk untuk zoom foto profil"
                  >
                    {sender?.avatarUrl ? (
                      <img
                        src={sender.avatarUrl}
                        alt={sender.fullName}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      initials(sender?.fullName ?? "ST")
                    )}
                  </button>
                )}

                <div
                  className={`max-w-[80%] sm:max-w-[65%] rounded-[12px] px-3 py-2 shadow-xs border ${
                    msg.isUrgent
                      ? "bg-rose-50 border-rose-300"
                      : isOwn
                        ? "bg-[#dcf8c6] border-emerald-200"
                        : "bg-white border-border"
                  }`}
                >
                  {/* Sender Header + Urgent Badge */}
                  <div className="flex items-center gap-1.5 flex-wrap mb-1">
                    {!isOwn && (
                      <>
                        <span className="font-body-bold text-[12px] text-primary">
                          {sender?.fullName ?? "Staf"}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-surface-container text-[10px] font-body-bold text-text-secondary">
                          {roleLabel(sender?.role ?? "karyawan")}
                        </span>
                      </>
                    )}
                    {msg.isUrgent && (
                      <span className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] font-body-bold tracking-wide">
                        URGENT
                      </span>
                    )}
                  </div>

                  {/* Quoted Reply Box */}
                  {msg.replyToId && (() => {
                    const replied = messageById.get(msg.replyToId);
                    const repliedSender = replied ? memberById.get(replied.senderId) : null;
                    return (
                      <button
                        type="button"
                        onClick={() =>
                          document
                            .getElementById(`chat-msg-${msg.replyToId}`)
                            ?.scrollIntoView({ behavior: "smooth", block: "center" })
                        }
                        className="w-full text-left mb-1.5 px-2.5 py-1.5 rounded-[8px] bg-black/5 border-l-4 border-primary hover:bg-black/10 transition-colors"
                      >
                        <span className="font-body-bold text-[11px] text-primary block truncate">
                          {repliedSender?.fullName ?? "Pesan"}
                        </span>
                        <span className="text-[11px] text-text-secondary line-clamp-1 block">
                          {replied
                            ? replied.body ||
                              (replied.mediaType === "image"
                                ? "📷 Foto"
                                : "🎤 Voice Note")
                            : "Pesan tidak lagi tersedia"}
                        </span>
                      </button>
                    );
                  })()}

                  {/* Media Content */}
                  {msg.mediaType === "image" && (
                    msg.mediaExpired ? (
                      <div className="p-2 rounded bg-black/5 text-[11px] text-text-muted italic mb-1">
                        📷 Foto sudah kedaluwarsa (&gt;20 hari)
                      </div>
                    ) : mediaUrl ? (
                      <button
                        type="button"
                        onClick={() =>
                          setZoomMedia({
                            url: mediaUrl,
                            title: sender?.fullName ?? "Foto Chat",
                            subtitle: `${formatTimeWib(msg.createdAt)} WIB`,
                          })
                        }
                        className="block mb-1.5 rounded-[8px] overflow-hidden border border-black/10"
                      >
                        <img
                          src={mediaUrl}
                          alt="Foto grup"
                          className="max-h-60 w-auto object-cover"
                        />
                      </button>
                    ) : null
                  )}

                  {msg.mediaType === "audio" && (
                    msg.mediaExpired ? (
                      <div className="p-2 rounded bg-black/5 text-[11px] text-text-muted italic mb-1">
                        🎤 Voice Note sudah kedaluwarsa (&gt;20 hari)
                      </div>
                    ) : mediaUrl ? (
                      <div className="flex flex-col gap-1 mb-1">
                        <audio controls src={mediaUrl} className="max-w-[230px] h-9" />
                        {msg.audioDurationSec && (
                          <span className="text-[10px] text-text-muted">
                            Durasi: {msg.audioDurationSec} detik
                          </span>
                        )}
                      </div>
                    ) : null
                  )}

                  {/* Body Text */}
                  {msg.body && (
                    <p className="font-body text-[13px] text-text-primary whitespace-pre-wrap break-words leading-snug">
                      {msg.body}
                    </p>
                  )}

                  {/* Footer Time + Reply + Delete + Checkmarks */}
                  <div className="flex items-center justify-end gap-1.5 mt-1">
                    <span className="text-[10px] text-text-muted tabular-nums">
                      {formatTimeWib(msg.createdAt)}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setReplyTarget(msg);
                        inputRef.current?.focus();
                      }}
                      title="Balas pesan ini"
                      className="inline-flex items-center text-slate-400 hover:text-primary transition-colors"
                    >
                      <Icon name="reply" className="text-[15px]" />
                    </button>
                    {(isOwn || isMaintainer) && (
                      <button
                        type="button"
                        onClick={() => setDeleteTargetMsg(msg)}
                        title={
                          isOwn
                            ? "Hapus pesan saya"
                            : "Hapus pesan ini (Maintainer)"
                        }
                        className="inline-flex items-center text-slate-400 hover:text-rose-600 transition-colors"
                      >
                        <Icon name="delete" className="text-[14px]" />
                      </button>
                    )}
                    {isOwn && (
                      <button
                        type="button"
                        onClick={() => setInfoMessageId(msg.id)}
                        title="Lihat Info Pesan (Dibaca oleh)"
                        className="inline-flex items-center gap-0.5 hover:opacity-75"
                      >
                        <Icon
                          name={isDelivered ? "done_all" : "done"}
                          className={`text-[15px] ${
                            isRead ? "text-sky-500" : "text-slate-400"
                          }`}
                        />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      {/* Mention Autocomplete Dropdown */}
      {(showMentionAllOption || mentionCandidates.length > 0) && (
        <div className="bg-surface border-t border-border px-3 py-2 flex gap-1.5 overflow-x-auto no-scrollbar">
          {showMentionAllOption && (
            <button
              type="button"
              onClick={insertMentionAll}
              className="shrink-0 px-2.5 py-1.5 rounded-[8px] bg-rose-50 border border-rose-200 text-left flex items-center gap-1.5"
            >
              <span className="font-body-bold text-[12px] text-rose-700">
                @all
              </span>
              <span className="text-[10px] text-rose-600">
                Semua Anggota Grup
              </span>
            </button>
          )}
          {mentionCandidates.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => insertMention(m)}
              className="shrink-0 px-2.5 py-1.5 rounded-[8px] bg-brand-50 border border-brand-200 text-left flex items-center gap-1.5"
            >
              <span className="font-body-bold text-[12px] text-primary">
                @{m.fullName}
              </span>
              <span className="text-[10px] text-text-muted">
                {roleLabel(m.role)}
              </span>
            </button>
          ))}
        </div>
      )}

      {/* Emoji Picker */}
      {showEmoji && (
        <div className="bg-surface border-t border-border px-3 py-2 grid grid-cols-8 sm:grid-cols-12 gap-1.5">
          {QUICK_EMOJIS.map((em) => (
            <button
              key={em}
              type="button"
              onClick={() => setText((prev) => `${prev}${em}`)}
              className="h-9 rounded hover:bg-surface-variant text-[20px] flex items-center justify-center"
            >
              {em}
            </button>
          ))}
        </div>
      )}

      {/* Reply Preview Banner */}
      {replyTarget && (() => {
        const rs = memberById.get(replyTarget.senderId);
        return (
          <div className="bg-surface border-t border-border px-3 py-2 flex items-center justify-between gap-2">
            <div className="border-l-4 border-primary pl-2.5 min-w-0 flex-1">
              <p className="font-body-bold text-[11px] text-primary truncate">
                Membalas {rs?.fullName ?? "Staf"}
              </p>
              <p className="text-[12px] text-text-secondary truncate">
                {replyTarget.body ||
                  (replyTarget.mediaType === "image"
                    ? "📷 Foto"
                    : "🎤 Voice Note")}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setReplyTarget(null)}
              className="w-7 h-7 rounded-full hover:bg-surface-variant flex items-center justify-center text-text-muted shrink-0"
              aria-label="Batal balas"
            >
              <Icon name="close" className="text-[16px]" />
            </button>
          </div>
        );
      })()}

      {/* Composer Bar */}
      <div className="bg-surface border-t border-border px-2.5 py-2 pb-safe flex flex-col gap-1.5">
        <div className="flex items-center justify-between px-1">
          <button
            type="button"
            onClick={() => setIsUrgent((u) => !u)}
            className={`px-2.5 py-1 rounded-full text-[11px] font-body-bold flex items-center gap-1 border transition-colors ${
              isUrgent
                ? "bg-rose-600 text-white border-rose-600"
                : "bg-surface-variant text-text-secondary border-border"
            }`}
          >
            <Icon name="campaign" className="text-[14px]" />
            {isUrgent ? "URGENT AKTIF (Pin 7 Hari)" : "Tandai Urgent"}
          </button>
          <span className="text-[10px] text-text-muted">
            @nama = mention • 🎤 = Voice Note
          </span>
        </div>

        {recording ? (
          <div className="flex items-center justify-between gap-2 bg-rose-50 border border-rose-200 rounded-[10px] px-3 py-2">
            <div className="flex items-center gap-2 text-rose-700 font-body-bold text-[13px] tabular-nums">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-600 animate-pulse" />
              Merekam Voice Note... {recSeconds}s / 120s
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={cancelVoiceRecording}
                className="h-9 px-3 rounded-[8px] border border-border bg-white text-text-secondary text-[12px] font-body-bold"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={stopAndSendVoice}
                className="h-9 px-3.5 rounded-[8px] bg-primary text-white text-[12px] font-body-bold flex items-center gap-1"
              >
                <Icon name="send" className="text-[16px]" />
                Kirim VN
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-end gap-1.5">
            <button
              type="button"
              onClick={() => setShowEmoji((v) => !v)}
              className="w-10 h-10 rounded-[10px] bg-surface-variant text-text-secondary flex items-center justify-center shrink-0"
              aria-label="Emoji"
            >
              <Icon name="mood" className="text-[22px]" />
            </button>

            <label
              className="w-10 h-10 rounded-[10px] bg-surface-variant text-text-secondary flex items-center justify-center shrink-0 cursor-pointer"
              title="Ambil Foto Kamera"
            >
              <Icon name="photo_camera" className="text-[20px]" />
              <input
                type="file"
                accept="image/*"
                capture="environment"
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) void handleUploadImage(f);
                }}
              />
            </label>

            <label
              className="w-10 h-10 rounded-[10px] bg-surface-variant text-text-secondary flex items-center justify-center shrink-0 cursor-pointer"
              title="Pilih Gambar Galeri"
            >
              <Icon name="photo_library" className="text-[20px]" />
              <input
                type="file"
                accept="image/*"
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) void handleUploadImage(f);
                }}
              />
            </label>

            <textarea
              ref={inputRef}
              rows={1}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleSendText();
                }
              }}
              placeholder="Tulis pesan..."
              className="flex-1 min-h-[40px] max-h-24 px-3 py-2 rounded-[10px] border border-border bg-surface-container-low font-body text-[13px] text-text-primary outline-none focus:border-primary resize-none"
            />

            {text.trim().length > 0 ? (
              <button
                type="button"
                disabled={sending}
                onClick={() => void handleSendText()}
                className="w-10 h-10 rounded-[10px] primary-gradient text-white flex items-center justify-center shrink-0 disabled:opacity-50"
                aria-label="Kirim pesan"
              >
                <Icon name="send" className="text-[20px]" />
              </button>
            ) : (
              <button
                type="button"
                disabled={sending}
                onClick={() => void startVoiceRecording()}
                className="w-10 h-10 rounded-[10px] primary-gradient text-white flex items-center justify-center shrink-0 disabled:opacity-50"
                aria-label="Rekam Voice Note"
                title="Rekam Voice Note (maks 2 menit)"
              >
                <Icon name="mic" className="text-[20px]" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Modal Detail Anggota Grup Cabang */}
      {groupInfoOpen && (
        <Modal
          open={groupInfoOpen}
          onClose={() => setGroupInfoOpen(false)}
          title={`Info Grup: ${branchName}`}
        >
          <div className="flex flex-col gap-3 max-h-[70vh] overflow-y-auto">
            <div className="p-3 rounded-[10px] bg-brand-50 border border-brand-200 flex items-center gap-3">
              <div className="w-11 h-11 rounded-full primary-gradient text-white flex items-center justify-center shrink-0">
                <Icon name="groups" className="text-[24px]" />
              </div>
              <div>
                <p className="font-body-bold text-[14px] text-text-primary">
                  Grup {branchName}
                </p>
                <p className="font-caption text-[12px] text-text-secondary">
                  {members.length} anggota aktif
                </p>
              </div>
            </div>

            {isMaintainer && (
              <button
                type="button"
                onClick={() => setClearAllOpen(true)}
                className="w-full h-10 px-4 rounded-[8px] bg-danger-surface border border-red-200 hover:bg-red-100 text-danger-text font-body-bold text-[13px] flex items-center justify-center gap-1.5 shrink-0"
              >
                <Icon name="delete_forever" className="text-[18px]" />
                Reset / Hapus Semua Chat Grup
              </button>
            )}

            <div className="divide-y divide-border-subtle">
              {members.map((m) => (
                <div key={m.id} className="py-2.5 flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      if (m.avatarUrl) {
                        setZoomMedia({
                          url: m.avatarUrl,
                          title: m.fullName,
                          subtitle: roleLabel(m.role),
                        });
                      }
                    }}
                    className="w-10 h-10 rounded-full bg-brand-100 text-primary font-body-bold text-[12px] flex items-center justify-center shrink-0 overflow-hidden"
                  >
                    {m.avatarUrl ? (
                      <img
                        src={m.avatarUrl}
                        alt={m.fullName}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      initials(m.fullName)
                    )}
                  </button>
                  <div className="flex-1 min-w-0">
                    <p className="font-body-bold text-[13px] text-text-primary truncate">
                      {m.fullName} {m.id === currentUserId ? "(Anda)" : ""}
                    </p>
                    <p className="font-caption text-[11px] text-text-muted">
                      {roleLabel(m.role)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </Modal>
      )}

      {/* Modal Konfirmasi Hapus 1 Pesan */}
      {deleteTargetMsg && (
        <Modal
          open={Boolean(deleteTargetMsg)}
          onClose={() => !deleteBusy && setDeleteTargetMsg(null)}
          title="Hapus Pesan?"
        >
          <div className="flex flex-col gap-3">
            <p className="text-[13px] text-text-secondary">
              Pesan ini (termasuk gambar atau voice note jika ada) akan dihapus permanen untuk semua anggota grup.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => setDeleteTargetMsg(null)}
                className="h-10 px-4 rounded-[8px] border border-border text-text-secondary font-body-bold text-[13px]"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => void handleConfirmDeleteMessage()}
                className="h-10 px-4 rounded-[8px] bg-rose-600 hover:bg-rose-700 text-white font-body-bold text-[13px] disabled:opacity-50"
              >
                {deleteBusy ? "Menghapus..." : "Hapus Pesan"}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Modal Konfirmasi Hapus Seluruh Chat (Only Maintainer) */}
      {clearAllOpen && isMaintainer && (
        <Modal
          open={clearAllOpen}
          onClose={() => !deleteBusy && setClearAllOpen(false)}
          title="Hapus Seluruh Chat Grup?"
        >
          <div className="flex flex-col gap-3">
            <p className="text-[13px] text-text-secondary">
              Seluruh pesan teks, foto, dan voice note di grup <b>{branchName}</b> akan dihapus permanen dan tidak dapat dikembalikan.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => setClearAllOpen(false)}
                className="h-10 px-4 rounded-[8px] border border-border text-text-secondary font-body-bold text-[13px]"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => void handleConfirmClearAll()}
                className="h-10 px-4 rounded-[8px] bg-rose-600 hover:bg-rose-700 text-white font-body-bold text-[13px] disabled:opacity-50"
              >
                {deleteBusy ? "Membersihkan..." : "Ya, Hapus Semua"}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Modal Info Pesan (Dibaca oleh & Tersampaikan ke) */}
      {infoMessage && (
        <Modal
          open={Boolean(infoMessage)}
          onClose={() => setInfoMessageId(null)}
          title="Info Pesan"
        >
          <div className="flex flex-col gap-3 max-h-[70vh] overflow-y-auto">
            <div className="p-3 rounded-[8px] bg-surface-container-low border border-border text-[12px] text-text-primary">
              {infoMessage.body ||
                (infoMessage.mediaType === "image" ? "📷 Foto" : "🎤 Voice Note")}
            </div>

            <div>
              <h4 className="font-body-bold text-[12px] text-sky-600 flex items-center gap-1 mb-1.5">
                <Icon name="done_all" className="text-[16px]" />
                Dibaca oleh ({infoReceipts.filter((r) => r.readAt).length})
              </h4>
              <div className="divide-y divide-border-subtle">
                {infoReceipts
                  .filter((r) => Boolean(r.readAt))
                  .map((r) => {
                    const m = memberById.get(r.profileId);
                    return (
                      <div key={r.profileId} className="py-2 flex items-center justify-between text-[12px]">
                        <div>
                          <span className="font-body-bold text-text-primary">
                            {m?.fullName ?? "Staf"}
                          </span>
                          <span className="text-[11px] text-text-muted ml-1.5">
                            ({roleLabel(m?.role ?? "karyawan")})
                          </span>
                        </div>
                        <span className="text-[11px] text-text-muted tabular-nums">
                          {r.readAt ? `${formatTimeWib(r.readAt)} WIB` : "-"}
                        </span>
                      </div>
                    );
                  })}
                {infoReceipts.filter((r) => r.readAt).length === 0 && (
                  <p className="text-[11px] text-text-muted py-1">Belum ada yang membaca</p>
                )}
              </div>
            </div>

            <div>
              <h4 className="font-body-bold text-[12px] text-text-secondary flex items-center gap-1 mb-1.5">
                <Icon name="done_all" className="text-[16px] text-slate-400" />
                Tersampaikan ke ({infoReceipts.length})
              </h4>
              <div className="divide-y divide-border-subtle">
                {infoReceipts.map((r) => {
                  const m = memberById.get(r.profileId);
                  return (
                    <div key={r.profileId} className="py-2 flex items-center justify-between text-[12px]">
                      <span className="text-text-primary">{m?.fullName ?? "Staf"}</span>
                      <span className="text-[11px] text-text-muted tabular-nums">
                        {formatTimeWib(r.deliveredAt)} WIB
                      </span>
                    </div>
                  );
                })}
                {infoReceipts.length === 0 && (
                  <p className="text-[11px] text-text-muted py-1">Baru terkirim ke server</p>
                )}
              </div>
            </div>
          </div>
        </Modal>
      )}

      {/* Lightbox Zoom Foto Profil / Gambar Chat */}
      {zoomMedia && (
        <div
          className="fixed inset-0 z-[100] bg-black/90 flex flex-col items-center justify-center p-4"
          onClick={() => setZoomMedia(null)}
        >
          <button
            type="button"
            onClick={() => setZoomMedia(null)}
            className="absolute top-4 right-4 w-10 h-10 rounded-full bg-white/15 text-white flex items-center justify-center"
          >
            <Icon name="close" className="text-[24px]" />
          </button>
          <img
            src={zoomMedia.url}
            alt={zoomMedia.title}
            className="max-h-[75vh] max-w-full rounded-[12px] object-contain"
            onClick={(e) => e.stopPropagation()}
          />
          <div className="mt-3 text-center text-white">
            <p className="font-body-bold text-[15px]">{zoomMedia.title}</p>
            {zoomMedia.subtitle && (
              <p className="font-caption text-[12px] text-white/75">
                {zoomMedia.subtitle}
              </p>
            )}
          </div>
        </div>
      )}
      </>
      )}
    </div>
  );
}
