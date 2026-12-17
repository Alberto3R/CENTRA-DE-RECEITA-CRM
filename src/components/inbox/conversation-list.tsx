"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import type { Conversation, ConversationStatus } from "@/types";
import { Search, ChevronDown, Plus, Phone, Clock } from "lucide-react";
import {
  isSessionWindowOpen,
  sessionWindowMsLeft,
  formatSessionWindowLeft,
} from "@/lib/whatsapp/session-window";
import {
  InstagramGlyph,
  isInstagramContact,
  contactDisplayName,
  contactInitial,
} from "./channel-display";
import { formatDistanceToNow } from "date-fns";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { GatedButton } from "@/components/ui/gated-button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useCan } from "@/hooks/use-can";
import { NewConversationDialog } from "./new-conversation-dialog";

interface ConversationListProps {
  activeConversationId: string | null;
  onSelect: (conversation: Conversation) => void;
  conversations: Conversation[];
  onConversationsLoaded: (conversations: Conversation[]) => void;
  /**
   * Abre (ou cria) a conversa do contato e a seleciona. Fica na página
   * porque é ela que possui a lista, a seleção e a URL. Opcional para os
   * testes e para qualquer uso que só queira listar.
   */
  onStartConversation?: (contactId: string) => Promise<void>;
  /**
   * Increment to force the fetch effect below to refire. The parent
   * bumps this on realtime reconnect / tab visibility → visible so the
   * list catches up on any events sent while the WS was disconnected
   * or the tab was throttled. Optional so existing callers keep working.
   */
  resyncToken?: number;
}

const STATUS_COLORS: Record<ConversationStatus, string> = {
  open: "bg-primary",
  pending: "bg-amber-500",
  closed: "bg-muted-foreground",
};

const STATUS_LABELS: Record<ConversationStatus, string> = {
  open: "Aberta",
  pending: "Pendente",
  closed: "Fechada",
};

type InboxFilter = ConversationStatus | "all" | "unread" | "window";

const FILTER_OPTIONS: { label: string; value: InboxFilter }[] = [
  { label: "Todas", value: "all" },
  { label: "Não lidas", value: "unread" },
  { label: "Janela 24h aberta", value: "window" },
  { label: "Abertas", value: "open" },
  { label: "Pendentes", value: "pending" },
  { label: "Fechadas", value: "closed" },
];

/** Canal de WhatsApp da conta, para o filtro "qual número". */
interface WhatsappChannelOption {
  id: string;
  label: string | null;
  display_phone_number: string | null;
  is_primary: boolean;
  /** "qr" = WhatsApp Business por QR (Z-API): sem janela de 24h da Meta. */
  connection_mode?: string | null;
}

const ALL_CHANNELS = "all";

function channelOptionLabel(ch: WhatsappChannelOption): string {
  return ch.label || ch.display_phone_number || "WhatsApp";
}

export function ConversationList({
  activeConversationId,
  onSelect,
  conversations,
  onConversationsLoaded,
  onStartConversation,
  resyncToken = 0,
}: ConversationListProps) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<InboxFilter>("all");
  // Relógio da janela de 24h: a lista não recebe evento quando uma janela
  // fecha sozinha, então o filtro e os selos se recalculam a cada minuto.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  const [loading, setLoading] = useState(true);
  const [newConversationOpen, setNewConversationOpen] = useState(false);
  const [channels, setChannels] = useState<WhatsappChannelOption[]>([]);
  const [channelFilter, setChannelFilter] = useState<string>(ALL_CHANNELS);
  const canSend = useCan("send-messages");

  // Canais de WhatsApp da conta ATIVA. Filtra por account_id do perfil
  // porque quem tem acesso multi-marca enxerga, via RLS, os canais de todas
  // as marcas — o filtro só deve oferecer os números desta.
  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;

    (async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) return;
      const { data: profile } = await supabase
        .from("profiles")
        .select("account_id")
        .eq("user_id", user.id)
        .maybeSingle();
      const accountId = profile?.account_id as string | undefined;
      if (!accountId) return;

      const { data } = await supabase
        .from("whatsapp_config")
        .select("id, label, display_phone_number, is_primary, connection_mode")
        .eq("account_id", accountId)
        .eq("channel_type", "whatsapp")
        .order("is_primary", { ascending: false })
        .order("created_at", { ascending: true });

      if (!cancelled) setChannels((data ?? []) as WhatsappChannelOption[]);
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  // Keep the latest callback in a ref so the fetch effect below can
  // have a stable, empty-dep identity. Previously the fetch useCallback
  // depended on `onConversationsLoaded`, which depends on the parent's
  // `deepLinkConvId` — so every URL change (including one the parent
  // triggered via router.replace after a click) caused a fresh
  // conversations fetch. That extra refetch was the trigger for the
  // deep-link auto-select running a second time and wiping the active
  // thread's messages.
  // Mutation lives in an effect (not render) per React 19's refs rule;
  // the fetch runs once on mount so it's fine to read the slightly
  // older value — the very next render updates the ref for any
  // subsequent async completion.
  const onConversationsLoadedRef = useRef(onConversationsLoaded);
  useEffect(() => {
    onConversationsLoadedRef.current = onConversationsLoaded;
  });

  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;

    (async () => {
      const { data, error } = await supabase
        .from("conversations")
        .select("*, contact:contacts(*)")
        .order("last_message_at", { ascending: false });

      if (cancelled) return;

      if (error) {
        // Supabase errors have non-enumerable properties — log fields explicitly
        console.error("Failed to fetch conversations:", {
          message: error.message,
          details: error.details,
          hint: error.hint,
          code: error.code,
        });
        setLoading(false);
        return;
      }

      onConversationsLoadedRef.current(data ?? []);
      setLoading(false);
    })();

    return () => {
      cancelled = true;
    };
    // `resyncToken` is included so the parent can force a refetch when
    // the realtime channel reconnects or the tab regains focus — catches
    // up on any events sent while the WS was disconnected or throttled.
  }, [resyncToken]);

  // Conversa em canal QR (WhatsApp Business por QR code) não tem a janela
  // de 24h da Meta: fica fora do filtro e sem o selo de horas.
  const isQrConversation = useMemo(() => {
    const primaryId = channels.find((ch) => ch.is_primary)?.id ?? null;
    const qrIds = new Set(
      channels.filter((ch) => ch.connection_mode === "qr").map((ch) => ch.id)
    );
    return (c: Conversation) => {
      const id = c.channel_id ?? primaryId;
      return id !== null && qrIds.has(id);
    };
  }, [channels]);

  const filtered = useMemo(() => {
    let result = conversations;

    if (filter === "unread") {
      result = result.filter((c) => c.unread_count > 0);
    } else if (filter === "window") {
      result = result.filter(
        (c) =>
          !isQrConversation(c) &&
          isSessionWindowOpen(c.last_customer_message_at, now)
      );
    } else if (filter !== "all") {
      result = result.filter((c) => c.status === filter);
    }

    if (channelFilter !== ALL_CHANNELS) {
      // channel_id nulo = conversa do canal primário (ver Conversation.channel_id).
      const primaryId = channels.find((ch) => ch.is_primary)?.id ?? null;
      result = result.filter(
        (c) => (c.channel_id ?? primaryId) === channelFilter
      );
    }

    if (search.trim()) {
      const q = search.toLowerCase();
      result = result.filter((c) => {
        const name = c.contact?.name?.toLowerCase() ?? "";
        const phone = c.contact?.phone?.toLowerCase() ?? "";
        const lastMsg = c.last_message_text?.toLowerCase() ?? "";
        return name.includes(q) || phone.includes(q) || lastMsg.includes(q);
      });
    }

    return result;
  }, [conversations, filter, channelFilter, channels, search, now, isQrConversation]);

  const handleSearchChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setSearch(e.target.value);
    },
    []
  );

  const handleSelect = useCallback(
    (conv: Conversation) => {
      onSelect(conv);
    },
    [onSelect]
  );

  const activeFilter = FILTER_OPTIONS.find((o) => o.value === filter);
  const activeChannel = channels.find((ch) => ch.id === channelFilter);

  return (
    // w-full on mobile so the list occupies the whole viewport when it's
    // the single pane showing; fixed 320px on desktop where it shares the
    // row with the thread + contact sidebar.
    <div className="flex h-full w-full flex-col border-r border-border bg-card lg:w-80">
      {/* Search + Filter */}
      <div className="space-y-2 border-b border-border p-3">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={handleSearchChange}
              placeholder="Buscar conversas..."
              className="border-border bg-muted pl-9 text-sm text-foreground placeholder-muted-foreground focus:border-primary/50"
            />
          </div>
          {onStartConversation && (
            <GatedButton
              canAct={canSend}
              gateReason="iniciar conversas"
              size="icon"
              onClick={() => setNewConversationOpen(true)}
              title="Nova conversa"
              aria-label="Nova conversa"
              className="size-9 shrink-0"
            >
              <Plus className="h-4 w-4" />
            </GatedButton>
          )}
        </div>

        <div className="flex items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger className="inline-flex items-center justify-center h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground rounded-md hover:bg-muted">
                {activeFilter?.label ?? "Todas"}
                <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="border-border bg-popover"
            >
              {FILTER_OPTIONS.map((opt) => (
                <DropdownMenuItem
                  key={opt.value}
                  onClick={() => setFilter(opt.value)}
                  className={cn(
                    "text-sm",
                    filter === opt.value
                      ? "text-primary"
                      : "text-popover-foreground"
                  )}
                >
                  {opt.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Filtro por número de WhatsApp — só faz sentido com 2+ canais. */}
          {channels.length > 1 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  "inline-flex min-w-0 items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  activeChannel
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground"
                )}
                title="Filtrar por canal de WhatsApp"
              >
                <Phone className="h-3 w-3 shrink-0" />
                <span className="truncate max-w-[160px]">
                  {activeChannel
                    ? channelOptionLabel(activeChannel)
                    : "Todos os canais"}
                </span>
                <ChevronDown className="h-3 w-3 shrink-0" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="border-border bg-popover"
              >
                <DropdownMenuItem
                  onClick={() => setChannelFilter(ALL_CHANNELS)}
                  className={cn(
                    "text-sm",
                    channelFilter === ALL_CHANNELS
                      ? "text-primary"
                      : "text-popover-foreground"
                  )}
                >
                  Todos os canais
                </DropdownMenuItem>
                {channels.map((ch) => (
                  <DropdownMenuItem
                    key={ch.id}
                    onClick={() => setChannelFilter(ch.id)}
                    className={cn(
                      "flex flex-col items-start gap-0 text-sm",
                      channelFilter === ch.id
                        ? "text-primary"
                        : "text-popover-foreground"
                    )}
                  >
                    <span>{channelOptionLabel(ch)}</span>
                    {ch.label && ch.display_phone_number && (
                      <span className="text-[11px] text-muted-foreground">
                        {ch.display_phone_number}
                      </span>
                    )}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>

      {/* Conversation Items.
          `min-h-0` is load-bearing: a flex child defaults to
          min-height:auto, so without it this ScrollArea grows to fit
          every conversation instead of shrinking to the remaining
          space — the list then overflows and gets clipped by the
          parent's overflow-hidden with no scrollbar (issue #229). */}
      <ScrollArea className="min-h-0 flex-1">
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center gap-3 px-4 py-12 text-center">
            <p className="text-sm text-muted-foreground">
              Nenhuma conversa encontrada
            </p>
            {/* O vazio é justamente onde alguém quer começar uma conversa —
                repetir a ação aqui evita a viagem até o botão do topo. */}
            {onStartConversation && !search.trim() && (
              <GatedButton
                canAct={canSend}
                gateReason="iniciar conversas"
                variant="outline"
                size="sm"
                onClick={() => setNewConversationOpen(true)}
              >
                <Plus className="h-4 w-4" />
                Nova conversa
              </GatedButton>
            )}
          </div>
        ) : (
          <div className="flex flex-col">
            {filtered.map((conv) => (
              <ConversationItem
                key={conv.id}
                conversation={conv}
                isActive={conv.id === activeConversationId}
                onSelect={handleSelect}
                now={now}
                hasSessionWindow={!isQrConversation(conv)}
              />
            ))}
          </div>
        )}
      </ScrollArea>

      {onStartConversation && (
        <NewConversationDialog
          open={newConversationOpen}
          onOpenChange={setNewConversationOpen}
          onPickContact={onStartConversation}
        />
      )}
    </div>
  );
}

interface ConversationItemProps {
  conversation: Conversation;
  isActive: boolean;
  onSelect: (conversation: Conversation) => void;
  now: number;
  /** false em canal QR, onde a janela de 24h da Meta não existe. */
  hasSessionWindow: boolean;
}

function ConversationItem({
  conversation,
  isActive,
  onSelect,
  now,
  hasSessionWindow,
}: ConversationItemProps) {
  const contact = conversation.contact;
  const displayName = contactDisplayName(contact);
  const initials = contactInitial(contact);
  const isInstagram = isInstagramContact(contact);

  const handleClick = useCallback(() => {
    onSelect(conversation);
  }, [onSelect, conversation]);

  const windowLeft = hasSessionWindow
    ? sessionWindowMsLeft(conversation.last_customer_message_at, now)
    : 0;

  const timeAgo = conversation.last_message_at
    ? formatDistanceToNow(new Date(conversation.last_message_at), {
        addSuffix: false,
      })
    : "";

  return (
    <button
      onClick={handleClick}
      className={cn(
        "flex w-full items-start gap-3 px-3 py-3 text-left transition-colors hover:bg-muted/50",
        isActive && "border-l-2 border-primary bg-muted/70"
      )}
    >
      {/* Avatar — com selo do canal Instagram quando aplicável */}
      <div className="relative shrink-0">
        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-muted text-sm font-medium text-foreground">
          {contact?.avatar_url ? (
            <img
              src={contact.avatar_url}
              alt={displayName}
              className="h-10 w-10 rounded-full object-cover"
            />
          ) : (
            initials
          )}
        </div>
        {isInstagram && (
          <span
            className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-card text-[#E1306C] ring-2 ring-background"
            title="Instagram Direct"
          >
            <InstagramGlyph className="h-3 w-3" />
          </span>
        )}
      </div>

      {/* Content */}
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-medium text-foreground">
            {displayName}
          </span>
          <span className="shrink-0 text-[10px] text-muted-foreground">{timeAgo}</span>
        </div>
        <div className="mt-0.5 flex items-center justify-between gap-2">
          <p className="truncate text-xs text-muted-foreground">
            {conversation.last_message_text || "Nenhuma mensagem ainda"}
          </p>
          <div className="flex shrink-0 items-center gap-1.5">
            {windowLeft > 0 && (
              <span
                className="flex items-center gap-0.5 text-[10px] font-medium text-primary"
                title={`Janela de 24h aberta: faltam ${formatSessionWindowLeft(windowLeft)}`}
              >
                <Clock className="h-3 w-3" />
                {formatSessionWindowLeft(windowLeft)}
              </span>
            )}
            {conversation.unread_count > 0 && (
              <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                {conversation.unread_count}
              </span>
            )}
            <span
              className={cn(
                "h-2 w-2 rounded-full",
                STATUS_COLORS[conversation.status]
              )}
              title={STATUS_LABELS[conversation.status]}
            />
          </div>
        </div>
      </div>
    </button>
  );
}
