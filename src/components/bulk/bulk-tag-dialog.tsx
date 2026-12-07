"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, Loader2, Tag as TagIcon } from "lucide-react";

import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import {
  aplicarTagEmMassa,
  idsUnicos,
  removerTagEmMassa,
} from "@/lib/bulk/acoes-em-massa";
import type { Tag } from "@/types";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const NOVA = "__nova__";

interface BulkTagDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Contatos que recebem (ou perdem) a tag. Repetidos são ignorados. */
  contactIds: (string | null)[];
  /** Chamado ao terminar, para a tela recarregar e limpar a seleção. */
  onDone: () => void;
}

/**
 * Adicionar ou remover uma tag de vários contatos de uma vez.
 *
 * Avisa quando a tag tem automação "tag adicionada" ligada: pôr a tag em
 * massa dispararia a automação para cada contato.
 */
export function BulkTagDialog({
  open,
  onOpenChange,
  contactIds,
  onDone,
}: BulkTagDialogProps) {
  const supabase = useMemo(() => createClient(), []);
  const { accountId, user } = useAuth();

  const contatos = useMemo(() => idsUnicos(contactIds), [contactIds]);

  const [modo, setModo] = useState<"add" | "remove">("add");
  const [tags, setTags] = useState<Tag[]>([]);
  const [tagId, setTagId] = useState("");
  const [novaTag, setNovaTag] = useState("");
  const [automacoes, setAutomacoes] = useState<string[]>([]);
  const [ciente, setCiente] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [progresso, setProgresso] = useState(0);

  // Recomeça limpo a cada abertura.
  useEffect(() => {
    if (!open) return;
    setModo("add");
    setTagId("");
    setNovaTag("");
    setCiente(false);
    setProgresso(0);
    if (!accountId) return;
    let cancel = false;
    (async () => {
      const { data } = await supabase
        .from("tags")
        .select("*")
        .eq("account_id", accountId)
        .order("name");
      if (!cancel) setTags((data ?? []) as Tag[]);
    })();
    return () => {
      cancel = true;
    };
  }, [open, accountId, supabase]);

  // Automações ligadas a esta tag (só importam ao adicionar).
  useEffect(() => {
    setCiente(false);
    if (!tagId || tagId === NOVA || !accountId) {
      setAutomacoes([]);
      return;
    }
    let cancel = false;
    (async () => {
      const { data } = await supabase
        .from("automations")
        .select("name")
        .eq("account_id", accountId)
        .eq("trigger_type", "tag_added")
        .eq("is_active", true)
        .eq("trigger_config->>tag_id", tagId);
      if (!cancel)
        setAutomacoes(((data ?? []) as { name: string }[]).map((a) => a.name));
    })();
    return () => {
      cancel = true;
    };
  }, [tagId, accountId, supabase]);

  const disparaAutomacao = modo === "add" && automacoes.length > 0;
  const nomeNovaOk = novaTag.trim().length > 0;
  const pronto =
    contatos.length > 0 &&
    !!tagId &&
    (tagId !== NOVA || nomeNovaOk) &&
    (!disparaAutomacao || ciente);

  async function confirmar() {
    if (!pronto || !accountId) return;
    setSalvando(true);
    setProgresso(0);
    try {
      let alvo = tagId;
      let nome = tags.find((t) => t.id === tagId)?.name ?? "";
      if (tagId === NOVA) {
        if (!user) throw new Error("sem usuário");
        nome = novaTag.trim();
        const existente = tags.find(
          (t) => t.name.trim().toLowerCase() === nome.toLowerCase(),
        );
        if (existente) {
          alvo = existente.id;
        } else {
          const { data, error } = await supabase
            .from("tags")
            .insert({ user_id: user.id, account_id: accountId, name: nome })
            .select("id")
            .single();
          if (error || !data) throw error ?? new Error("tag não criada");
          alvo = (data as { id: string }).id;
        }
      }

      const r =
        modo === "add"
          ? await aplicarTagEmMassa(supabase, contatos, alvo, setProgresso)
          : await removerTagEmMassa(supabase, contatos, alvo, setProgresso);

      if (r.falhas > 0) {
        toast.error(
          `${r.falhas} contato${r.falhas === 1 ? "" : "s"} não ${modo === "add" ? "receberam" : "perderam"} a tag. Tente de novo.`,
        );
      }
      const ja = contatos.length - r.feitos - r.falhas;
      toast.success(
        modo === "add"
          ? `Tag "${nome}" em ${r.feitos} contato${r.feitos === 1 ? "" : "s"}${ja > 0 ? ` (${ja} já tinham)` : ""}`
          : `Tag "${nome}" removida de ${r.feitos} contato${r.feitos === 1 ? "" : "s"}`,
      );
      onOpenChange(false);
      onDone();
    } catch (e) {
      console.error("tag em massa:", e);
      toast.error("Falha ao aplicar a tag");
    } finally {
      setSalvando(false);
    }
  }

  const n = contatos.length;
  const rotulo = `${n} contato${n === 1 ? "" : "s"}`;

  return (
    <Dialog open={open} onOpenChange={(o) => !salvando && onOpenChange(o)}>
      <DialogContent className="border-border bg-popover text-popover-foreground sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <TagIcon className="size-4 text-primary" />
            Tag em {rotulo}
          </DialogTitle>
          <DialogDescription className="text-muted-foreground">
            Quem já tem a tag fica como está.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="inline-flex rounded-lg border border-border p-0.5 text-sm">
            {(["add", "remove"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setModo(m)}
                className={`rounded-md px-3 py-1 ${
                  modo === m
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {m === "add" ? "Adicionar tag" : "Remover tag"}
              </button>
            ))}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="bulk-tag">Tag</Label>
            <select
              id="bulk-tag"
              value={tagId}
              onChange={(e) => setTagId(e.target.value)}
              className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm text-foreground outline-none focus:border-primary"
            >
              <option value="">Escolha a tag…</option>
              {modo === "add" && <option value={NOVA}>+ Criar tag nova</option>}
              {tags.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            {tagId === NOVA && modo === "add" && (
              <Input
                autoFocus
                value={novaTag}
                onChange={(e) => setNovaTag(e.target.value)}
                placeholder="Nome da tag nova"
                className="mt-2 border-border bg-card"
              />
            )}
          </div>

          {disparaAutomacao && (
            <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
              <p className="flex items-start gap-2 text-amber-200">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                <span>
                  Esta tag liga a automação{" "}
                  <strong>{automacoes.join(", ")}</strong>. Ela vai rodar para
                  cada um dos {rotulo} que ainda não têm a tag — inclusive
                  envio de mensagem, se a automação manda.
                </span>
              </p>
              <label className="flex items-center gap-2 text-foreground">
                <Checkbox checked={ciente} onCheckedChange={(v) => setCiente(!!v)} />
                Entendi, pode rodar a automação
              </label>
            </div>
          )}

          {salvando && (
            <p className="text-xs text-muted-foreground">
              {progresso} de {n} processados…
            </p>
          )}
        </div>

        <DialogFooter className="border-border bg-popover">
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={salvando}
            className="border-border text-muted-foreground hover:bg-muted"
          >
            Cancelar
          </Button>
          <Button onClick={confirmar} disabled={!pronto || salvando}>
            {salvando && <Loader2 className="size-4 animate-spin" />}
            {modo === "add" ? `Adicionar em ${rotulo}` : `Remover de ${rotulo}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
