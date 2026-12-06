import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { compactClosing, compactStoredFingerprints, digestClosingSnapshot, sha256 } from "./closingDigest";
import { createEmptyFinancialData, normalizeFinancialData, migratePendingFinancialOperation } from "./financialState";
import { closingFingerprint, closingNeedsReview } from "./financialReview";
import type { CycleClosing } from "../models/review";

describe("closing fingerprint recovery", () => {
  it("matches SHA-256 for empty, Unicode and multi-block strings", () => {
    for (const text of ["", "abc", "café 😀", "a".repeat(1_000_000)]) {
      expect(sha256(text)).toBe(createHash("sha256").update(text, "utf8").digest("hex"));
    }
  });
  it("compacts the original signature, never the current data", () => {
    const snapshot = '{"historical":true}';
    const closing = { fingerprint: snapshot, fingerprintVersion: 1, balances: [{ reportedMinor: 100 }], status: "reconciled", revision: 2 };
    const compacted = compactClosing(closing);
    expect(compacted).toEqual({ ...closing, fingerprint: digestClosingSnapshot(snapshot) });
    expect(compactClosing(compacted)).toBe(compacted);
  });
  it("retains old valid and stale states", () => {
    const data = createEmptyFinancialData();
    // Canonical v1/v2 are identical for the empty snapshot.
    const groups = ["balanceIssues", "cardTransactions", "creditCards", "incomeOccurrences", "loans", "loanTransactions", "managedExpenses", "moneyAccounts", "moneyTransactions", "monthlyOccurrences", "nonMonthlyOccurrences", "payments", "savingsFunds", "savingsTransactions"].sort((a,b) => a.localeCompare(b));
    const legacy = JSON.stringify(Object.fromEntries(groups.map(group => [group, []])));
    for (const fingerprintVersion of [1, 2]) {
      const valid = { cutoff: "2026-01-29", fingerprintVersion, fingerprint: legacy } as CycleClosing;
      const stale = { ...valid, fingerprint: '{"old":true}' };
      expect(closingFingerprint(data, valid.cutoff)).toBe(digestClosingSnapshot(legacy));
      expect(closingNeedsReview(data, valid)).toBe(false);
      expect(closingNeedsReview(data, compactClosing(valid))).toBe(false);
      expect(closingNeedsReview(data, stale)).toBe(true);
      expect(closingNeedsReview(data, compactClosing(stale))).toBe(true);
    }
  });
  it("changes only fingerprint fields, including audit entries", () => {
    const closing = { fingerprint: '{"snapshot":[]}', status: "reconciled", version: 3 };
    const raw = { cycleClosings: { a: closing }, changeAudits: { audit: { before: [{ path: "cycleClosings/a", value: closing }], after: [{ path: "payments/p", value: { amountMinor: 42 } }] } }, futureCollection: { untouched: true } };
    const result = compactStoredFingerprints(raw);
    expect(result.cycleClosings.a).toEqual(compactClosing(closing));
    expect(result.changeAudits.audit.before[0].value).toEqual(compactClosing(closing));
    expect(result.changeAudits.audit.after).toBe(raw.changeAudits.audit.after);
    expect(result.futureCollection).toBe(raw.futureCollection);
    expect(compactStoredFingerprints(result)).toBe(result);
  });
  it("normalizes backups and legacy queued signatures", () => {
    const closing = { fingerprint: '{"old":[]}' };
    const data = normalizeFinancialData({ cycleClosings: { a: closing } });
    expect(data.cycleClosings.a.fingerprint).toBe(digestClosingSnapshot(closing.fingerprint));
    const migrated = migratePendingFinancialOperation({ id: "op", createdAt: "2026-12-05", updates: { "cycleClosings/a": closing } });
    expect(migrated.updates["cycleClosings/a"]).toEqual(compactClosing(closing));
  });
});
