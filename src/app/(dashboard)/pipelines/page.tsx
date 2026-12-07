"use client";

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { createClient } from "@/lib/supabase/client";
import type { Pipeline, PipelineStage, Deal } from "@/types";
import { PipelineBoard, type SelecaoBoard } from "@/components/pipelines/pipeline-board";
import { BulkMoveDialog } from "@/components/bulk/bulk-move-dialog";
import { BulkTagDialog } from "@/components/bulk/bulk-tag-dialog";
import { Button } from "@/components/ui/button";
import { PipelineSettings } from "@/components/pipelines/pipeline-settings";
import { DealForm } from "@/components/pipelines/deal-form";
import { PipelineAnalytics } from "@/components/pipelines/pipeline-analytics";
import { NovoFunilDialog } from "@/components/pipelines/novo-funil-dialog";
import { ImportarFunilDialog } from "@/components/pipelines/importar-funil-dialog";
import { SaudeFunil } from "@/components/pipelines/saude-funil";
import { ConversaLateral } from "@/components/pipelines/conversa-lateral";
import { latestConversationId } from "@/components/pipelines/deal-card";
import { aplicarModelo } from "@/lib/pipelines/aplicar-modelo";
import { MODELO_PADRAO_ID, modeloPorId } from "@/lib/pipelines/modelos";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  GitBranch,
  Plus,
  ChevronDown,
  Settings,
  Search,
  ListChecks,
  ArrowRightLeft,
  Tag as TagIcon,
  X,
} from "lucide-react";
import {
  DateRangePicker,
  dentroDoIntervalo,
  type DateRange,
} from "@/components/ui/date-range-picker";
import { toast } from "sonner";
import { useCan } from "@/hooks/use-can";
import { useAuth } from "@/hooks/use-auth";
import { GatedButton } from "@/components/ui/gated-button";

// Último funil aberto, por marca (cada conta tem os seus funis). Sem isso,
// voltar para /pipelines sempre caía no funil mais antigo da conta.
const ULTIMO_FUNIL_KEY = (accountId: string) => `wacrm:pipelines:ultimo:${accountId}`;

function lerUltimoFunil(accountId: string | null): string | null {
  if (!accountId) return null;
  try {
    return localStorage.getItem(ULTIMO_FUNIL_KEY(accountId));
  } catch {
    return null;
  }
}

// Pipeline creation is admin-class (settings-tier write under
// the new RLS); deal creation is operational and only requires
// agent+. The two CTAs gate on different `useCan` capabilities,
// not on different copy.

export default function PipelinesPage() {
  const supabase = createClient();
  const canEditSettings = useCan("edit-settings");
  const canCreateDeals = useCan("send-messages");
  const { accountId } = useAuth();

  const [pipelines, setPipelines] = useState<Pipeline[]>([]);
  const [selectedPipelineId, setSelectedPipelineId] = useState<string>("");
  const [stages, setStages] = useState<PipelineStage[]>([]);
  const [deals, setDeals] = useState<Deal[]>([]);
  const [loading, setLoading] = useState(true);

  // Filtros do board. "custom" abre o calendário ao lado, que preenche
  // `dateRange`; os presets continuam para o uso do dia a dia.
  const [dateFilter, setDateFilter] = useState<
    "all" | "today" | "7d" | "30d" | "custom"
  >("all");
  const [dateRange, setDateRange] = useState<DateRange>({
    from: null,
    to: null,
  });
  const [assigneeFilter, setAssigneeFilter] = useState("");
  const [tagFilter, setTagFilter] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  // Situação do negócio no board. Padrão "ativos" ESCONDE os perdidos —
  // um negócio marcado como perdido não deve poluir as colunas do funil.
  // Para revisar/reabrir um perdido, troque para "perdidos" ou "todos".
  const [statusFilter, setStatusFilter] = useState<
    "ativos" | "todos" | "ganhos" | "perdidos"
  >("ativos");
  const [members, setMembers] = useState<{ id: string; full_name: string }[]>([]);
  const [tags, setTags] = useState<{ id: string; name: string }[]>([]);

  // Dialog / sheet state
  const [newPipelineOpen, setNewPipelineOpen] = useState(false);
  // /pipelines?importar=<token> — link de funil compartilhado (migration 107).
  const [importarToken, setImportarToken] = useState<string | null>(null);
  // Lido no cliente (não no estado inicial) para não divergir da renderização
  // do servidor, que não vê a URL.
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("importar");
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (t) setImportarToken(t);
  }, []);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Deal form state is lifted here so both the top-bar "Add Deal" and
  // the per-column "+" trigger the same Sheet.
  const [dealFormOpen, setDealFormOpen] = useState(false);
  const [editingDeal, setEditingDeal] = useState<Deal | null>(null);
  const [defaultStageId, setDefaultStageId] = useState<string>("");

  // Ações em massa: modo seleção no board + os dois diálogos.
  const [selecaoAtiva, setSelecaoAtiva] = useState(false);
  const [selecionados, setSelecionados] = useState<Set<string>>(new Set());
  const [moverOpen, setMoverOpen] = useState(false);
  const [tagOpen, setTagOpen] = useState(false);

  // Conversa aberta no painel lateral (id do negócio).
  const [conversaDealId, setConversaDealId] = useState<string | null>(null);

  // Guard against double-seeding (React StrictMode double-effect in dev).
  const seedAttempted = useRef(false);

  const loadPipelines = useCallback(async () => {
    const { data, error } = await supabase
      .from("pipelines")
      .select("*")
      .order("created_at");
    if (error) {
      console.error("Failed to load pipelines:", error.message);
      return [];
    }
    return data ?? [];
  }, [supabase]);

  const loadStages = useCallback(
    async (pipelineId: string) => {
      const { data } = await supabase
        .from("pipeline_stages")
        .select("*")
        .eq("pipeline_id", pipelineId)
        .order("position");
      return data ?? [];
    },
    [supabase],
  );

  const loadDeals = useCallback(
    async (pipelineId: string) => {
      // O Supabase devolve no máximo 1.000 linhas por consulta. Funil maior
      // que isso (lançamento com base importada) perdia os cards mais
      // antigos em silêncio — e a seleção da coluna inteira ficava curta.
      // Busca em páginas até acabar.
      const PAGINA = 1000;
      const todos: Deal[] = [];
      for (let de = 0; ; de += PAGINA) {
        const { data, error } = await supabase
          .from("deals")
          .select(
            "*, contact:contacts(*, contact_tags(tag:tags(id, name, color)), conversations(id, last_message_at)), assignee:profiles!deals_assigned_to_fkey(*)",
          )
          .eq("pipeline_id", pipelineId)
          .order("created_at", { ascending: false })
          .order("id", { ascending: true })
          .range(de, de + PAGINA - 1);
        if (error) {
          console.error("Failed to load deals:", error.message);
          break;
        }
        const pagina = (data ?? []) as Deal[];
        todos.push(...pagina);
        if (pagina.length < PAGINA) break;
      }
      return todos;
    },
    [supabase],
  );

  const seedDefaultPipeline = useCallback(async (): Promise<Pipeline | null> => {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    const user = session?.user;
    if (!user) return null;
    // pipelines.account_id is NOT NULL post-017 with no DB default.
    if (!accountId) return null;

    // Conta nova nasce com o modelo padrão da biblioteca.
    try {
      const { pipelineId } = await aplicarModelo({
        supabase,
        accountId,
        userId: user.id,
        modelo: modeloPorId(MODELO_PADRAO_ID)!,
        nomeFunil: "Funil de Vendas",
      });
      return { id: pipelineId } as Pipeline;
    } catch (e) {
      console.error("Failed to seed pipeline:", e);
      return null;
    }
  }, [supabase, accountId]);

  // Initial load + seed-if-empty
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      let list = await loadPipelines();

      if (list.length === 0 && !seedAttempted.current) {
        seedAttempted.current = true;
        const seeded = await seedDefaultPipeline();
        if (seeded) list = await loadPipelines();
      }

      if (cancelled) return;
      setPipelines(list);
      if (list.length > 0) {
        const ultimo = lerUltimoFunil(accountId);
        setSelectedPipelineId((prev) => {
          if (prev && list.some((p) => p.id === prev)) return prev;
          if (ultimo && list.some((p) => p.id === ultimo)) return ultimo;
          return list[0].id;
        });
      } else {
        setSelectedPipelineId("");
      }
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [loadPipelines, seedDefaultPipeline, accountId]);

  // Guarda o funil escolhido para a próxima visita à página.
  useEffect(() => {
    if (!accountId || !selectedPipelineId) return;
    try {
      localStorage.setItem(ULTIMO_FUNIL_KEY(accountId), selectedPipelineId);
    } catch {
      // Navegador sem storage (modo privado): só não lembra.
    }
  }, [accountId, selectedPipelineId]);

  // Load stages + deals whenever selected pipeline changes.
  // Clearing on no-selection is a legitimate sync with URL/prop
  // state; the load completion uses async setters inside promise
  // callbacks (not synchronous in the effect body).
  useEffect(() => {
    if (!selectedPipelineId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setStages([]);
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDeals([]);
      return;
    }
    let cancelled = false;
    (async () => {
      const [s, d] = await Promise.all([
        loadStages(selectedPipelineId),
        loadDeals(selectedPipelineId),
      ]);
      if (cancelled) return;
      setStages(s);
      setDeals(d);
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedPipelineId, loadStages, loadDeals]);

  // Responsáveis (membros) e tags da conta — alimentam os filtros.
  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    (async () => {
      const [{ data: m }, { data: t }] = await Promise.all([
        supabase.from("profiles").select("id, full_name").eq("account_id", accountId),
        supabase.from("tags").select("id, name").eq("account_id", accountId).order("name"),
      ]);
      if (cancelled) return;
      setMembers((m as { id: string; full_name: string }[]) ?? []);
      setTags((t as { id: string; name: string }[]) ?? []);
    })();
    return () => {
      cancelled = true;
    };
  }, [accountId, supabase]);

  const filteredDeals = useMemo(() => {
    const now = new Date();
    const cutoff = (days: number) => {
      const c = new Date(now);
      c.setDate(now.getDate() - days);
      return c;
    };
    const q = searchQuery.trim().toLowerCase();
    // Só dígitos, para casar telefone digitado com/sem formatação.
    const qDigits = q.replace(/\D/g, "");
    return deals.filter((d) => {
      if (q) {
        const c = d.contact;
        const alvos = [
          d.title,
          c?.name,
          c?.email,
          c?.phone,
        ]
          .filter(Boolean)
          .map((s) => (s as string).toLowerCase());
        const phoneDigits = (
          c?.phone_normalized || c?.phone || ""
        ).replace(/\D/g, "");
        const casa =
          alvos.some((s) => s.includes(q)) ||
          (qDigits.length >= 3 && phoneDigits.includes(qDigits));
        if (!casa) return false;
      }
      if (dateFilter !== "all") {
        const created = new Date(d.created_at);
        if (dateFilter === "custom") {
          // Período escolhido no calendário. Enquanto só a primeira ponta
          // foi clicada o filtro já vale como "a partir de".
          if (!dentroDoIntervalo(created, dateRange)) return false;
        } else if (dateFilter === "today") {
          if (created.toDateString() !== now.toDateString()) return false;
        } else if (created < cutoff(dateFilter === "7d" ? 7 : 30)) return false;
      }
      if (assigneeFilter === "__none__") {
        if (d.assigned_to != null) return false;
      } else if (assigneeFilter && d.assigned_to !== assigneeFilter) return false;
      if (tagFilter) {
        const cts = (
          d.contact as unknown as { contact_tags?: { tag: { id: string } | null }[] } | null
        )?.contact_tags;
        if (!cts?.some((ct) => ct.tag?.id === tagFilter)) return false;
      }
      return true;
    });
  }, [deals, dateFilter, dateRange, assigneeFilter, tagFilter, searchQuery]);

  // Negócios exibidos NO BOARD. Diferente de `filteredDeals` (que alimenta
  // a régua de análise do topo com todos os status, senão "Perdidos no mês"
  // zeraria), aqui aplicamos o filtro de situação — que por padrão remove
  // os perdidos do funil.
  const boardDeals = useMemo(() => {
    switch (statusFilter) {
      case "ativos":
        return filteredDeals.filter((d) => d.status !== "lost");
      case "ganhos":
        return filteredDeals.filter((d) => d.status === "won");
      case "perdidos":
        return filteredDeals.filter((d) => d.status === "lost");
      default:
        return filteredDeals;
    }
  }, [filteredDeals, statusFilter]);

  // Só conta o que está na tela: um filtro novo (ou outro funil) esconde
  // cards, e a ação em massa não pode pegar card que a pessoa não está vendo.
  const selecionadosVisiveis = useMemo(
    () => boardDeals.filter((d) => selecionados.has(d.id)),
    [boardDeals, selecionados],
  );

  const selecao: SelecaoBoard | undefined = selecaoAtiva
    ? {
        ids: selecionados,
        onToggle: (id) =>
          setSelecionados((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
          }),
        onToggleMany: (ids, marcar) =>
          setSelecionados((prev) => {
            const next = new Set(prev);
            for (const id of ids) {
              if (marcar) next.add(id);
              else next.delete(id);
            }
            return next;
          }),
      }
    : undefined;

  function sairDaSelecao() {
    setSelecaoAtiva(false);
    setSelecionados(new Set());
  }

  const filtroAtivo =
    dateFilter !== "all" ||
    !!assigneeFilter ||
    !!tagFilter ||
    statusFilter !== "ativos" ||
    !!searchQuery.trim();

  const refreshPipelines = useCallback(async () => {
    const list = await loadPipelines();
    setPipelines(list);
    if (list.length === 0) setSelectedPipelineId("");
    else if (!list.some((p) => p.id === selectedPipelineId))
      setSelectedPipelineId(list[0].id);
  }, [loadPipelines, selectedPipelineId]);

  const refreshStages = useCallback(async () => {
    if (!selectedPipelineId) return;
    setStages(await loadStages(selectedPipelineId));
  }, [loadStages, selectedPipelineId]);

  const refreshDeals = useCallback(async () => {
    if (!selectedPipelineId) return;
    setDeals(await loadDeals(selectedPipelineId));
  }, [loadDeals, selectedPipelineId]);

  const handleDealMoved = useCallback(
    async (dealId: string, newStageId: string) => {
      // Optimistic update — board already animated; just persist.
      setDeals((prev) =>
        // O trigger zera o tempo na etapa no banco; espelha aqui para o card
        // sair do vermelho na hora.
        prev.map((d) =>
          d.id === dealId && d.stage_id !== newStageId
            ? { ...d, stage_id: newStageId, stage_entered_at: new Date().toISOString() }
            : d,
        ),
      );
      const { error } = await supabase
        .from("deals")
        .update({ stage_id: newStageId })
        .eq("id", dealId);
      if (error) {
        toast.error("Falha ao mover negócio");
        refreshDeals();
      }
    },
    [supabase, refreshDeals],
  );

  const handleAddDeal = useCallback(
    (stageId?: string) => {
      setEditingDeal(null);
      setDefaultStageId(stageId ?? stages[0]?.id ?? "");
      setDealFormOpen(true);
    },
    [stages],
  );

  const handleEditDeal = useCallback((deal: Deal) => {
    setEditingDeal(deal);
    setDefaultStageId(deal.stage_id);
    setDealFormOpen(true);
  }, []);

  const handleOpenConversation = useCallback((deal: Deal) => {
    setConversaDealId(deal.id);
  }, []);

  // Negócios da etapa do negócio aberto no painel, na ordem da coluna, só os
  // que têm conversa — é o que as setas do painel percorrem.
  const conversaStageId = deals.find((d) => d.id === conversaDealId)?.stage_id ?? null;
  const conversaDeals = useMemo(
    () =>
      conversaStageId
        ? boardDeals.filter(
            (d) => d.stage_id === conversaStageId && latestConversationId(d) !== null,
          )
        : [],
    [boardDeals, conversaStageId],
  );
  const conversaStageName = stages.find((s) => s.id === conversaStageId)?.name ?? "";

  async function handlePipelineCreated(pipelineId: string) {
    setSelectedPipelineId(pipelineId);
    await refreshPipelines();
  }

  const selectedPipeline = pipelines.find((p) => p.id === selectedPipelineId);

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div className="h-8 w-48 animate-pulse rounded bg-muted" />
          <div className="h-9 w-28 animate-pulse rounded-lg bg-muted" />
        </div>
        <div className="flex gap-3">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="h-96 w-72 animate-pulse rounded-xl bg-muted/50" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          {/* Pipeline selector dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger
              className="inline-flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground hover:bg-muted transition-colors data-[popup-open]:bg-muted"
            >
              <GitBranch className="h-4 w-4 text-primary" />
              <span className="font-semibold">
                {selectedPipeline?.name ?? "Selecionar funil"}
              </span>
              <ChevronDown className="h-4 w-4 text-muted-foreground" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="w-64 border-border bg-popover text-popover-foreground"
            >
              {pipelines.length === 0 && (
                <DropdownMenuItem disabled className="text-muted-foreground">
                  Nenhum funil ainda
                </DropdownMenuItem>
              )}
              {pipelines.map((p) => (
                <DropdownMenuItem
                  key={p.id}
                  onClick={() => setSelectedPipelineId(p.id)}
                  className={
                    p.id === selectedPipelineId
                      ? "text-primary"
                      : "text-popover-foreground"
                  }
                >
                  <GitBranch className="mr-2 h-3.5 w-3.5" />
                  {p.name}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator className="bg-border" />
              {selectedPipeline && (
                <DropdownMenuItem
                  onClick={() => setSettingsOpen(true)}
                  className="text-popover-foreground"
                >
                  <Settings className="mr-2 h-3.5 w-3.5" />
                  Gerenciar funis
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <div className="flex items-center gap-2">
          <GatedButton
            variant="outline"
            canAct={canEditSettings}
            gateReason="create pipelines"
            onClick={() => setNewPipelineOpen(true)}
            className="border-border bg-card text-foreground hover:bg-muted"
          >
            <Plus className="mr-1 h-4 w-4" />
            Adicionar funil
          </GatedButton>
          <GatedButton
            canAct={canCreateDeals}
            gateReason="create deals"
            disabled={!selectedPipelineId || stages.length === 0}
            onClick={() => handleAddDeal()}
            className="bg-primary text-primary-foreground hover:bg-primary/90"
          >
            <Plus className="mr-1 h-4 w-4" />
            Adicionar negócio
          </GatedButton>
        </div>
      </div>

      {/* Filtros do board */}
      {selectedPipelineId ? (
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full max-w-xs">
            <Search className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar negócio: nome, e-mail, telefone..."
              className="h-9 border-border bg-card pl-8 text-foreground placeholder:text-muted-foreground"
            />
          </div>
          <span className="text-xs font-medium text-muted-foreground">Filtros</span>
          <select
            value={dateFilter}
            onChange={(e) => {
              const next = e.target.value as typeof dateFilter;
              setDateFilter(next);
              // Sair do período personalizado zera o intervalo, senão o
              // calendário volta preenchido de uma consulta antiga.
              if (next !== "custom") setDateRange({ from: null, to: null });
            }}
            className="h-9 rounded-lg border border-border bg-card px-2.5 text-sm text-foreground outline-none focus:border-primary"
          >
            <option value="all">Data: todas</option>
            <option value="today">Criados hoje</option>
            <option value="7d">Últimos 7 dias</option>
            <option value="30d">Últimos 30 dias</option>
            <option value="custom">Período no calendário…</option>
          </select>
          {dateFilter === "custom" ? (
            <DateRangePicker
              value={dateRange}
              onChange={setDateRange}
              placeholder="Escolher período"
            />
          ) : null}
          <select
            value={assigneeFilter}
            onChange={(e) => setAssigneeFilter(e.target.value)}
            className="h-9 rounded-lg border border-border bg-card px-2.5 text-sm text-foreground outline-none focus:border-primary"
          >
            <option value="">Responsável: todos</option>
            <option value="__none__">Sem responsável</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.full_name || "Sem nome"}
              </option>
            ))}
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
            className="h-9 rounded-lg border border-border bg-card px-2.5 text-sm text-foreground outline-none focus:border-primary"
          >
            <option value="ativos">Situação: ativos</option>
            <option value="todos">Todos (inclui perdidos)</option>
            <option value="ganhos">Só ganhos</option>
            <option value="perdidos">Só perdidos</option>
          </select>
          {tags.length > 0 ? (
            <select
              value={tagFilter}
              onChange={(e) => setTagFilter(e.target.value)}
              className="h-9 rounded-lg border border-border bg-card px-2.5 text-sm text-foreground outline-none focus:border-primary"
            >
              <option value="">Tag: todas</option>
              {tags.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          ) : null}
          {filtroAtivo ? (
            <button
              onClick={() => {
                setDateFilter("all");
                setDateRange({ from: null, to: null });
                setAssigneeFilter("");
                setTagFilter("");
                setStatusFilter("ativos");
                setSearchQuery("");
              }}
              className="text-xs text-primary hover:underline"
            >
              Limpar
            </button>
          ) : null}
          <span className="ml-auto font-mono text-xs text-muted-foreground">
            {boardDeals.length} de {deals.length} negócios
          </span>
          <GatedButton
            variant={selecaoAtiva ? "default" : "outline"}
            size="sm"
            canAct={canCreateDeals}
            gateReason="move deals"
            onClick={() => (selecaoAtiva ? sairDaSelecao() : setSelecaoAtiva(true))}
            className={
              selecaoAtiva
                ? "bg-primary text-primary-foreground hover:bg-primary/90"
                : "border-border bg-card text-foreground hover:bg-muted"
            }
          >
            <ListChecks className="mr-1 h-4 w-4" />
            {selecaoAtiva ? "Sair da seleção" : "Selecionar"}
          </GatedButton>
        </div>
      ) : null}

      {/* Board */}
      {pipelines.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border py-20">
          <GitBranch className="h-12 w-12 text-muted-foreground" />
          <h3 className="mt-4 text-lg font-medium text-foreground">
            Nenhum funil ainda
          </h3>
          <p className="mt-2 text-sm text-muted-foreground">
            Crie um funil para começar a acompanhar negócios
          </p>
          <GatedButton
            canAct={canEditSettings}
            gateReason="create pipelines"
            onClick={() => setNewPipelineOpen(true)}
            className="mt-4 bg-primary text-primary-foreground hover:bg-primary/90"
          >
            <Plus className="mr-1 h-4 w-4" />
            Criar funil
          </GatedButton>
        </div>
      ) : (
        <>
          {selectedPipelineId && stages.length > 0 && (
            <SaudeFunil pipelineId={selectedPipelineId} stages={stages} atualizarEm={deals} />
          )}
          <PipelineAnalytics stages={stages} deals={filteredDeals} />
          <PipelineBoard
            stages={stages}
            deals={boardDeals}
            onDealMoved={handleDealMoved}
            onAddDeal={handleAddDeal}
            onEditDeal={handleEditDeal}
            onOpenConversation={handleOpenConversation}
            selecao={selecao}
          />
        </>
      )}

      {/* Barra de ações em massa */}
      {selecaoAtiva && (
        <div className="sticky bottom-4 z-20 mx-auto flex w-fit max-w-full flex-wrap items-center gap-2 rounded-xl border border-border bg-popover px-4 py-2.5 shadow-lg">
          <span className="text-sm text-foreground">
            <span className="font-semibold">{selecionadosVisiveis.length}</span>{" "}
            {selecionadosVisiveis.length === 1 ? "negócio selecionado" : "negócios selecionados"}
          </span>
          {selecionadosVisiveis.length === 0 ? (
            <span className="text-xs text-muted-foreground">
              Clique nos cards ou marque a coluna inteira no cabeçalho
            </span>
          ) : (
            <>
              <Button size="sm" onClick={() => setMoverOpen(true)}>
                <ArrowRightLeft className="mr-1 h-4 w-4" />
                Mover para etapa
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setTagOpen(true)}
                className="border-border"
              >
                <TagIcon className="mr-1 h-4 w-4" />
                Tag nos contatos
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setSelecionados(new Set())}
                className="text-muted-foreground"
              >
                Limpar
              </Button>
            </>
          )}
          <Button
            size="icon-sm"
            variant="ghost"
            onClick={sairDaSelecao}
            aria-label="Sair da seleção"
            className="text-muted-foreground"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      )}

      <BulkMoveDialog
        open={moverOpen}
        onOpenChange={setMoverOpen}
        deals={selecionadosVisiveis}
        stages={stages}
        pipelineName={selectedPipeline?.name ?? ""}
        onDone={() => {
          setSelecionados(new Set());
          refreshDeals();
        }}
      />

      <BulkTagDialog
        open={tagOpen}
        onOpenChange={setTagOpen}
        contactIds={selecionadosVisiveis.map((d) => d.contact_id)}
        onDone={() => {
          setSelecionados(new Set());
          refreshDeals();
        }}
      />

      {importarToken && (
        <ImportarFunilDialog
          token={importarToken}
          accountId={accountId}
          onClose={() => {
            setImportarToken(null);
            window.history.replaceState(null, "", "/pipelines");
          }}
          onImported={async (id) => {
            setImportarToken(null);
            window.history.replaceState(null, "", "/pipelines");
            await handlePipelineCreated(id);
          }}
        />
      )}

      {/* Novo funil a partir da biblioteca de modelos */}
      <NovoFunilDialog
        open={newPipelineOpen}
        onOpenChange={setNewPipelineOpen}
        accountId={accountId}
        onCreated={handlePipelineCreated}
      />

      {/* Pipeline Settings */}
      {selectedPipeline && (
        <PipelineSettings
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          pipeline={selectedPipeline}
          stages={stages}
          onPipelinesChanged={refreshPipelines}
          onStagesChanged={refreshStages}
          onCreateNewPipeline={() => {
            setSettingsOpen(false);
            setNewPipelineOpen(true);
          }}
        />
      )}

      {/* Conversa do lead em painel lateral, navegável pela etapa */}
      <ConversaLateral
        deals={conversaDeals}
        dealId={conversaDealId}
        stageName={conversaStageName}
        onDealChange={setConversaDealId}
      />

      {/* Deal Form (Sheet) */}
      <DealForm
        open={dealFormOpen}
        onOpenChange={setDealFormOpen}
        deal={editingDeal}
        pipelineId={selectedPipelineId}
        stages={stages}
        defaultStageId={defaultStageId}
        onSaved={refreshDeals}
      />
    </div>
  );
}
