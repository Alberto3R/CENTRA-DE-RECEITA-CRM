"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, ArrowRightLeft, Loader2 } from "lucide-react";

import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import {
  etapaMatriculaCadencia,
  fluxosQueDisparam,
  moverNegociosEmMassa,
  type FluxoEtapa,
} from "@/lib/bulk/acoes-em-massa";
import type { Deal, PipelineStage } from "@/types";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface BulkMoveDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  deals: Deal[];
  stages: PipelineStage[];
  pipelineName: string;
  onDone: () => void;
}

/**
 * Leva vários negócios para uma etapa de uma vez.
 *
 * Antes de confirmar, mostra o que a etapa de destino dispara sozinha:
 * fluxo "negócio entra em etapa" (manda WhatsApp), evento de conversão da
 * Meta e cadência do SDR. Fluxo com mensagem exige marcar que está ciente.
 */
export function BulkMoveDialog({
  open,
  onOpenChange,
  deals,
  stages,
  pipelineName,
  onDone,
}: BulkMoveDialogProps) {
  const supabase = useMemo(() => createClient(), []);
  const { accountId } = useAuth();

  const [stageId, setStageId] = useState("");
  const [fluxos, setFluxos] = useState<FluxoEtapa[]>([]);
  const [ciente, setCiente] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [progresso, setProgresso] = useState(0);

  const ordenadas = useMemo(
    () => [...stages].sort((a, b) => a.position - b.position),
    [stages],
  );

  useEffect(() => {
    if (!open) return;
    setStageId("");
    setCiente(false);
    setProgresso(0);
    if (!accountId) return;
    let cancel = false;
    (async () => {
      const { data } = await supabase
        .from("flows")
        .select("id, name, trigger_config")
        .eq("account_id", accountId)
        .eq("status", "active")
        .eq("trigger_type", "deal_stage");
      if (!cancel) setFluxos((data ?? []) as FluxoEtapa[]);
    })();
    return () => {
      cancel = true;
    };
  }, [open, accountId, supabase]);

  const destino = ordenadas.find((s) => s.id === stageId) ?? null;
  // Quem já está na etapa não muda nada — nem conta, nem dispara.
  const aMover = useMemo(
    () => (stageId ? deals.filter((d) => d.stage_id !== stageId) : deals),
    [deals, stageId],
  );
  const jaNaEtapa = deals.length - aMover.length;

  const fluxosDoDestino = destino
    ? fluxosQueDisparam(fluxos, destino.name, pipelineName)
    : [];
  const capiEvent = destino
    ? (destino as PipelineStage & { capi_event?: string | null }).capi_event
    : null;
  const cadencia = destino ? etapaMatriculaCadencia(destino.name, pipelineName) : false;

  const n = aMover.length;
  const rotulo = `${n} negócio${n === 1 ? "" : "s"}`;
  const pronto = !!destino && n > 0 && (fluxosDoDestino.length === 0 || ciente);

  async function confirmar() {
    if (!pronto || !destino) return;
    setSalvando(true);
    setProgresso(0);
    try {
      const r = await moverNegociosEmMassa(
        supabase,
        aMover.map((d) => d.id),
        destino.id,
        setProgresso,
      );
      if (r.falhas > 0) {
        toast.error(
          `${r.falhas} negócio${r.falhas === 1 ? "" : "s"} não mudaram de etapa. Tente de novo.`,
        );
      }
      if (r.feitos > 0) {
        toast.success(
          `${r.feitos} negócio${r.feitos === 1 ? "" : "s"} em "${destino.name}"`,
        );
      }
      onOpenChange(false);
      onDone();
    } catch (e) {
      console.error("mover em massa:", e);
      toast.error("Falha ao mover os negócios");
    } finally {
      setSalvando(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !salvando && onOpenChange(o)}>
      <DialogContent className="border-border bg-popover text-popover-foreground sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowRightLeft className="size-4 text-primary" />
            Mover {deals.length} negócio{deals.length === 1 ? "" : "s"}
          </DialogTitle>
          <DialogDescription className="text-muted-foreground">
            É o mesmo que arrastar cada card: fica no histórico de cada negócio.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="bulk-stage">Para a etapa</Label>
            <select
              id="bulk-stage"
              value={stageId}
              onChange={(e) => {
                setStageId(e.target.value);
                setCiente(false);
              }}
              className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm text-foreground outline-none focus:border-primary"
            >
              <option value="">Escolha a etapa…</option>
              {ordenadas.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            {destino && jaNaEtapa > 0 && (
              <p className="text-xs text-muted-foreground">
                {jaNaEtapa} já {jaNaEtapa === 1 ? "está" : "estão"} em &quot;{destino.name}&quot; e
                {jaNaEtapa === 1 ? " fica" : " ficam"} como {jaNaEtapa === 1 ? "está" : "estão"}.
              </p>
            )}
          </div>

          {fluxosDoDestino.length > 0 && (
            <div className="space-y-2 rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm">
              <p className="flex items-start gap-2 text-red-300">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                <span>
                  Entrar em &quot;{destino?.name}&quot; liga o fluxo{" "}
                  <strong>{fluxosDoDestino.map((f) => f.name).join(", ")}</strong>.
                  Ele manda mensagem de WhatsApp para cada um dos {rotulo}.
                </span>
              </p>
              <label className="flex items-center gap-2 text-foreground">
                <Checkbox checked={ciente} onCheckedChange={(v) => setCiente(!!v)} />
                Entendi, pode mandar as mensagens
              </label>
            </div>
          )}

          {capiEvent && (
            <p className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-200">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              Esta etapa envia o evento &quot;{capiEvent}&quot; para a Meta a cada negócio que
              entra. Mover em massa conta como {n} conversões.
            </p>
          )}

          {cadencia && (
            <p className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-200">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              Esta etapa coloca cada negócio na cadência do SDR.
            </p>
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
            {destino ? `Mover ${rotulo}` : "Mover"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
