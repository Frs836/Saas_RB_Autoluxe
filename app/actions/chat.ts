"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { adminClient } from "@/lib/supabase/admin";
import { getSessionProfile } from "@/lib/rbac-guard";
import { sendPushToProfiles } from "@/lib/push";

type SendChatInput = {
  branchId: string;
  body: string;
  mediaType: "text" | "image" | "audio";
  mediaPath?: string | null;
  audioDurationSec?: number | null;
  isUrgent: boolean;
  mentionedProfileIds: string[];
  replyToId?: string | null;
  mentionAll?: boolean;
};

type ActionResult<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; message: string };

export async function sendBranchChatMessageAction(
  input: SendChatInput,
): Promise<ActionResult<{ id: string }>> {
  const session = await getSessionProfile();
  if (!session) return { ok: false, message: "Sesi berakhir. Silakan login kembali." };

  const cleanBody = input.body.trim();
  if (input.mediaType === "text" && !cleanBody) {
    return { ok: false, message: "Pesan tidak boleh kosong." };
  }

  // Pastikan user berhak mengakses cabang ini
  if (
    !session.canSwitchBranch &&
    session.homeBranchId !== input.branchId
  ) {
    return { ok: false, message: "Anda tidak memiliki akses ke grup cabang ini." };
  }

  const supabase = await createClient();
  const pinnedUntil = input.isUrgent
    ? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()
    : null;

  const hasMentionAll =
    Boolean(input.mentionAll) || /\B@all\b/i.test(cleanBody);

  const { data: inserted, error } = await (supabase as any)
    .from("branch_chat_messages")
    .insert({
      branch_id: input.branchId,
      sender_id: session.id,
      body: cleanBody || null,
      media_type: input.mediaType,
      media_path: input.mediaPath ?? null,
      audio_duration_sec: input.audioDurationSec ?? null,
      is_urgent: input.isUrgent,
      pinned_until: pinnedUntil,
      mentioned_profile_ids: Array.from(new Set(input.mentionedProfileIds ?? [])),
      reply_to_id: input.replyToId ?? null,
      mention_all: hasMentionAll,
    })
    .select("id")
    .single();

  if (error || !inserted) {
    return { ok: false, message: error?.message ?? "Gagal mengirim pesan." };
  }

  // Kirim Push Notification (termasuk 3 kondisi wajib bypass saat mute:
  // 1) @mention, 2) Urgent, 3) Urgent + @mention)
  try {
    const db = adminClient();

    const [{ data: branchRow }, { data: members }, { data: mutes }] =
      await Promise.all([
        db
          .from("branches")
          .select("branch_name")
          .eq("id", input.branchId)
          .maybeSingle(),
        db
          .from("profiles")
          .select("id, role")
          .eq("is_active", true)
          .or(
            `branch_id.eq.${input.branchId},role.in.(owner,maintainer,finance)`,
          ),
        (db as any)
          .from("branch_chat_mutes")
          .select("profile_id, is_muted")
          .eq("branch_id", input.branchId),
      ]);

    const mutedSet = new Set<string>(
      (mutes ?? [])
        .filter((m: any) => Boolean(m.is_muted))
        .map((m: any) => m.profile_id as string),
    );
    const mentionedSet = new Set<string>(input.mentionedProfileIds ?? []);

    const previewText =
      input.mediaType === "image"
        ? cleanBody
          ? `📷 ${cleanBody}`
          : "📷 Mengirim foto"
        : input.mediaType === "audio"
          ? `🎤 Voice Note (${input.audioDurationSec ?? 0} dtk)`
          : cleanBody;

    const branchLabel = (branchRow?.branch_name as string) ?? "Cabang";

    const urgentOrMentionTargets: string[] = [];
    const regularTargets: string[] = [];

    for (const m of members ?? []) {
      const pid = m.id as string;
      if (!pid || pid === session.id) continue;

      const isMuted = mutedSet.has(pid);
      const isMentioned = mentionedSet.has(pid);

      if (input.isUrgent || hasMentionAll || isMentioned) {
        // Wajib notif walau mute aktif: @mention, @all, urgent, urgent+mention
        urgentOrMentionTargets.push(pid);
      } else if (!isMuted) {
        regularTargets.push(pid);
      }
    }

    if (urgentOrMentionTargets.length > 0) {
      const prefix = input.isUrgent
        ? "🚨 [URGENT] "
        : hasMentionAll
          ? "📣 [@all] "
          : "📣 ";
      await sendPushToProfiles({
        profileIds: urgentOrMentionTargets,
        title: `${prefix}Grup ${branchLabel} • ${session.fullName}`,
        body: previewText.slice(0, 140),
        url: `/chat?branch=${input.branchId}`,
      });
    }

    if (regularTargets.length > 0) {
      await sendPushToProfiles({
        profileIds: regularTargets,
        title: `💬 Grup ${branchLabel} • ${session.fullName}`,
        body: previewText.slice(0, 140),
        url: `/chat?branch=${input.branchId}`,
      });
    }
  } catch (pushErr) {
    console.error("[chat push] non-fatal error:", pushErr);
  }

  revalidatePath("/chat");
  return { ok: true, data: { id: inserted.id as string } };
}

export async function toggleBranchChatMuteAction(
  branchId: string,
  isMuted: boolean,
): Promise<{ ok: boolean; message?: string }> {
  const session = await getSessionProfile();
  if (!session) return { ok: false, message: "Sesi tidak valid." };

  const supabase = await createClient();
  const { error } = await (supabase as any)
    .from("branch_chat_mutes")
    .upsert(
      {
        branch_id: branchId,
        profile_id: session.id,
        is_muted: isMuted,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "branch_id,profile_id" },
    );

  if (error) return { ok: false, message: error.message };
  revalidatePath("/chat");
  return { ok: true };
}

export async function deleteBranchChatMessageAction(
  messageId: string,
): Promise<{ ok: boolean; message?: string }> {
  const session = await getSessionProfile();
  if (!session) return { ok: false, message: "Sesi tidak valid." };

  const supabase = await createClient();
  const { data: mediaPath, error } = await (supabase as any).rpc(
    "delete_branch_chat_message",
    { p_message_id: messageId },
  );

  if (error) return { ok: false, message: error.message };

  if (typeof mediaPath === "string" && mediaPath.trim().length > 0) {
    try {
      const db = adminClient();
      await db.storage.from("chat-media").remove([mediaPath]);
    } catch (storageErr) {
      console.error("[chat delete] gagal hapus file media:", storageErr);
    }
  }

  revalidatePath("/chat");
  return { ok: true };
}

export async function clearAllBranchChatAction(
  branchId: string,
): Promise<{ ok: boolean; message?: string }> {
  const session = await getSessionProfile();
  if (!session) return { ok: false, message: "Sesi tidak valid." };
  if (session.role !== "maintainer") {
    return { ok: false, message: "Hanya Maintainer yang berwenang menghapus seluruh isi chat." };
  }

  const supabase = await createClient();
  const { data: mediaPaths, error } = await (supabase as any).rpc(
    "clear_branch_chat_messages",
    { p_branch_id: branchId },
  );

  if (error) return { ok: false, message: error.message };

  const paths = Array.isArray(mediaPaths)
    ? (mediaPaths.filter((p): p is string => typeof p === "string" && p.length > 0))
    : [];

  if (paths.length > 0) {
    try {
      const db = adminClient();
      for (let i = 0; i < paths.length; i += 100) {
        await db.storage.from("chat-media").remove(paths.slice(i, i + 100));
      }
    } catch (storageErr) {
      console.error("[chat clear all] gagal hapus file media:", storageErr);
    }
  }

  revalidatePath("/chat");
  return { ok: true };
}

export async function sendDirectChatMessageAction(input: {
  threadId: string;
  branchId: string;
  body: string;
  mediaType: "text" | "image" | "audio";
  mediaPath?: string | null;
  audioDurationSec?: number | null;
  replyToId?: string | null;
}): Promise<ActionResult<{ id: string }>> {
  const session = await getSessionProfile();
  if (!session) return { ok: false, message: "Sesi berakhir. Silakan login kembali." };

  const cleanBody = input.body.trim();
  if (input.mediaType === "text" && !cleanBody) {
    return { ok: false, message: "Pesan tidak boleh kosong." };
  }

  const supabase = await createClient();
  const { data: thread } = await (supabase as any)
    .from("direct_chat_threads")
    .select("id, branch_id, user_a_id, user_b_id")
    .eq("id", input.threadId)
    .maybeSingle();

  if (!thread) {
    return { ok: false, message: "Percakapan pribadi tidak ditemukan." };
  }
  if (thread.user_a_id !== session.id && thread.user_b_id !== session.id) {
    return {
      ok: false,
      message: "Mode pantau hanya dapat membaca & menghapus pesan, tidak bisa mengirim pesan.",
    };
  }

  const { data: inserted, error } = await (supabase as any)
    .from("direct_chat_messages")
    .insert({
      thread_id: input.threadId,
      branch_id: thread.branch_id,
      sender_id: session.id,
      body: cleanBody || null,
      media_type: input.mediaType,
      media_path: input.mediaPath ?? null,
      audio_duration_sec: input.audioDurationSec ?? null,
      reply_to_id: input.replyToId ?? null,
    })
    .select("id")
    .single();

  if (error || !inserted) {
    return { ok: false, message: error?.message ?? "Gagal mengirim pesan pribadi." };
  }

  const previewText =
    input.mediaType === "image"
      ? cleanBody
        ? `📷 ${cleanBody}`
        : "📷 Mengirim foto"
      : input.mediaType === "audio"
        ? `🎤 Voice Note (${input.audioDurationSec ?? 0} dtk)`
        : cleanBody;

  const db = adminClient();
  await (db as any)
    .from("direct_chat_threads")
    .update({
      last_message_at: new Date().toISOString(),
      last_message_preview: previewText.slice(0, 120),
    })
    .eq("id", input.threadId);

  const recipientId =
    thread.user_a_id === session.id ? (thread.user_b_id as string) : (thread.user_a_id as string);

  try {
    await sendPushToProfiles({
      profileIds: [recipientId],
      title: `💬 Pesan Pribadi • ${session.fullName}`,
      body: previewText.slice(0, 140),
      url: `/chat?branch=${thread.branch_id}&dm=${input.threadId}`,
    });
  } catch (pushErr) {
    console.error("[dm push] non-fatal error:", pushErr);
  }

  revalidatePath("/chat");
  return { ok: true, data: { id: inserted.id as string } };
}

export async function deleteDirectChatMessageAction(
  messageId: string,
): Promise<{ ok: boolean; message?: string }> {
  const session = await getSessionProfile();
  if (!session) return { ok: false, message: "Sesi tidak valid." };

  const supabase = await createClient();
  const { error } = await (supabase as any).rpc("delete_direct_message", {
    p_message_id: messageId,
  });

  if (error) return { ok: false, message: error.message };
  revalidatePath("/chat");
  return { ok: true };
}

export async function clearDirectThreadAction(
  threadId: string,
): Promise<{ ok: boolean; message?: string }> {
  const session = await getSessionProfile();
  if (!session) return { ok: false, message: "Sesi tidak valid." };
  if (session.role !== "maintainer") {
    return { ok: false, message: "Hanya Maintainer yang dapat mereset seluruh pesan DM." };
  }

  const supabase = await createClient();
  const { error } = await (supabase as any).rpc("clear_direct_thread_messages", {
    p_thread_id: threadId,
  });

  if (error) return { ok: false, message: error.message };
  revalidatePath("/chat");
  return { ok: true };
}
