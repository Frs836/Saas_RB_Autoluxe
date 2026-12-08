import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { BottomNav } from "@/components/dashboard/bottom-nav";
import { BranchChatView, type ChatMember, type ChatMessage, type ChatReceipt } from "@/components/chat/branch-chat-view";
import { requireSession, scopedBranchId } from "@/lib/rbac-guard";
import { urlAvatar } from "@/lib/avatar";

export const metadata = {
  title: "Grup Chat Cabang - RB AUTOLUXE",
};

export default async function BranchChatPage({
  searchParams,
}: {
  searchParams?: Promise<{ branch?: string; dm?: string }>;
}) {
  const session = await requireSession();
  const params = searchParams ? await searchParams : undefined;
  const supabase = await createClient();

  // Tentukan cabang aktif untuk chat
  let activeBranchId =
    (session.canSwitchBranch && params?.branch) ||
    scopedBranchId(session) ||
    session.homeBranchId ||
    session.branches[0]?.id ||
    null;

  if (!activeBranchId) {
    const { data: firstBranch } = await supabase
      .from("branches")
      .select("id")
      .eq("is_active", true)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    activeBranchId = (firstBranch?.id as string | undefined) ?? null;
  }

  if (!activeBranchId) {
    redirect("/dashboard");
  }

  // Tandai pesan sudah dibaca saat membuka halaman chat
  await (supabase as any).rpc("mark_branch_chat_read", {
    p_branch_id: activeBranchId,
  });

  const [branchRes, branchesListRes, membersRes, messagesRes, muteRes, dmThreadsRes] =
    await Promise.all([
      supabase
        .from("branches")
        .select("id, branch_name")
        .eq("id", activeBranchId)
        .maybeSingle(),
      session.canSwitchBranch
        ? supabase
            .from("branches")
            .select("id, branch_name")
            .eq("is_active", true)
            .order("branch_name", { ascending: true })
        : Promise.resolve({ data: [] }),
      supabase
        .from("profiles")
        .select("id, full_name, role, avatar_path")
        .eq("is_active", true)
        .or(`branch_id.eq.${activeBranchId},role.in.(owner,maintainer,finance)`)
        .order("full_name", { ascending: true }),
      (supabase as any)
        .from("branch_chat_messages")
        .select(
          "id, branch_id, sender_id, body, media_type, media_path, media_expired, audio_duration_sec, is_urgent, pinned_until, mentioned_profile_ids, reply_to_id, mention_all, created_at",
        )
        .eq("branch_id", activeBranchId)
        .order("created_at", { ascending: false })
        .limit(80),
      (supabase as any)
        .from("branch_chat_mutes")
        .select("is_muted")
        .eq("branch_id", activeBranchId)
        .eq("profile_id", session.id)
        .maybeSingle(),
      (supabase as any)
        .from("direct_chat_threads")
        .select("id, branch_id, user_a_id, user_b_id, last_message_at, last_message_preview")
        .eq("branch_id", activeBranchId)
        .order("last_message_at", { ascending: false, nullsFirst: false }),
    ]);

  const rawMessages = ((messagesRes.data ?? []) as any[]).reverse();
  const msgIds = rawMessages.map((m) => m.id as string);

  const receiptsRes =
    msgIds.length > 0
      ? await (supabase as any)
          .from("branch_chat_receipts")
          .select("message_id, profile_id, delivered_at, read_at")
          .in("message_id", msgIds)
      : { data: [] };

  const members: ChatMember[] = (membersRes.data ?? []).map((p: any) => ({
    id: p.id as string,
    fullName: (p.full_name as string) ?? "Staf",
    role: (p.role as string) ?? "karyawan",
    avatarUrl: urlAvatar(p.avatar_path as string | null),
  }));

  const initialMessages: ChatMessage[] = rawMessages.map((row) => ({
    id: row.id as string,
    branchId: row.branch_id as string,
    senderId: row.sender_id as string,
    body: (row.body as string | null) ?? null,
    mediaType: (row.media_type as "text" | "image" | "audio") ?? "text",
    mediaPath: (row.media_path as string | null) ?? null,
    mediaExpired: Boolean(row.media_expired),
    audioDurationSec: (row.audio_duration_sec as number | null) ?? null,
    isUrgent: Boolean(row.is_urgent),
    pinnedUntil: (row.pinned_until as string | null) ?? null,
    mentionedProfileIds: (row.mentioned_profile_ids as string[]) ?? [],
    replyToId: (row.reply_to_id as string | null) ?? null,
    mentionAll: Boolean(row.mention_all),
    createdAt: row.created_at as string,
  }));

  const initialReceipts: ChatReceipt[] = (receiptsRes.data ?? []).map((r: any) => ({
    messageId: r.message_id as string,
    profileId: r.profile_id as string,
    deliveredAt: r.delivered_at as string,
    readAt: (r.read_at as string | null) ?? null,
  }));

  return (
    <div className="flex flex-col w-full min-h-screen">
      <BranchChatView
        branchId={activeBranchId}
        branchName={(branchRes.data?.branch_name as string) ?? "Cabang Utama"}
        branches={(branchesListRes.data ?? []).map((b: any) => ({
          id: b.id as string,
          name: (b.branch_name as string) ?? "Cabang",
        }))}
        canSwitchBranch={session.canSwitchBranch}
        currentUserId={session.id}
        currentUserRole={session.role}
        members={members}
        initialMessages={initialMessages}
        initialReceipts={initialReceipts}
        initialMuted={Boolean(muteRes.data?.is_muted)}
        initialDmThreads={(dmThreadsRes.data ?? []).map((t: any) => ({
          id: t.id as string,
          branchId: t.branch_id as string,
          userAId: t.user_a_id as string,
          userBId: t.user_b_id as string,
          lastMessageAt: (t.last_message_at as string | null) ?? null,
          lastMessagePreview: (t.last_message_preview as string | null) ?? null,
        }))}
        initialDmThreadId={params?.dm ?? null}
      />
      <BottomNav role={session.role} />
    </div>
  );
}
