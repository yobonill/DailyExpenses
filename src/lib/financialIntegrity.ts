import { isNonMonetaryResolutionPayment, isResolutionPayment } from "./obligationResolutionMetadata";
import { assertOpenHistoryUpdates } from "./openCycles";
import type { FinancialData, RecordMetadata, FinancialConflictDiagnostic } from "../models/finance";
import { getCardCurrentDebt, getFundAllocated, getFundBalance, getPurchaseGoalReserved } from "./financialCalculations";
import { getLoanBalance } from "./loanLedger";
import { CASH_ACCOUNT_ID, LEGACY_BANK_ACCOUNT_ID, getAccountReservedSavings, getMoneyAccountBalance, hasUnifiedSavingsAccounts } from "./moneyLedger";

export const getAtPath = (target: unknown, path: string): unknown => {
  let cursor = target;
  for (const part of path.split("/").filter(Boolean)) {
    if (!cursor || typeof cursor !== "object") return undefined;
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return cursor;
};

const recordVersion = (value: unknown): number | undefined => {
  if (!value || typeof value !== "object") return undefined;
  const version = (value as Partial<RecordMetadata>).version;
  return typeof version === "number" ? version : undefined;
};

export const reconcileVersionedUpdates = (
  current: FinancialData,
  requested: Record<string, unknown>,
): { updates: Record<string, unknown>; conflict: boolean; diagnostic?: FinancialConflictDiagnostic } => {
  const conflict = (code: string, message: string, paths: string[], values?: FinancialConflictDiagnostic["values"]) => ({ updates: {}, conflict: true, diagnostic: { code, message, paths, values } });
  try { assertOpenHistoryUpdates(current, requested); } catch (reason) {
    const error = reason as { message?: string; path?: string };
    return conflict("closed-history", error.message || "No se pudo validar el ciclo histórico.", error.path ? [error.path] : []);
  }
  const updates: Record<string, unknown> = {};
  for (const [path, value] of Object.entries(requested)) {
    const incomingVersion = recordVersion(value);
    const currentVersion = recordVersion(getAtPath(current, path));
    if (incomingVersion !== undefined && currentVersion !== undefined) {
      if (path === "reviewControl" && incomingVersion !== currentVersion + 1) return conflict("review-version", "La base compartida cambió desde que se preparó esta operación (puede ser otro movimiento distinto). No se puede confirmar este cambio con esa versión.", [path], { localVersion: incomingVersion, firebaseVersion: currentVersion });
      // Existing cycle closings are legitimately advanced by reconciliation (for example v1 -> v2).
      // The generic next-version check below provides optimistic concurrency: the first reconciler wins,
      // while a stale/duplicate reconciliation is rejected once the shared closing version has advanced.
      if (path.startsWith("changeAudits/")) return conflict("duplicate-audit", "Ya existe esta auditoría en Firebase.", [path]);
      if (path.startsWith("savingsAccountReconciliations/")) {
        // The reconciliation marker guards its complete multi-path operation.
        // If another device already created it, none of this queued operation may run.
        return conflict("duplicate-reconciliation", "Otra operación ya registró esta conciliación de ahorros.", [path]);
      }
      if (incomingVersion === 1 && currentVersion >= 1) continue;
      if (incomingVersion !== currentVersion + 1) return conflict("record-version", "La versión de este registro cambió en Firebase. Se requiere revisar el movimiento.", [path], { localVersion: incomingVersion, firebaseVersion: currentVersion });
    }
    updates[path] = value;
  }
  return { updates, conflict: false };
};

// The same predicates and order as the original boolean validator.
export const findFinancialIntegrityIssue = (candidate: FinancialData): FinancialConflictDiagnostic | null => {
  const issue = (code: string, message: string, paths: string[], values?: FinancialConflictDiagnostic["values"]): FinancialConflictDiagnostic => ({ code, message, paths, values });
  for (const [bankId, bank] of Object.entries(candidate.banks)) {
    if (bank.id !== bankId || !bank.name.trim() || typeof bank.active !== "boolean") return issue("bank-invalid", "Banco con identificador, nombre o estado inválido.", [`banks/${bankId}`]);
  }
  const activePaymentKeys = new Map<string, string>();
  const linkedSpendingKeys = new Map<string, string>();
  for (const payment of Object.values(candidate.payments)) {
    if (payment.reversedAt) continue;
    if (isResolutionPayment(payment)) {
      if (!isNonMonetaryResolutionPayment(payment) || payment.reportingExactDate !== payment.paidDate || !Number.isSafeInteger(payment.amountMinor) || payment.amountMinor <= 0) return issue("resolution-metadata", "Resolución de obligación: tipo, fecha o importe inválido.", [`payments/${payment.id}`]);
      const occurrence = (payment.sourceType === "monthly" ? candidate.monthlyOccurrences : candidate.nonMonthlyOccurrences)[payment.sourceId];
      if (!occurrence || occurrence.status !== "paid" || occurrence.paymentId !== payment.id || occurrence.actualAmountMinor !== payment.amountMinor || occurrence.currency !== payment.currency) return issue("resolution-occurrence", "La obligación vinculada no coincide con el pago (estado, importe, moneda o vínculo).", [`payments/${payment.id}`, `${payment.sourceType === "monthly" ? "monthlyOccurrences" : "nonMonthlyOccurrences"}/${payment.sourceId}`]);
      if (payment.obligationResolution === "linked") {
        const source = payment.linkedSpendingSource, id = payment.linkedSpendingId;
        if (!id || (source !== "expense" && source !== "cardTransaction")) return issue("resolution-link", "Falta un gasto válido vinculado a la resolución.", [`payments/${payment.id}`]);
        const key = `${source}:${id}`;
        if (linkedSpendingKeys.has(key)) return issue("duplicate-spending", "El mismo gasto está vinculado a más de una resolución.", [`payments/${payment.id}`, `payments/${linkedSpendingKeys.get(key)}`, `${source === "expense" ? "managedExpenses" : "cardTransactions"}/${id}`]);
        linkedSpendingKeys.set(key, payment.id);
        if (source === "expense") {
          // Legacy /expenses records are outside this root and were verified at selection time.
          const expense = candidate.managedExpenses[id];
          if (expense && (expense.deletedAt || expense.status !== "transferred" || (expense.currency || "DOP") !== payment.currency || expense.occurredDate !== payment.paidDate || expense.unitPriceCents * expense.quantity !== payment.amountMinor)) return issue("resolution-expense", "El gasto vinculado no coincide con el pago (estado, fecha, moneda o importe).", [`payments/${payment.id}`, `managedExpenses/${id}`]);
          if (Object.values(candidate.purchaseGoals).some(g => g.linkedDailyExpenseId === id)) return issue("expense-goal", "El gasto ya está vinculado a una meta de compra.", [`payments/${payment.id}`, `managedExpenses/${id}`]);
        } else {
          const card = candidate.cardTransactions[id];
          if (!card || card.reversedAt || card.type !== "charge" || card.affectsCurrentBalance === false || card.linkedPaymentId || card.linkedDailyExpenseId || card.linkedPurchaseGoalId || card.currency !== payment.currency || card.transactionDate !== payment.paidDate || card.amountMinor !== payment.amountMinor) return issue("resolution-card", "El cargo vinculado no existe o no cumple las condiciones de la resolución (fecha, moneda, importe o vínculos).", [`payments/${payment.id}`, `cardTransactions/${id}`]);
          if (Object.values(candidate.purchaseGoals).some(g => g.linkedCardTransactionId === id)) return issue("card-goal", "El cargo ya está vinculado a una meta de compra.", [`payments/${payment.id}`, `cardTransactions/${id}`]);
        }
      } else if (payment.linkedSpendingSource || payment.linkedSpendingId) return issue("unexpected-link", "Esta resolución no admite un gasto vinculado.", [`payments/${payment.id}`]);
    } else if (payment.obligationResolution || payment.linkedSpendingSource || payment.linkedSpendingId) return issue("unexpected-resolution", "Un pago monetario contiene datos de resolución no permitidos.", [`payments/${payment.id}`]);
    if (payment.historical) {
      if (!payment.historicalSource
        || !["unknown", "creditCardOpeningBalance", "cashOrBankBeforeTracking"].includes(payment.historicalSource)
        || payment.cardTransactionId
        || payment.moneyTransactionId
        || payment.feeMoneyTransactionId
        || payment.loanTransactionId
        || (payment.savingsTransactionIds && payment.savingsTransactionIds.length > 0)) return issue("historical-links", "Pago histórico con origen inválido o movimientos monetarios vinculados.", [`payments/${payment.id}`]);
      if (payment.historicalSource === "creditCardOpeningBalance"
        && (payment.method !== "creditCard" || !payment.cardId || !candidate.creditCards[payment.cardId])) return issue("historical-card", "Pago histórico de tarjeta sin tarjeta válida o método correcto.", [`payments/${payment.id}`]);
      if (payment.reportingMethod && !["cash", "bankTransfer", "debitCard", "creditCard"].includes(payment.reportingMethod)) return issue("historical-method", "Método de reporte histórico inválido.", [`payments/${payment.id}`]);
      if (payment.reportingMethod === "creditCard" && (!payment.reportingCardId || !candidate.creditCards[payment.reportingCardId])) return issue("historical-report-card", "Falta la tarjeta del reporte histórico.", [`payments/${payment.id}`]);
      if (payment.reportingMethod && payment.reportingMethod !== "creditCard"
        && (!payment.reportingMoneyAccountId || !candidate.moneyAccounts[payment.reportingMoneyAccountId])) return issue("historical-report-account", "Falta la cuenta del reporte histórico.", [`payments/${payment.id}`]);
    } else if (payment.historicalSource || payment.reportingMethod || payment.reportingMoneyAccountId || payment.reportingCardId || payment.reportingClassifiedAt) return issue("unexpected-historical", "Pago no histórico contiene metadatos históricos.", [`payments/${payment.id}`]);
    for (const transactionId of payment.savingsTransactionIds || []) {
      const transaction = candidate.savingsTransactions[transactionId];
      if (!transaction || transaction.linkedPaymentId !== payment.id || transaction.reversedAt) return issue("payment-savings-link", "El movimiento de ahorro no existe, está revertido o pertenece a otro pago.", [`payments/${payment.id}`, `savingsTransactions/${transactionId}`]);
    }
    const key = `${payment.sourceType}:${payment.sourceId}`;
    if (activePaymentKeys.has(key)) return issue("duplicate-payment", "Hay más de un pago activo para la misma obligación.", [`payments/${payment.id}`, `payments/${activePaymentKeys.get(key)}`, `${payment.sourceType === "monthly" ? "monthlyOccurrences" : "nonMonthlyOccurrences"}/${payment.sourceId}`]);
    activePaymentKeys.set(key, payment.id);
  }
  for (const [accountId, account] of Object.entries(candidate.moneyAccounts)) {
    const isCash = accountId === CASH_ACCOUNT_ID;
    const isLegacy = accountId === LEGACY_BANK_ACCOUNT_ID;
    const bank = account.bankId ? candidate.banks[account.bankId] : undefined;
    if (account.id !== accountId
      || (isCash ? account.kind !== "cash" : account.kind !== "bank")
      || (!isCash && !isLegacy && (!bank || !account.accountType))
      || (isCash && Boolean(account.bankId))
      || !["DOP", "USD"].includes(account.currency)
      || ((isCash || isLegacy) && account.currency !== "DOP")
      || account.openingBalanceMinor < 0) return issue("account-invalid", "Cuenta con identificador, tipo, banco, moneda o saldo inicial inválido.", [`moneyAccounts/${accountId}`]);
    if (getMoneyAccountBalance(candidate, account.id) < 0 && !Object.values(candidate.balanceIssues).some(i => i.accountId === account.id)) return issue("account-negative", "El saldo de la cuenta sería negativo sin una incidencia registrada.", [`moneyAccounts/${accountId}`], { currency: account.currency, balanceMinor: getMoneyAccountBalance(candidate, account.id) });
    if (hasUnifiedSavingsAccounts(candidate)
      && account.id !== LEGACY_BANK_ACCOUNT_ID
      && getAccountReservedSavings(candidate, account.id) > getMoneyAccountBalance(candidate, account.id)
      && !Object.values(candidate.balanceIssues).some(i => i.accountId === account.id)) return issue("account-reserved", "Los ahorros reservados exceden el saldo de la cuenta sin incidencia registrada.", [`moneyAccounts/${accountId}`], { currency: account.currency, balanceMinor: getMoneyAccountBalance(candidate, account.id), reservedMinor: getAccountReservedSavings(candidate, account.id) });
  }
  for (const transaction of Object.values(candidate.moneyTransactions)) {
    const account = candidate.moneyAccounts[transaction.accountId];
    if (!account
      || transaction.currency !== account.currency
      || transaction.amountMinor <= 0
      || !["in", "out"].includes(transaction.direction)) return issue("money-transaction", "Movimiento de cuenta con cuenta inexistente, moneda distinta, importe no positivo o dirección inválida.", [`moneyTransactions/${transaction.id}`, `moneyAccounts/${transaction.accountId}`]);
  }
  for (const loan of Object.values(candidate.loans)) {
    if (!loan.name || loan.openingBalanceMinor < 0 || loan.annualInterestRate < 0 || getLoanBalance(candidate, loan.id) < 0
      || (loan.bankId && !candidate.banks[loan.bankId])) return issue("loan-invalid", "Préstamo inválido: nombre, saldo, interés o banco.", [`loans/${loan.id}`]);
  }
  for (const transaction of Object.values(candidate.loanTransactions)) {
    const loan = candidate.loans[transaction.loanId];
    if (!loan || transaction.balanceBeforeMinor < 0 || transaction.balanceAfterMinor < 0) return issue("loan-transaction", "Movimiento de préstamo sin préstamo válido o con saldo negativo.", [`loanTransactions/${transaction.id}`, `loans/${transaction.loanId}`]);
    if (transaction.type === "payment") {
      const principal = transaction.principalMinor || 0;
      const interest = transaction.interestMinor || 0;
      const charges = transaction.chargesMinor || 0;
      if (!transaction.linkedPaymentId || !candidate.payments[transaction.linkedPaymentId]
        || principal < 0 || interest < 0 || charges < 0
        || principal + interest + charges !== transaction.totalPaymentMinor
        || transaction.balanceAfterMinor !== Math.max(0, transaction.balanceBeforeMinor - principal)) return issue("loan-payment", "El pago del préstamo no cuadra con sus componentes, saldo o vínculo.", [`loanTransactions/${transaction.id}`]);
    } else if (!transaction.adjustmentMinor
      || transaction.balanceAfterMinor !== transaction.balanceBeforeMinor + transaction.adjustmentMinor) return issue("loan-adjustment", "El ajuste del préstamo no cuadra con sus saldos.", [`loanTransactions/${transaction.id}`]);
  }
  for (const fundId of Object.keys(candidate.savingsFunds)) {
    const fund = candidate.savingsFunds[fundId];
    const account = fund.moneyAccountId ? candidate.moneyAccounts[fund.moneyAccountId] : undefined;
    if (fund.moneyAccountId && (!account || account.currency !== fund.currency)) return issue("fund-account", "La cuenta del fondo no existe o tiene otra moneda.", [`savingsFunds/${fundId}`, `moneyAccounts/${fund.moneyAccountId}`]);
    const balance = getFundBalance(candidate, fundId);
    if (balance < 0 || getFundAllocated(candidate, fundId) > balance) return issue("fund-balance", "Saldo del fondo negativo o reservas superiores al saldo.", [`savingsFunds/${fundId}`], { currency: fund.currency, balanceMinor: balance, reservedMinor: getFundAllocated(candidate, fundId) });
  }
  for (const [reconciliationId, reconciliation] of Object.entries(candidate.savingsAccountReconciliations)) {
    if (reconciliation.id !== reconciliationId
      || reconciliation.status !== "completed"
      || !reconciliation.transactionDate
      || !reconciliation.createdAt) return issue("reconciliation-invalid", "Conciliación de ahorros con identificador, estado o fecha inválidos.", [`savingsAccountReconciliations/${reconciliationId}`]);
    for (const [accountId, entry] of Object.entries(reconciliation.accounts)) {
      if (entry.accountId !== accountId
        || !candidate.moneyAccounts[accountId]
        || entry.actualBalanceMinor < 0
        || entry.reservedSavingsMinor < 0
        || entry.availableUnreservedMinor !== entry.actualBalanceMinor - entry.reservedSavingsMinor
        || entry.availableUnreservedMinor < 0
        || entry.adjustmentMinor !== entry.actualBalanceMinor - entry.balanceBeforeMinor) return issue("reconciliation-entry", "Los importes o vínculos de la cuenta conciliada no cuadran.", [`savingsAccountReconciliations/${reconciliationId}`, `moneyAccounts/${accountId}`]);
    }
  }
  for (const transaction of Object.values(candidate.cardTransactions)) {
    if (transaction.affectsCurrentBalance !== undefined
      && typeof transaction.affectsCurrentBalance !== "boolean") return issue("card-affects-balance", "Indicador de saldo de tarjeta inválido.", [`cardTransactions/${transaction.id}`]);
    if (transaction.settlementAmountDopMinor !== undefined
      && (transaction.type !== "payment"
        || transaction.currency !== "USD"
        || transaction.amountMinor <= 0
        || transaction.settlementAmountDopMinor <= 0)) return issue("card-dop-settlement", "Liquidación en DOP inválida para un pago de tarjeta en USD.", [`cardTransactions/${transaction.id}`]);
    if (transaction.settlementAmountUsdMinor !== undefined && (transaction.type !== "payment" || transaction.currency !== "DOP" || transaction.amountMinor <= 0 || !Number.isSafeInteger(transaction.settlementAmountUsdMinor) || transaction.settlementAmountUsdMinor <= 0)) return issue("card-usd-settlement", "Liquidación en USD inválida para un pago de tarjeta en DOP.", [`cardTransactions/${transaction.id}`]);
    if (transaction.linkedPurchaseGoalId) {
      const goal = candidate.purchaseGoals[transaction.linkedPurchaseGoalId];
      if (!goal || goal.currency !== transaction.currency) return issue("card-purchase-goal", "La meta vinculada al cargo no existe o tiene otra moneda.", [`cardTransactions/${transaction.id}`, `purchaseGoals/${transaction.linkedPurchaseGoalId}`]);
    }
    if (transaction.moneyAccountId && !candidate.moneyAccounts[transaction.moneyAccountId]) return issue("card-account", "La cuenta vinculada al movimiento de tarjeta no existe.", [`cardTransactions/${transaction.id}`, `moneyAccounts/${transaction.moneyAccountId}`]);
  }
  for (const [cardId, card] of Object.entries(candidate.creditCards)) {
    if (card.bankId && !candidate.banks[card.bankId]) return issue("card-bank", "El banco de la tarjeta no existe.", [`creditCards/${cardId}`]);
    for (const currency of ["DOP", "USD"] as const) {
      const rawDebt = Object.values(candidate.cardTransactions).filter(t=>t.cardId===cardId && t.currency===currency && !t.reversedAt && t.affectsCurrentBalance!==false)
        .reduce((n,t)=>n+((t.type==="payment" || t.type==="credit")?-t.amountMinor:t.amountMinor), currency==="DOP"?card.openingCurrentDebtDopMinor:card.openingCurrentDebtUsdMinor);
      if (rawDebt < 0) return issue("card-overpayment", "Los pagos o créditos exceden la deuda de la tarjeta.", [`creditCards/${cardId}`], { currency, debtMinor: rawDebt });
    }
    if (getCardCurrentDebt(candidate, cardId, "DOP") < 0
      || getCardCurrentDebt(candidate, cardId, "USD") < 0) return issue("card-debt", "La deuda calculada de la tarjeta es negativa.", [`creditCards/${cardId}`]);
  }
  for (const income of Object.values(candidate.incomeOccurrences)) {
    const account = income.moneyAccountId ? candidate.moneyAccounts[income.moneyAccountId] : undefined;
    if (income.moneyAccountId && (!account || account.currency !== income.currency)) return issue("income-account", "La cuenta de ingreso no existe o tiene otra moneda.", [`incomeOccurrences/${income.id}`, `moneyAccounts/${income.moneyAccountId}`]);
  }
  for (const statement of Object.values(candidate.cardStatements)) {
    if (statement.minimumPaymentMinor !== undefined && statement.minimumPaymentMinor <= 0) return issue("statement-minimum", "El pago mínimo del estado de cuenta no es positivo.", [`cardStatements/${statement.id}`]);
  }
  for (const plan of Object.values(candidate.cardPaymentPlans)) {
    if (!/^\d{4}-\d{2}$/.test(plan.financialMonth)
      || (plan.quincena !== 1 && plan.quincena !== 2)
      || plan.plannedDopMinor < 0
      || plan.plannedUsdMinor < 0) return issue("card-plan", "Plan de pago de tarjeta con período o importe inválido.", [`cardPaymentPlans/${plan.id}`]);
  }
  for (const allocation of Object.values(candidate.savingsAllocations)) {
    if (!allocation.active || allocation.releasedAt || allocation.consumedAt) continue;
    const fund = candidate.savingsFunds[allocation.fundId];
    if (!fund || fund.currency !== allocation.currency) return issue("allocation-fund", "El fondo de la reserva no existe o tiene otra moneda.", [`savingsAllocations/${allocation.id}`, `savingsFunds/${allocation.fundId}`]);
    if (allocation.obligationType === "nonMonthly") {
      const obligation = candidate.nonMonthlyOccurrences[allocation.obligationId];
      if (!obligation || obligation.currency !== allocation.currency) return issue("allocation-obligation", "La obligación de la reserva no existe o tiene otra moneda.", [`savingsAllocations/${allocation.id}`, `nonMonthlyOccurrences/${allocation.obligationId}`]);
    } else if (allocation.obligationType === "cardStatement") {
      const statement = candidate.cardStatements[allocation.obligationId];
      if (!statement || statement.currency !== allocation.currency) return issue("allocation-statement", "El estado de cuenta de la reserva no existe o tiene otra moneda.", [`savingsAllocations/${allocation.id}`, `cardStatements/${allocation.obligationId}`]);
    } else {
      const goal = candidate.purchaseGoals[allocation.obligationId];
      if (!goal || goal.currency !== allocation.currency || goal.status === "discarded") return issue("allocation-goal", "La meta reservada no existe, tiene otra moneda o está descartada.", [`savingsAllocations/${allocation.id}`, `purchaseGoals/${allocation.obligationId}`]);
    }
  }
  for (const goal of Object.values(candidate.purchaseGoals)) {
    if (goal.estimatedAmountMinor <= 0) return issue("goal-amount", "La meta debe tener un importe estimado positivo.", [`purchaseGoals/${goal.id}`]);
    const reserved = getPurchaseGoalReserved(candidate, goal.id);
    if (reserved > goal.estimatedAmountMinor) return issue("goal-reserved", "Las reservas exceden el importe estimado de la meta.", [`purchaseGoals/${goal.id}`]);
    if (reserved > 0 && (goal.status === "scheduled"
      || goal.status === "discarded"
      || (goal.status === "purchased" && goal.purchaseMethod !== "creditCard"))) return issue("goal-status", "El estado o método de compra de la meta no admite reservas activas.", [`purchaseGoals/${goal.id}`]);
    if (goal.status === "scheduled" && (!goal.scheduledOccurrenceId || !candidate.nonMonthlyOccurrences[goal.scheduledOccurrenceId])) return issue("goal-scheduled", "La meta programada no tiene una obligación futura válida.", [`purchaseGoals/${goal.id}`]);
    if (goal.linkedCardTransactionId) {
      const transaction = candidate.cardTransactions[goal.linkedCardTransactionId];
      if (!transaction || transaction.linkedPurchaseGoalId !== goal.id || transaction.reversedAt) return issue("goal-card", "El cargo vinculado a la meta no existe, está revertido o tiene un vínculo distinto.", [`purchaseGoals/${goal.id}`, `cardTransactions/${goal.linkedCardTransactionId}`]);
    }
  }
  return null;
};

export const isFinanciallyConsistent = (candidate: FinancialData): boolean => findFinancialIntegrityIssue(candidate) === null;
