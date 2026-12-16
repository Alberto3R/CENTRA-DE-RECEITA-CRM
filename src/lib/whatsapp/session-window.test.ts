import { describe, it, expect } from "vitest";
import {
  isSessionWindowOpen,
  sessionWindowMsLeft,
  formatSessionWindowLeft,
} from "./session-window";

const NOW = new Date("2026-12-16T12:00:00Z").getTime();
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const H = 60 * 60 * 1000;

describe("janela de 24h", () => {
  it("fica aberta antes de 24h da última mensagem do cliente", () => {
    expect(isSessionWindowOpen(ago(23 * H), NOW)).toBe(true);
    expect(formatSessionWindowLeft(sessionWindowMsLeft(ago(6 * H), NOW))).toBe("18h");
  });

  it("fecha em 24h ou mais", () => {
    expect(isSessionWindowOpen(ago(24 * H), NOW)).toBe(false);
    expect(isSessionWindowOpen(ago(30 * H), NOW)).toBe(false);
  });

  it("sem mensagem do cliente = fechada", () => {
    expect(isSessionWindowOpen(null, NOW)).toBe(false);
    expect(isSessionWindowOpen(undefined, NOW)).toBe(false);
    expect(isSessionWindowOpen("lixo", NOW)).toBe(false);
  });

  it("mostra minutos na última hora", () => {
    expect(formatSessionWindowLeft(sessionWindowMsLeft(ago(24 * H - 35 * 60_000), NOW))).toBe("35min");
  });
});
