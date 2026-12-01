import type { Currency } from "../models/finance";

// Both entry points use the same explicit minor-unit amounts; FX is display-only.
export function transferRate(source: Currency, destination: Currency, sent: number, received: number): number | undefined {
  if (source === destination || !Number.isSafeInteger(sent) || !Number.isSafeInteger(received) || sent <= 0 || received <= 0) return undefined;
  return source === "USD" ? received / sent : sent / received;
}

export function resolveTransferAmounts(source: Currency, destination: Currency, sent: number, received: number | undefined, fee: number) {
  const incoming = source === destination ? sent : received;
  if (!Number.isSafeInteger(sent) || sent <= 0 || incoming === undefined || !Number.isSafeInteger(incoming) || incoming <= 0 || !Number.isSafeInteger(fee) || fee < 0 || !Number.isSafeInteger(sent + fee)) {
    throw new Error("Introduce el monto enviado, el monto recibido y una comisión válida en sus monedas correspondientes.");
  }
  return { sent, received: incoming, fee, totalDebit: sent + fee, rate: transferRate(source, destination, sent, incoming) };
}
