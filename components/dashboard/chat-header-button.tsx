"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { Icon } from "@/components/ui/icon";

export function ChatHeaderButton({
  initialUnreadCount = 0,
  branchId,
  profileId,
}: {
  initialUnreadCount?: number;
  branchId?: string | null;
  profileId: string;
}) {
  const [unread, setUnread] = useState(initialUnreadCount);

  useEffect(() => {
    setUnread(initialUnreadCount);
  }, [initialUnreadCount]);

  useEffect(() => {
    if (!branchId) return;
    const supabase = createClient();
    const channel = supabase
      .channel(`header-chat-badge-${branchId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "branch_chat_messages",
          filter: `branch_id=eq.${branchId}`,
        },
        (payload) => {
          const row = payload.new as { sender_id?: string };
          if (row?.sender_id && row.sender_id !== profileId) {
            setUnread((c) => c + 1);
          }
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [branchId, profileId]);

  const chatHref = branchId ? `/chat?branch=${branchId}` : "/chat";

  return (
    <Link
      href={chatHref}
      aria-label="Buka grup chat cabang"
      title="Grup Chat Cabang"
      className="relative w-11 h-11 rounded-[8px] bg-surface-variant hover:bg-border-subtle flex items-center justify-center text-text-primary transition-colors duration-150"
    >
      <Icon name="forum" className="text-[22px]" />
      {unread > 0 && (
        <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-danger-base text-white text-[10px] font-body-bold leading-none flex items-center justify-center ring-2 ring-white tabular-nums">
          {unread > 99 ? "99+" : unread}
        </span>
      )}
    </Link>
  );
}
