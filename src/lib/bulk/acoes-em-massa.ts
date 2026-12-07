// Ações em massa do CRM: tag em vários contatos e mudar vários negócios de
// etapa de uma vez. A tela chama estas funções; aqui fica só o que dá pra
// testar sem banco (lotes, quem dispara o quê) e as escritas em lote.
//
// Por que em lotes: o PostgREST põe o filtro `in.(...)` na URL. Com 900
// ids a URL passa de 30 KB e o servidor recusa. 200 ids ≈ 7,5 KB.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export const TAMANHO_LOTE = 200;

export function emLotes<T>(itens: T[], tamanho = TAMANHO_LOTE): T[][] {
  if (tamanho <= 0) throw new Error("tamanho do lote precisa ser > 0");
  const out: T[][] = [];
  for (let i = 0; i < itens.length; i += tamanho) {
    out.push(itens.slice(i, i + tamanho));
  }
  return out;
}

/** Ids únicos, sem vazios, na ordem em que apareceram. */
export function idsUnicos(ids: (string | null | undefined)[]): string[] {
  return [...new Set(ids.filter((x): x is string => !!x))];
}

// ── Gatilhos ─────────────────────────────────────────────────────────

export interface FluxoEtapa {
  id: string;
  name: string;
  trigger_config: { pipeline?: string; stages?: string[] } | null;
}

const norm = (s: string) => s.trim().toLowerCase();

/**
 * Fluxos "negócio entra em etapa" que disparam ao entrar em `etapa` do
 * funil `funil`. Mesma regra do sweeper (`src/lib/flows/deal-trigger.ts`):
 * nome da etapa sem caixa/espaço e, se o fluxo fixa o funil, o nome dele.
 */
export function fluxosQueDisparam(
  fluxos: FluxoEtapa[],
  etapa: string,
  funil: string,
): FluxoEtapa[] {
  return fluxos.filter((f) => {
    const cfg = f.trigger_config ?? {};
    const etapas = (cfg.stages ?? []).map(norm);
    if (!etapas.includes(norm(etapa))) return false;
    if (cfg.pipeline && norm(cfg.pipeline) !== norm(funil)) return false;
    return true;
  });
}

/** Etapa que matricula na cadência do SDR (`auto_enroll_cadence`). */
export function etapaMatriculaCadencia(etapa: string, funil: string): boolean {
  return funil === "Outbound SDR" && etapa === "Em cadência";
}

// ── Escritas ─────────────────────────────────────────────────────────

export interface ResultadoLote {
  feitos: number;
  falhas: number;
}

/**
 * Põe a tag em todos os contatos. Quem já tinha fica como está (a chave
 * única contact_id+tag_id ignora a repetição). `feitos` conta só os que
 * ganharam a tag agora.
 */
export async function aplicarTagEmMassa(
  db: Db,
  contactIds: string[],
  tagId: string,
  aoAvancar?: (processados: number) => void,
): Promise<ResultadoLote> {
  const res: ResultadoLote = { feitos: 0, falhas: 0 };
  let processados = 0;
  for (const lote of emLotes(idsUnicos(contactIds))) {
    const { data, error } = await db
      .from("contact_tags")
      .upsert(
        lote.map((contact_id) => ({ contact_id, tag_id: tagId })),
        { onConflict: "contact_id,tag_id", ignoreDuplicates: true },
      )
      .select("id");
    if (error) res.falhas += lote.length;
    else res.feitos += (data ?? []).length;
    processados += lote.length;
    aoAvancar?.(processados);
  }
  return res;
}

/** Tira a tag de todos os contatos. `feitos` = quantos tinham e perderam. */
export async function removerTagEmMassa(
  db: Db,
  contactIds: string[],
  tagId: string,
  aoAvancar?: (processados: number) => void,
): Promise<ResultadoLote> {
  const res: ResultadoLote = { feitos: 0, falhas: 0 };
  let processados = 0;
  for (const lote of emLotes(idsUnicos(contactIds))) {
    const { data, error } = await db
      .from("contact_tags")
      .delete()
      .eq("tag_id", tagId)
      .in("contact_id", lote)
      .select("id");
    if (error) res.falhas += lote.length;
    else res.feitos += (data ?? []).length;
    processados += lote.length;
    aoAvancar?.(processados);
  }
  return res;
}

/**
 * Leva os negócios para a etapa. Mesma escrita do arraste no kanban
 * (só `stage_id`): os gatilhos do banco registram histórico, tempo na
 * etapa e eventos como se cada card tivesse sido arrastado.
 */
export async function moverNegociosEmMassa(
  db: Db,
  dealIds: string[],
  stageId: string,
  aoAvancar?: (processados: number) => void,
): Promise<ResultadoLote> {
  const res: ResultadoLote = { feitos: 0, falhas: 0 };
  let processados = 0;
  for (const lote of emLotes(idsUnicos(dealIds))) {
    const { data, error } = await db
      .from("deals")
      .update({ stage_id: stageId })
      .in("id", lote)
      .select("id");
    if (error) res.falhas += lote.length;
    else res.feitos += (data ?? []).length;
    processados += lote.length;
    aoAvancar?.(processados);
  }
  return res;
}
