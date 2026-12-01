import type { FinancialData, Payment } from "../models/finance";

export type ObligationSource = "monthly" | "nonMonthly";
export type LinkedSpendingSource = "expense" | "cardTransaction";
export const isResolutionPayment = (payment?: Payment): boolean =>
  payment?.obligationResolution === "linked" || payment?.obligationResolution === "external";
export const linkedSpendingPayment = (data: FinancialData, source: LinkedSpendingSource, id: string): Payment | undefined =>
  Object.values(data.payments).find(p => !p.reversedAt && p.obligationResolution === "linked" && p.linkedSpendingSource === source && p.linkedSpendingId === id);
export const resolvedPaymentForOccurrence = (data: FinancialData, occurrence: {paymentId?: string}): Payment | undefined => {
  const p = occurrence.paymentId ? data.payments[occurrence.paymentId] : undefined;
  return p && !p.reversedAt && isResolutionPayment(p) ? p : undefined;
};
export const resolutionLabel = (p: Payment): string => p.obligationResolution === "linked" ? "Pago existente vinculado" : "Pagado externamente";
export const assertSpendingNotLinked = (data: FinancialData, source: LinkedSpendingSource, id: string): void => {
  if (linkedSpendingPayment(data, source, id)) throw new Error("Este gasto cubre una obligación. Desvincula primero el pago desde Presupuesto o Gastos no mensuales; el movimiento original se conservará.");
};

/** This exemption never permits writing or reversing a monetary ledger record. */
export function isNonMonetaryResolutionPayment(p?: Payment): p is Payment {
  return Boolean(p && isResolutionPayment(p) && p.historical === true && p.historicalSource === "unknown"
    && !p.cardTransactionId && !p.moneyTransactionId && !p.feeMoneyTransactionId && !p.loanTransactionId
    && !p.loanId && !p.moneyAccountId && !p.cardId && !p.transferFeeMinor && !p.settlementAmountDopMinor
    && !p.savingsTransactionIds?.length && !p.reportingMethod && !p.reportingMoneyAccountId && !p.reportingCardId);
}

const withoutReversalMetadata = (p: Payment) => {
  const { reversedAt: _reversedAt, updatedAt: _updatedAt, updatedBy: _updatedBy, version: _version, ...rest } = p;
  return Object.fromEntries(Object.entries(rest).sort(([a],[b]) => a.localeCompare(b)));
};
export function isResolutionPaymentChange(data: FinancialData, id: string, value: unknown, updates: Record<string, unknown>): boolean {
  const next = value as Payment | undefined;
  if (!isNonMonetaryResolutionPayment(next) || next.id !== id) return false;
  const old = data.payments[id];
  const path = `${next.sourceType === "monthly" ? "monthlyOccurrences" : "nonMonthlyOccurrences"}/${next.sourceId}`;
  const occurrence = updates[path] as {status?: string; paymentId?: string | null; actualAmountMinor?: number} | undefined;
  if (!occurrence) return false;
  if (!old) return !next.reversedAt && occurrence.status === "paid" && occurrence.paymentId === id && occurrence.actualAmountMinor === next.amountMinor;
  return isNonMonetaryResolutionPayment(old) && !old.reversedAt && Boolean(next.reversedAt)
    && occurrence.status === "upcoming" && !occurrence.paymentId
    && JSON.stringify(withoutReversalMetadata(old)) === JSON.stringify(withoutReversalMetadata(next));
}

/** Only explicit obligation completion/cancellation/reopening patches can preserve existing balance closings. */
export function isResolutionOnlyPatch(data: FinancialData, updates: Record<string, unknown>): boolean {
  let hasOccurrence = false;
  for (const [path, value] of Object.entries(updates)) {
    const [group, id] = path.split("/");
    if (group === "payments") {
      if (!isResolutionPaymentChange(data, id, value, updates)) return false;
    } else if (group === "monthlyOccurrences" || group === "nonMonthlyOccurrences") {
      const old = data[group][id];
      const next = value as typeof old | null;
      if (!old || !next || next.id !== id) return false;
      if (old.status === "upcoming" && next.status === "cancelled" && next.cancelledAt) hasOccurrence = true;
      else if (old.status === "cancelled" && old.cancelledAt && next.status === "upcoming") hasOccurrence = true;
      else if (old.status === "upcoming" && next.status === "paid" && next.paymentId && isResolutionPaymentChange(data, next.paymentId, updates[`payments/${next.paymentId}`], updates)) hasOccurrence = true;
      else if (old.status === "paid" && next.status === "upcoming" && old.paymentId && isResolutionPaymentChange(data, old.paymentId, updates[`payments/${old.paymentId}`], updates)) hasOccurrence = true;
      else return false;
    } else if (group !== "nonMonthlyExpenses") return false;
  }
  return hasOccurrence;
}
