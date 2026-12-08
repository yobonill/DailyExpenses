import { describe, expect, it } from "vitest";
import { createEmptyFinancialData } from "./financialState";
import { diagnosePendingOperation, pendingOperationRows } from "./pendingDiagnostics";
import { findFinancialIntegrityIssue, isFinanciallyConsistent } from "./financialIntegrity";
import type { FinancialPendingOperation } from "../models/finance";
const meta = { createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", createdBy: "u", updatedBy: "u", version: 1 };
const operation = (updates: Record<string, unknown>): FinancialPendingOperation => ({ id: "op", createdAt: meta.createdAt, status: "blocked", updates });
describe("pending operation diagnostics", () => {
  it("explains a global version conflict without claiming the expense itself changed", () => {
    const data = createEmptyFinancialData(); data.reviewControl = { ...meta, version: 5 };
    const op = operation({ reviewControl: { ...meta, version: 5 }, "managedExpenses/a": { name: "Supermercado", unitPriceCents: 250000, quantity: 1, currency: "DOP", occurredDate: "2026-12-07" } });
    const issue = diagnosePendingOperation(data, op);
    expect(issue).toMatchObject({ code: "review-version", paths: ["reviewControl"], values: { localVersion: 5, firebaseVersion: 5 } });
    const rows = pendingOperationRows(op, data, issue);
    expect(rows.find(r => r.path === "managedExpenses/a")?.label).toContain("Supermercado");
    expect(rows.find(r => r.path === "reviewControl")?.technical).toBe(true);
    expect(data.managedExpenses).toEqual({});
  });
  it("reports exact stale record and compares local vs remote", () => {
    const data = createEmptyFinancialData();
    data.banks.bank = { id: "bank", name: "Actual", active: true, ...meta, version: 2 };
    const op = operation({ "banks/bank": { ...data.banks.bank, name: "Local" } });
    const issue = diagnosePendingOperation(data, op);
    expect(issue).toMatchObject({ code: "record-version", paths: ["banks/bank"] });
    expect(pendingOperationRows(op, data, issue)[0]).toMatchObject({ local: { name: "Local" }, remote: { name: "Actual" } });
  });
  it("names both duplicate payments and identifies an existing failure", () => {
    const data = createEmptyFinancialData();
    data.payments.first = { id: "first", sourceType: "monthly", sourceId: "bill", amountMinor: 1000, currency: "DOP", paidDate: "2026-01-18", method: "cash", ...meta };
    data.payments.second = { ...data.payments.first, id: "second" };
    expect(isFinanciallyConsistent(data)).toBe(false);
    expect(findFinancialIntegrityIssue(data)).toMatchObject({ code: "duplicate-payment", paths: ["payments/second", "payments/first", "monthlyOccurrences/bill"] });
    expect(diagnosePendingOperation(data, operation({ lastBackupAt: meta.createdAt }))).toMatchObject({ existedBefore: true });
  });
  it("supports old blocked operations without a stored diagnostic, offline comparison and deletion", () => {
    const op = operation({ "managedExpenses/old": null });
    expect(pendingOperationRows(op, null)[0]).toMatchObject({ requested: true, local: null });
    expect(pendingOperationRows(op, null)[0].remote).toBeUndefined();
  });
  it("does not falsely mark a valid operation blocked", () => {
    const data = createEmptyFinancialData();
    expect(diagnosePendingOperation(data, operation({ "banks/bank": { id: "bank", name: "Banco", active: true, ...meta } }))).toBeNull();
    expect(isFinanciallyConsistent(data)).toBe(true);
  });
  it("identifies a closed-cycle record and date", () => {
    const data = createEmptyFinancialData();
    data.cycleClosings.close = { id: "close", financialMonth: "2026-09", quincena: 1, cutoff: "2026-09-29", revision: 1, status: "differences", balances: [], fingerprint: "before", notes: "", ...meta };
    const issue = diagnosePendingOperation(data, operation({ "managedExpenses/expense": { id: "expense", occurredDate: "2026-09-20" } }));
    expect(issue).toMatchObject({ code: "closed-history", paths: ["managedExpenses/expense"] });
    expect(issue?.message).toContain("2026-09-20");
  });
});
