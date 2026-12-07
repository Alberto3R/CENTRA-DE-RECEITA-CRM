import { describe, expect, it } from "vitest";

import {
  aplicarTagEmMassa,
  emLotes,
  etapaMatriculaCadencia,
  fluxosQueDisparam,
  idsUnicos,
  moverNegociosEmMassa,
  removerTagEmMassa,
} from "./acoes-em-massa";

describe("emLotes", () => {
  it("quebra em pedaços do tamanho pedido", () => {
    expect(emLotes([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
  it("lista vazia não gera lote", () => {
    expect(emLotes([], 3)).toEqual([]);
  });
  it("recusa tamanho zero", () => {
    expect(() => emLotes([1], 0)).toThrow();
  });
});

describe("idsUnicos", () => {
  it("tira repetidos e vazios mantendo a ordem", () => {
    expect(idsUnicos(["a", null, "b", "a", undefined, "", "c"])).toEqual([
      "a",
      "b",
      "c",
    ]);
  });
});

describe("fluxosQueDisparam", () => {
  const fluxos = [
    { id: "1", name: "Boas-vindas", trigger_config: { stages: ["Prospecção"] } },
    {
      id: "2",
      name: "Só no Meteórico",
      trigger_config: { pipeline: "Lançamentos/Meteóricos", stages: [" conexão "] },
    },
    { id: "3", name: "Sem etapa", trigger_config: null },
  ];

  it("casa pelo nome da etapa sem ligar pra caixa", () => {
    expect(fluxosQueDisparam(fluxos, "prospecção", "Qualquer").map((f) => f.id)).toEqual([
      "1",
    ]);
  });
  it("respeita o funil quando o fluxo fixa um", () => {
    expect(fluxosQueDisparam(fluxos, "Conexão", "Pós ENG").map((f) => f.id)).toEqual([]);
    expect(
      fluxosQueDisparam(fluxos, "Conexão", "lançamentos/meteóricos").map((f) => f.id),
    ).toEqual(["2"]);
  });
  it("etapa sem fluxo não dispara nada", () => {
    expect(fluxosQueDisparam(fluxos, "Base", "X")).toEqual([]);
  });
});

describe("etapaMatriculaCadencia", () => {
  it("só a etapa da cadência do SDR", () => {
    expect(etapaMatriculaCadencia("Em cadência", "Outbound SDR")).toBe(true);
    expect(etapaMatriculaCadencia("Em cadência", "Outro funil")).toBe(false);
  });
});

// Supabase de mentira: registra cada chamada e devolve o que o teste mandar.
function dbFake(responder: (lote: string[]) => { data?: unknown[]; error?: unknown }) {
  const chamadas: { op: string; ids: string[]; payload?: unknown }[] = [];
  const db = {
    from: () => {
      const q: Record<string, unknown> = {};
      let op = "";
      let ids: string[] = [];
      let payload: unknown;
      q.upsert = (rows: { contact_id: string }[]) => {
        op = "upsert";
        ids = rows.map((r) => r.contact_id);
        payload = rows;
        return q;
      };
      q.update = (p: unknown) => {
        op = "update";
        payload = p;
        return q;
      };
      q.delete = () => {
        op = "delete";
        return q;
      };
      q.eq = () => q;
      q.in = (_col: string, v: string[]) => {
        ids = v;
        return q;
      };
      q.select = async () => {
        chamadas.push({ op, ids, payload });
        return responder(ids);
      };
      return q;
    },
  };
  return { db, chamadas };
}

describe("escritas em lote", () => {
  const ids = Array.from({ length: 450 }, (_, i) => `id-${i}`);

  it("aplica tag em lotes de 200 e conta só os novos", async () => {
    const { db, chamadas } = dbFake((lote) => ({ data: lote.slice(1) }));
    const progresso: number[] = [];
    const r = await aplicarTagEmMassa(db, [...ids, "id-0"], "tag", (n) => progresso.push(n));
    expect(chamadas.map((c) => c.ids.length)).toEqual([200, 200, 50]);
    expect(r).toEqual({ feitos: 447, falhas: 0 });
    expect(progresso).toEqual([200, 400, 450]);
  });

  it("um lote com erro não derruba os outros", async () => {
    let n = 0;
    const { db } = dbFake((lote) => (n++ === 1 ? { error: { message: "x" } } : { data: lote }));
    const r = await moverNegociosEmMassa(db, ids, "etapa");
    expect(r).toEqual({ feitos: 250, falhas: 200 });
  });

  it("mover grava só stage_id", async () => {
    const { db, chamadas } = dbFake((lote) => ({ data: lote }));
    await moverNegociosEmMassa(db, ["a"], "etapa-x");
    expect(chamadas[0].payload).toEqual({ stage_id: "etapa-x" });
  });

  it("remover conta quem perdeu a tag", async () => {
    const { db } = dbFake(() => ({ data: [{ id: "1" }] }));
    const r = await removerTagEmMassa(db, ids, "tag");
    expect(r).toEqual({ feitos: 3, falhas: 0 });
  });
});
