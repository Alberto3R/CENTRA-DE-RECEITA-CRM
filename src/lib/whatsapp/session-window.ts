/**
 * Janela de atendimento de 24h da Meta: abre (e reabre) a cada mensagem do
 * cliente. Dentro dela dá para mandar texto livre; fora, só modelo aprovado.
 * `last_customer_message_at` vem da migration 127 (gatilho em messages).
 */
export const SESSION_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Milissegundos que faltam para a janela fechar (0 se fechada ou sem mensagem do cliente). */
export function sessionWindowMsLeft(
  lastCustomerMessageAt: string | null | undefined,
  now: number = Date.now(),
): number {
  if (!lastCustomerMessageAt) return 0;
  const at = new Date(lastCustomerMessageAt).getTime();
  if (Number.isNaN(at)) return 0;
  return Math.max(0, at + SESSION_WINDOW_MS - now);
}

export function isSessionWindowOpen(
  lastCustomerMessageAt: string | null | undefined,
  now: number = Date.now(),
): boolean {
  return sessionWindowMsLeft(lastCustomerMessageAt, now) > 0;
}

/** "18h" / "35min" — rótulo curto do tempo que resta na janela. */
export function formatSessionWindowLeft(msLeft: number): string {
  if (msLeft <= 0) return "";
  const minutes = Math.floor(msLeft / 60_000);
  if (minutes >= 60) return `${Math.floor(minutes / 60)}h`;
  return `${Math.max(1, minutes)}min`;
}
