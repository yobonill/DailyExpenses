import type { Expense } from "../models/expense";
import type { Currency, FinancialData, MonthlyExpenseOccurrence, NonMonthlyOccurrence, Payment, PaymentMethod, NonMonthlyRecurrenceKind } from "../models/finance";
import { addDaysToDateKey, nextOccurrenceDate } from "./financeDates";
import { getNonMonthlyPlanOccurrenceDates, isExpandedNonMonthlyPlan } from "./financialGeneration";
import { reviewMeta, validatePastDate } from "./financialReview";
import { createId } from "./id";
import { toLocalDateKey } from "./date";
import { linkedSpendingPayment, resolvedPaymentForOccurrence, type LinkedSpendingSource, type ObligationSource } from "./obligationResolutionMetadata";

export type Obligation = MonthlyExpenseOccurrence | NonMonthlyOccurrence;
export type ResolutionRequest = { sourceType: ObligationSource; sourceId: string } & (
  { kind: "link"; spendingSource: LinkedSpendingSource; spendingId: string }
  | { kind: "external"; amountMinor: number; date: string; notes: string }
  | { kind: "cancel"; reason: string }
  | { kind: "reopen" }
);
export interface ResolutionCandidate {
  source: LinkedSpendingSource; id: string; name: string; category?: string;
  date: string; amountMinor: number; currency: Currency; method: PaymentMethod; accountId?: string; cardId?: string;
}

export function resolutionCandidates(data: FinancialData, expenses: Expense[], occurrence: Obligation): ResolutionCandidate[] {
  const candidates: ResolutionCandidate[] = [];
  const goalExpenses = new Set(Object.values(data.purchaseGoals).map(g => g.linkedDailyExpenseId).filter(Boolean));
  const goalCards = new Set(Object.values(data.purchaseGoals).map(g => g.linkedCardTransactionId).filter(Boolean));
  for (const e of expenses) {
    const currency = e.currency || "DOP";
    if (e.deletedAt || e.status !== "transferred" || currency !== occurrence.currency || e.category === "Ahorros" || goalExpenses.has(e.id) || linkedSpendingPayment(data, "expense", e.id)) continue;
    const amountMinor = e.unitPriceCents * e.quantity;
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) continue;
    const linkedCard = Object.values(data.cardTransactions).find(t => t.linkedDailyExpenseId === e.id && !t.reversedAt);
    candidates.push({source:"expense", id:e.id, name:e.name, category:e.category, date:e.occurredDate, amountMinor, currency,
      method:e.paymentMethod === "creditCard" ? "creditCard" : e.paymentMethod === "debit" ? "debitCard" : e.paymentMethod === "transfer" ? "bankTransfer" : "cash",
      accountId:e.moneyAccountId, cardId:linkedCard?.cardId});
  }
  for (const t of Object.values(data.cardTransactions)) {
    if (t.type !== "charge" || t.currency !== occurrence.currency || t.reversedAt || t.affectsCurrentBalance === false || t.linkedDailyExpenseId || t.linkedPaymentId || t.linkedPurchaseGoalId || goalCards.has(t.id) || t.category === "Ahorros" || linkedSpendingPayment(data, "cardTransaction", t.id)) continue;
    if (!Number.isSafeInteger(t.amountMinor) || t.amountMinor <= 0) continue;
    candidates.push({source:"cardTransaction",id:t.id,name:t.description,category:t.category,date:t.transactionDate,amountMinor:t.amountMinor,currency:t.currency,method:"creditCard",cardId:t.cardId});
  }
  return candidates;
}
const normalize = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
export function searchResolutionCandidates(candidates: ResolutionCandidate[], occurrence: Obligation, from: string, to: string, query: string, amountMinor?: number): ResolutionCandidate[] {
  const words = normalize(occurrence.name).split(/[^a-z0-9]+/).filter(w => w.length >= 3);
  const score = (c: ResolutionCandidate) => {
    const text = normalize(c.name);
    const nameScore = words.filter(w => text.includes(w)).length / Math.max(1,words.length);
    const dateGap = Math.abs(Date.parse(c.date) - Date.parse(occurrence.dueDate)) / 86400000;
    const amountGap = Math.abs(c.amountMinor - occurrence.expectedAmountMinor) / Math.max(1, occurrence.expectedAmountMinor);
    return 5 * nameScore + (c.category && c.category === occurrence.category ? 2 : 0) + 4 / (1 + amountGap * 4) + 2 / (1 + dateGap);
  };
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  return candidates.filter(c => (!from || c.date >= from) && (!to || c.date <= to) && (amountMinor === undefined || c.amountMinor === amountMinor)
    && terms.every(w => normalize(`${c.name} ${c.category || ""}`).includes(w)))
    .sort((a,b) => score(b)-score(a) || b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
}
export const defaultResolutionRange = (date: string) => ({from:addDaysToDateKey(date,-7),to:addDaysToDateKey(date,7)});

/** Existing loans, goals and allocated savings have additional accounting dependencies. Do not silently release or consume them. */
export function resolutionRestriction(data: FinancialData, item: Obligation): string | undefined {
  if (item.loanId) return "Esta obligación está vinculada a un préstamo; utiliza su flujo de pago para registrar el capital e intereses.";
  if ("sourcePurchaseGoalId" in item && item.sourcePurchaseGoalId) return "Esta obligación está vinculada a una meta de compra; resuélvela desde la meta.";
  if (item.category === "Ahorros") return "Esta obligación corresponde a ahorros; utiliza su flujo de depósito.";
  if (Object.values(data.savingsAllocations).some(a => a.obligationType === "nonMonthly" && a.obligationId === item.id && a.active && !a.releasedAt && !a.consumedAt)) return "Libera o gestiona primero los fondos reservados para esta obligación.";
  return undefined;
}

function scheduleUpdates(data: FinancialData, item: NonMonthlyOccurrence, reopen: boolean, actor: string, now: string): Record<string, unknown> {
  const plan = data.nonMonthlyExpenses[item.planId];
  if (!plan) throw new Error("No se encontró el plan de esta obligación.");
  const path = `nonMonthlyExpenses/${plan.id}`;
  if (isExpandedNonMonthlyPlan(plan)) {
    if (reopen) return plan.archivedAt || !plan.active ? {[path]:{...plan,active:true,archivedAt:undefined,...reviewMeta(actor,plan)}} : {};
    // Don't archive a bounded plan if another scheduled session still needs generation or payment.
    const others = getNonMonthlyPlanOccurrenceDates(plan,toLocalDateKey()).some(date => {
      const id = `${plan.id}_${date}`;
      return id !== item.id && (!data.nonMonthlyOccurrences[id] || data.nonMonthlyOccurrences[id].status === "upcoming");
    }) || Object.values(data.nonMonthlyOccurrences).some(o => o.planId === plan.id && o.id !== item.id && o.status === "upcoming");
    return plan.recurrenceEndDate && !others ? {[path]:{...plan,active:false,archivedAt:now,...reviewMeta(actor,plan)}} : {};
  }
  if (!reopen) {
    // A historical occurrence must not advance an already advanced schedule.
    if (plan.nextDueDate !== item.dueDate && plan.nextDueDate !== item.originalDueDate) return {};
    const next = nextOccurrenceDate(plan.nextDueDate,plan.recurrenceKind as Exclude<NonMonthlyRecurrenceKind,"weekdays">,plan.recurrenceInterval);
    return {[path]:next ? {...plan,nextDueDate:next,...reviewMeta(actor,plan)} : {...plan,active:false,archivedAt:now,...reviewMeta(actor,plan)}};
  }
  const anchor = item.originalDueDate || item.dueDate;
  // Reopen only this occurrence. An already generated or paid next occurrence is never deleted or rewound.
  if (plan.nextDueDate !== anchor && plan.nextDueDate !== item.dueDate) return {};
  return plan.active && !plan.archivedAt ? {} : {[path]:{...plan,active:true,archivedAt:undefined,...reviewMeta(actor,plan)}};
}

export function buildObligationResolutionUpdates(data: FinancialData, expenses: Expense[], request: ResolutionRequest, actor: string): Record<string, unknown> {
  const group = request.sourceType === "monthly" ? "monthlyOccurrences" : "nonMonthlyOccurrences";
  const item = data[group][request.sourceId];
  if (!item) throw new Error("La obligación ya no está disponible.");
  const restriction = resolutionRestriction(data,item);
  if (restriction) throw new Error(restriction);
  const path = `${group}/${item.id}`;
  const now = new Date().toISOString();
  const metadata = reviewMeta(actor,item);
  const schedule = (reopen: boolean) => request.sourceType === "nonMonthly" ? scheduleUpdates(data,item as NonMonthlyOccurrence,reopen,actor,now) : {};
  if (request.kind === "reopen") {
    const payment = resolvedPaymentForOccurrence(data,item);
    if (!payment && !(item.status === "cancelled" && item.cancelledAt)) throw new Error("Esta obligación no tiene una resolución que pueda revertirse aquí.");
    return {...schedule(true),[path]:{...item,status:"upcoming",actualAmountMinor:undefined,paymentId:undefined,completedAt:undefined,cancelledAt:undefined,cancelledReason:undefined,...metadata},
      ...(payment ? {[`payments/${payment.id}`]:{...payment,reversedAt:now,...reviewMeta(actor,payment)}} : {})};
  }
  if (item.status !== "upcoming" || item.paymentId || Object.values(data.payments).some(p=>!p.reversedAt && p.sourceType===request.sourceType && p.sourceId===item.id)) throw new Error("La obligación ya fue resuelta. Actualiza la pantalla.");
  if (request.kind === "cancel") return {...schedule(false),[path]:{...item,status:"cancelled",cancelledAt:now,cancelledReason:request.reason.trim() || "No aplica",...metadata}};
  const candidate = request.kind === "link" ? resolutionCandidates(data,expenses,item).find(c=>c.source===request.spendingSource && c.id===request.spendingId) : undefined;
  if (request.kind === "link" && !candidate) throw new Error("El gasto ya no está disponible para vincularse o ya cubre otra obligación.");
  const date = request.kind === "external" ? request.date : candidate!.date;
  const amount = request.kind === "external" ? request.amountMinor : candidate!.amountMinor;
  validatePastDate(date);
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error("Indica un monto real mayor que cero.");
  const id = createId();
  const payment: Payment = {id,sourceType:request.sourceType,sourceId:item.id,amountMinor:amount,currency:item.currency,paidDate:date,
    method:candidate?.method || "cash",historical:true,historicalSource:"unknown",reportingExactDate:date,
    obligationResolution:request.kind === "link" ? "linked" : "external",linkedSpendingSource:candidate?.source,linkedSpendingId:candidate?.id,
    notes:request.kind === "external" ? request.notes.trim() || "Pago realizado por terceros" : `Pago existente: ${candidate!.name}`,
    ...reviewMeta(actor)};
  return {...schedule(false),[path]:{...item,status:"paid",actualAmountMinor:amount,paymentId:id,...(request.sourceType === "nonMonthly" ? {completedAt:now} : {}),...metadata},[`payments/${id}`]:payment};
}
