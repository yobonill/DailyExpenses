import type { SyncState } from "./expense";

export type Currency = "DOP" | "USD";
export type FinancialStatus = "upcoming" | "paid" | "cancelled";
export type RecurrenceKind = "once" | "monthly" | "months" | "years";
export type PaymentMethod = "cash" | "bankTransfer" | "debitCard" | "creditCard";
export type MoneyAccountId = string;
export type BankAccountType = "checking" | "savings" | "payroll" | "digital" | "other";
export type MoneyMovementDirection = "in" | "out";
export type HistoricalPaymentSource = "unknown" | "creditCardOpeningBalance" | "cashOrBankBeforeTracking";
export type PurchaseGoalPriority = "low" | "medium" | "high";
export type PurchaseGoalStatus = "active" | "scheduled" | "purchased" | "discarded";

export interface RecordMetadata {
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
  version: number;
  archivedAt?: string;
}

export interface DueDateRule {
  kind: "day" | "lastDay";
  day?: number;
}

export interface MonthlyExpenseTemplate extends RecordMetadata {
  id: string;
  name: string;
  category?: string;
  estimatedAmountMinor: number;
  currency: Currency;
  dueRule: DueDateRule;
  plannedQuincena?: 1 | 2;
  variableAmount: boolean;
  canPayWithCard: boolean;
  active: boolean;
  notes?: string;
  excelRowLabel?: string;
  loanId?: string;
}

export interface MonthlyExpenseOccurrence extends RecordMetadata {
  id: string;
  templateId?: string;
  name: string;
  category?: string;
  expectedAmountMinor: number;
  actualAmountMinor?: number;
  currency: Currency;
  dueDate: string;
  financialMonth: string;
  quincena: 1 | 2;
  status: FinancialStatus;
  paymentId?: string;
  canPayWithCard: boolean;
  oneTime: boolean;
  notes?: string;
  excelRowLabel?: string;
  cancelledAt?: string;
  cancelledReason?: string;
  reconciledAt?: string;
  loanId?: string;
  /** Original schedule retained when only this occurrence is postponed. */
  originalDueDate?: string;
  originalFinancialMonth?: string;
  originalQuincena?: 1 | 2;
  postponedAt?: string;
}

export interface Payment extends RecordMetadata {
  id: string;
  sourceType: "monthly" | "nonMonthly";
  sourceId: string;
  amountMinor: number;
  currency: Currency;
  paidDate: string;
  method: PaymentMethod;
  cardId?: string;
  cardTransactionId?: string;
  savingsTransactionIds?: string[];
  moneyAccountId?: MoneyAccountId;
  moneyTransactionId?: string;
  feeMoneyTransactionId?: string;
  transferFeeMinor?: number;
  settlementAmountDopMinor?: number;
  loanId?: string;
  loanTransactionId?: string;
  /** A historical payment documents a settled bill without changing current cash, savings or card debt. */
  historical?: boolean;
  historicalSource?: HistoricalPaymentSource;
  /** Non-monetary completion; the original spending record remains authoritative. */
  obligationResolution?: "linked" | "external";
  linkedSpendingSource?: "expense" | "cardTransaction";
  linkedSpendingId?: string;
  /** Reporting-only method confirmed for a historical payment. It never creates ledger movements. */
  reportingMethod?: PaymentMethod;
  /** Reporting-only account/card references used to explain a historical payment. */
  reportingMoneyAccountId?: MoneyAccountId;
  reportingCardId?: string;
  reportingClassifiedAt?: string;
  reportingExactDate?: string;
  notes?: string;
  reversedAt?: string;
}

export interface IncomeTemplate extends RecordMetadata {
  id: string;
  name: string;
  incomeType: "salary" | "recurringOther";
  expectedAmountMinor: number;
  currency: Currency;
  dueRule: DueDateRule;
  active: boolean;
  notes?: string;
  excelRowLabel?: string;
  exportExpectedWhenPending: boolean;
  /** Earliest date that may be generated after reactivating a previously inactive source. */
  generationStartDate?: string;
  reconciledAt?: string;
}

export interface IncomeOccurrence extends RecordMetadata {
  id: string;
  templateId?: string;
  name: string;
  incomeType: "salary" | "recurringOther" | "oneTime";
  expectedAmountMinor: number;
  actualAmountMinor?: number;
  currency: Currency;
  expectedDate: string;
  receivedDate?: string;
  financialMonth: string;
  quincena: 1 | 2;
  status: "expected" | "received" | "cancelled";
  oneTime: boolean;
  notes?: string;
  excelRowLabel?: string;
  exportExpectedWhenPending: boolean;
  moneyAccountId?: MoneyAccountId;
  moneyTransactionId?: string;
  reconciledAt?: string;
}

export interface Bank extends RecordMetadata {
  id: string;
  name: string;
  active: boolean;
  notes?: string;
}

export type NonMonthlyRecurrenceKind = "once" | "days" | "weeks" | "weekdays" | "months" | "years";

export interface NonMonthlyExpense extends RecordMetadata {
  id: string;
  name: string;
  category?: string;
  estimatedAmountMinor: number;
  currency: Currency;
  nextDueDate: string;
  recurrenceKind: NonMonthlyRecurrenceKind;
  recurrenceInterval: number;
  /** Weekdays using JavaScript day numbers: 0=Sunday ... 6=Saturday. */
  recurrenceWeekdays?: number[];
  /** Inclusive last date for a bounded recurrence. */
  recurrenceEndDate?: string;
  warningMonths: number;
  canPayWithCard: boolean;
  active: boolean;
  notes?: string;
  sourcePurchaseGoalId?: string;
  loanId?: string;
}

export interface NonMonthlyOccurrence extends RecordMetadata {
  id: string;
  planId: string;
  name: string;
  category?: string;
  expectedAmountMinor: number;
  actualAmountMinor?: number;
  currency: Currency;
  dueDate: string;
  status: FinancialStatus;
  paymentId?: string;
  canPayWithCard: boolean;
  notes?: string;
  sourcePurchaseGoalId?: string;
  completedAt?: string;
  cancelledAt?: string;
  cancelledReason?: string;
  loanId?: string;
  /** Original date retained when only this occurrence is postponed. */
  originalDueDate?: string;
  postponedAt?: string;
}

export interface MoneyAccount extends RecordMetadata {
  id: MoneyAccountId;
  kind: "bank" | "cash";
  name: string;
  currency: Currency;
  bankId?: string;
  accountType?: BankAccountType;
  lastFour?: string;
  openingBalanceMinor: number;
  openingDate: string;
  active: boolean;
  notes?: string;
}

export interface MoneyTransaction extends RecordMetadata {
  id: string;
  accountId: MoneyAccountId;
  direction: MoneyMovementDirection;
  type: "income" | "payment" | "expense" | "cardPayment" | "loanPayment" | "transfer" | "fee" | "adjustment";
  amountMinor: number;
  currency: Currency;
  transactionDate: string;
  description: string;
  linkedIncomeOccurrenceId?: string;
  linkedPaymentId?: string;
  linkedCardTransactionId?: string;
  linkedLoanTransactionId?: string;
  linkedDailyExpenseId?: string;
  /** Cycle closing that created this reconciliation-only balance adjustment. */
  closingReconciliationId?: string;
  transferId?: string;
  notes?: string;
  reversedAt?: string;
}

export interface Loan extends RecordMetadata {
  id: string;
  name: string;
  lender?: string;
  bankId?: string;
  currency: Currency;
  openingBalanceMinor: number;
  openingDate: string;
  annualInterestRate: number;
  active: boolean;
  notes?: string;
}

export interface LoanTransaction extends RecordMetadata {
  id: string;
  loanId: string;
  type: "payment" | "adjustment";
  transactionDate: string;
  totalPaymentMinor?: number;
  principalMinor?: number;
  interestMinor?: number;
  chargesMinor?: number;
  adjustmentMinor?: number;
  balanceBeforeMinor: number;
  balanceAfterMinor: number;
  linkedPaymentId?: string;
  notes?: string;
  reversedAt?: string;
}

export interface SavingsFund extends RecordMetadata {
  id: string;
  name: string;
  currency: Currency;
  targetAmountMinor?: number;
  targetDate?: string;
  active: boolean;
  /** Physical account where this reserved money is held. Informational only. */
  moneyAccountId?: MoneyAccountId;
  notes?: string;
}

export interface SavingsTransaction extends RecordMetadata {
  id: string;
  fundId: string;
  type: "deposit" | "withdrawal" | "correction" | "transferIn" | "transferOut";
  amountMinor: number;
  currency: Currency;
  transactionDate: string;
  transferId?: string;
  linkedPaymentId?: string;
  linkedCardTransactionId?: string;
  notes?: string;
  reversedAt?: string;
}

export interface SavingsAllocation extends RecordMetadata {
  id: string;
  fundId: string;
  obligationType: "nonMonthly" | "cardStatement" | "purchaseGoal";
  obligationId: string;
  amountMinor: number;
  currency: Currency;
  active: boolean;
  releasedAt?: string;
  consumedAt?: string;
  linkedCardTransactionId?: string;
}

export interface PurchaseGoal extends RecordMetadata {
  id: string;
  name: string;
  estimatedAmountMinor: number;
  currency: Currency;
  priority: PurchaseGoalPriority;
  category?: string;
  notes?: string;
  status: PurchaseGoalStatus;
  scheduledPlanId?: string;
  scheduledOccurrenceId?: string;
  actualAmountMinor?: number;
  actualPaymentDopMinor?: number;
  purchaseMethod?: PaymentMethod;
  linkedDailyExpenseId?: string;
  linkedCardTransactionId?: string;
  purchasedAt?: string;
  discardedAt?: string;
}

export interface CreditCard extends RecordMetadata {
  id: string;
  name: string;
  bank?: string;
  bankId?: string;
  lastFour?: string;
  cutDay: number;
  dueDay: number;
  active: boolean;
  openingCurrentDebtDopMinor: number;
  openingCurrentDebtUsdMinor: number;
  openingStatementDopMinor: number;
  openingStatementUsdMinor: number;
  creditLimitDopMinor?: number;
  creditLimitUsdMinor?: number;
  openingDate: string;
  notes?: string;
}

export interface CardTransaction extends RecordMetadata {
  id: string;
  cardId: string;
  currency: Currency;
  type: "charge" | "payment" | "credit" | "adjustment";
  amountMinor: number;
  /** False when a historical movement is already reflected in the opening current debt snapshot. */
  affectsCurrentBalance?: boolean;
  /**
   * Actual DOP amount withdrawn when a USD card balance is paid.
   * The USD amount remains authoritative for reducing the card debt.
   */
  settlementAmountDopMinor?: number;
  /** Actual USD debited when paying a DOP card balance. */
  settlementAmountUsdMinor?: number;
  transactionDate: string;
  description: string;
  category?: string;
  linkedPaymentId?: string;
  linkedExpenseId?: string;
  linkedDailyExpenseId?: string;
  linkedPurchaseGoalId?: string;
  moneyAccountId?: MoneyAccountId;
  moneyTransactionIds?: string[];
  paymentMethod?: Exclude<PaymentMethod, "creditCard">;
  transferFeeMinor?: number;
  /** Cycle closing that created this reconciliation-only debt adjustment. */
  closingReconciliationId?: string;
  notes?: string;
  reversedAt?: string;
}

export interface CardStatement extends RecordMetadata {
  id: string;
  cardId: string;
  currency: Currency;
  cycleStartDate: string;
  cutDate: string;
  dueDate: string;
  statementAmountMinor: number;
  /** Exact minimum payment printed by the bank on this statement. */
  minimumPaymentMinor?: number;
  status: "open" | "paid" | "corrected";
  correctedAmountMinor?: number;
}

/**
 * Total card payment the user intends to make during one quincena.
 * The app has one working card; DOP and USD debt remain separate ledgers.
 */
export interface CardPaymentPlan extends RecordMetadata {
  id: string;
  financialMonth: string;
  quincena: 1 | 2;
  plannedDopMinor: number;
  plannedUsdMinor: number;
}

export interface AppSettings {
  dueSoonDaysMonthly: number;
  dueSoonDaysCards: number;
  nonMonthlyWarningMonths: number;
  /** Informational rate used only to estimate USD commitments in DOP projections. */
  estimatedUsdToDopRate: number;
  /** Default optional bank-transfer commission percentage. */
  transferFeeRatePercent: number;
  /** DOP cash/bank accounts whose unreserved balance is shown on the Dashboard. */
  dashboardMoneyAccountIds?: MoneyAccountId[];
  /** First date from which normal movements are expected to affect live balances. */
  trackingStartDate?: string;
  reconciliationCompletedAt?: string;
  updatedAt: string;
  updatedBy: string;
}

export interface SavingsAccountReconciliationEntry {
  accountId: MoneyAccountId;
  currency: Currency;
  balanceBeforeMinor: number;
  actualBalanceMinor: number;
  reservedSavingsMinor: number;
  availableUnreservedMinor: number;
  adjustmentMinor: number;
  moneyTransactionId?: string;
}

export interface SavingsAccountReconciliation extends RecordMetadata {
  id: string;
  status: "completed";
  transactionDate: string;
  baselineBackupAt?: string;
  accounts: Record<MoneyAccountId, SavingsAccountReconciliationEntry>;
}

export interface FinancialData {
  schemaVersion: 1;
  monthlyTemplates: Record<string, MonthlyExpenseTemplate>;
  monthlyOccurrences: Record<string, MonthlyExpenseOccurrence>;
  payments: Record<string, Payment>;
  incomeTemplates: Record<string, IncomeTemplate>;
  incomeOccurrences: Record<string, IncomeOccurrence>;
  nonMonthlyExpenses: Record<string, NonMonthlyExpense>;
  nonMonthlyOccurrences: Record<string, NonMonthlyOccurrence>;
  purchaseGoals: Record<string, PurchaseGoal>;
  savingsFunds: Record<string, SavingsFund>;
  savingsTransactions: Record<string, SavingsTransaction>;
  savingsAllocations: Record<string, SavingsAllocation>;
  creditCards: Record<string, CreditCard>;
  cardTransactions: Record<string, CardTransaction>;
  cardStatements: Record<string, CardStatement>;
  cardPaymentPlans: Record<string, CardPaymentPlan>;
  banks: Record<string, Bank>;
  moneyAccounts: Record<string, MoneyAccount>;
  moneyTransactions: Record<string, MoneyTransaction>;
  loans: Record<string, Loan>;
  loanTransactions: Record<string, LoanTransaction>;
  savingsAccountReconciliations: Record<string, SavingsAccountReconciliation>;
  balanceIssues: Record<string, import("./review").BalanceIssue>;
  cycleClosings: Record<string, import("./review").CycleClosing>;
  changeAudits: Record<string, import("./review").ChangeAudit>;
  managedExpenses: Record<string, import("./review").ManagedExpense>;
  reviewControl?: RecordMetadata;
  settings: AppSettings;
  lastBackupAt?: string;
}

export interface FinancialConflictDiagnostic {
  code: string;
  message: string;
  paths: string[];
  values?: Record<string, string | number | boolean>;
  existedBefore?: boolean;
}

export interface FinancialPendingOperation {
  id: string;
  createdAt: string;
  updates: Record<string, unknown>;
  replaceRoot?: FinancialData;
  status?: "pending" | "blocked";
  blockedAt?: string;
  lastError?: string;
  diagnostic?: FinancialConflictDiagnostic;
}

export interface LocalFinancialState {
  data: FinancialData;
  pendingOperations: FinancialPendingOperation[];
}

export interface UseFinancialDataResult {
  data: FinancialData;
  ready: boolean;
  writable: boolean;
  busy: boolean;
  syncState: SyncState;
  syncMessage: string;
  pendingCount: number;
  blockedCount: number;
  pendingOperations: FinancialPendingOperation[];
  confirmedData: FinancialData | null;
  retryPendingOperation: (id: string) => Promise<void>;
  discardPendingOperation: (id: string) => Promise<void>;
  canDiscardPendingChanges: boolean;
  commitUpdates: (updates: Record<string, unknown>) => Promise<void>;
  replaceData: (data: FinancialData) => Promise<void>;
  retrySync: () => Promise<void>;
  discardPendingChanges: () => Promise<number>;
  resetLocalDevice: () => Promise<number>;
  compactSharedHistory: () => Promise<void>;
}
