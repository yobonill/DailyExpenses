import type { FinancialConflictDiagnostic, FinancialData, FinancialPendingOperation } from "../models/finance";
import { applyFinancialUpdates } from "./financialState";
import { findFinancialIntegrityIssue, getAtPath, reconcileVersionedUpdates } from "./financialIntegrity";
import { formatCurrency } from "./money";

export function diagnosePendingOperation(current: FinancialData, operation: FinancialPendingOperation): FinancialConflictDiagnostic | null {
  if (operation.replaceRoot) return { code: "replacement", message: "Esta operación reemplazaría la base compartida completa. No se valida como un movimiento individual.", paths: [] };
  try {
    const reconciliation = reconcileVersionedUpdates(current, JSON.parse(JSON.stringify(operation.updates)));
    if (reconciliation.conflict) return reconciliation.diagnostic ?? { code: "conflict", message: "Conflicto de versiones.", paths: [] };
    const issue = findFinancialIntegrityIssue(applyFinancialUpdates(current, reconciliation.updates));
    if (!issue) return null;
    const before = findFinancialIntegrityIssue(current);
    return { ...issue, existedBefore: Boolean(before && before.code === issue.code && JSON.stringify(before.paths) === JSON.stringify(issue.paths)) };
  } catch (reason) {
    return { code: "validation-error", message: `No se pudo evaluar la operación: ${reason instanceof Error ? reason.message : String(reason)}`, paths: [] };
  }
}

const labels: Record<string, string> = {
  managedExpenses: "Gasto diario", moneyTransactions: "Movimiento de cuenta", cardTransactions: "Movimiento de tarjeta", payments: "Pago de obligación", monthlyOccurrences: "Obligación mensual", nonMonthlyOccurrences: "Gasto no mensual", incomeOccurrences: "Ingreso", savingsTransactions: "Movimiento de ahorros", loanTransactions: "Movimiento de préstamo", moneyAccounts: "Cuenta", creditCards: "Tarjeta", savingsFunds: "Fondo", savingsAllocations: "Reserva de ahorros", monthlyTemplates: "Plantilla mensual", purchaseGoals: "Meta de compra", cycleClosings: "Cierre de quincena", balanceIssues: "Incidencia de saldo", reviewControl: "Versión general de la base", changeAudits: "Auditoría", settings: "Configuración", lastBackupAt: "Fecha del respaldo", banks: "Banco", loans: "Préstamo", incomeTemplates: "Plantilla de ingreso", cardStatements: "Estado de cuenta", cardPaymentPlans: "Plan de pago", nonMonthlyExpenses: "Plantilla de gasto futuro", savingsAccountReconciliations: "Conciliación de ahorros",
};
export const isTechnicalPath = (path: string) => path === "reviewControl" || path.startsWith("changeAudits/");
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
export function describePendingRecord(path: string, value: unknown, lookup: (path: string) => unknown): string {
  const row = record(value);
  const group = path.split("/")[0];
  const occurrence = row.sourceId ? record(lookup(`${row.sourceType === "monthly" ? "monthlyOccurrences" : "nonMonthlyOccurrences"}/${row.sourceId}`)) : {};
  const name = row.description || row.name || occurrence.name || row.notes;
  const minor = typeof row.unitPriceCents === "number" && typeof row.quantity === "number" ? row.unitPriceCents * row.quantity : row.amountMinor ?? row.actualAmountMinor ?? row.expectedAmountMinor ?? row.estimatedAmountMinor ?? row.totalPaymentMinor;
  const currency = row.currency ?? (group === "managedExpenses" ? "DOP" : undefined);
  const amount = typeof minor === "number" ? (currency === "DOP" || currency === "USD" ? formatCurrency(minor, currency) : `${(minor / 100).toFixed(2)} (moneda no indicada)`) : undefined;
  const date = row.transactionDate || row.occurredDate || row.paidDate || row.receivedDate || row.dueDate || row.expectedDate || row.cutoff;
  const links = [["moneyAccounts", row.moneyAccountId || row.accountId], ["creditCards", row.cardId], ["savingsFunds", row.fundId], ["loans", row.loanId]].flatMap(([collection, id]) => {
    if (!id) return [];
    const related = record(lookup(`${collection}/${id}`));
    return [String(related.name || id)];
  });
  return [labels[group] || group, name, amount, date, ...links].filter(Boolean).join(" · ");
}

export function pendingOperationRows(operation: FinancialPendingOperation, confirmed: FinancialData | null, diagnostic?: FinancialConflictDiagnostic | null) {
  const paths = [...new Set([...Object.keys(operation.updates || {}), ...(operation.diagnostic?.paths || []), ...(diagnostic?.paths || [])])];
  const lookup = (path: string) => Object.prototype.hasOwnProperty.call(operation.updates, path) ? operation.updates[path] : confirmed ? getAtPath(confirmed, path) : undefined;
  return paths.map(path => {
    const requested = Object.prototype.hasOwnProperty.call(operation.updates, path);
    const local = requested ? operation.updates[path] : undefined;
    const remote = confirmed ? getAtPath(confirmed, path) : undefined;
    return { path, requested, local, remote, technical: isTechnicalPath(path), label: describePendingRecord(path, requested && local !== null ? local : remote, lookup) };
  });
}
