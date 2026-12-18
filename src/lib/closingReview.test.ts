import { describe, expect, it, vi } from "vitest";
import { applyFinancialUpdates, createEmptyFinancialData } from "./financialState";
import { buildClosingReconciliationUpdates } from "./cycleClosingReconciliation";
import { buildClosing, closingDifferences, closingNeedsReview, confirmClosingReview, reviewMeta } from "./financialReview";
import { prepareReviewedUpdates } from "./reviewedUpdates";
import { reconcileVersionedUpdates } from "./financialIntegrity";

const actor = "tester";
const meta = reviewMeta(actor);
const date = "2026-09-20";
const prompts = () => ({ warn: vi.fn(), confirm: vi.fn(() => true) });
function fixture() {
  const d = createEmptyFinancialData();
  d.banks.b = { id:"b", name:"Banco", active:true, ...meta };
  d.moneyAccounts.a = { id:"a", name:"Cuenta", kind:"bank", bankId:"b", accountType:"checking",
    currency:"DOP", openingDate:date, openingBalanceMinor:10000, active:true, ...meta };
  return d;
}
const debit = { "moneyTransactions/m": { id:"m", accountId:"a", currency:"DOP", type:"expense",
  direction:"out", transactionDate:date, amountMinor:11000, description:"Compra", ...meta } };
function closed() {
  const d = fixture();
  const c = buildClosing(d, "2026-09", 1, {"account:a":9000}, "", actor);
  const result = applyFinancialUpdates(d, buildClosingReconciliationUpdates(d,c,actor));
  return { d:result, c:result.cycleClosings[c.id] };
}

describe("closing review", () => {
  it("keeps a reconciled snapshot valid after reviewing a pending issue", () => {
    const d = fixture();
    d.balanceIssues.i = {id:"i",accountId:"a",date,currency:"DOP",status:"pending",description:"Revisar",
      beforeMinor:0,afterMinor:-1,differenceMinor:1,movementPaths:[],...meta};
    const c = buildClosing(d,"2026-09",1,{"account:a":10000},"",actor);
    const state = applyFinancialUpdates(d,buildClosingReconciliationUpdates(d,c,actor));
    const p = prompts();
    const patch = prepareReviewedUpdates(state,{"balanceIssues/i":{...d.balanceIssues.i,status:"reviewed",
      resolution:"Verificado",...reviewMeta(actor,d.balanceIssues.i)}},actor,p);
    expect(p.confirm).not.toHaveBeenCalled();
    expect(closingNeedsReview(applyFinancialUpdates(state,patch),state.cycleClosings[c.id])).toBe(false);
  });
  it("verifies matching balances without repeating the original adjustment", () => {
    const {d,c} = closed();
    d.moneyAccounts.a.name = "Nuevo nombre";
    expect(closingNeedsReview(d,c)).toBe(true);
    expect(closingDifferences(d,c)).toEqual([]);
    const patch = prepareReviewedUpdates(d,confirmClosingReview(d,c.id,actor),actor,prompts());
    expect(reconcileVersionedUpdates(d,patch).conflict).toBe(false);
    const next = applyFinancialUpdates(d,patch);
    expect(closingNeedsReview(next,next.cycleClosings[c.id])).toBe(false);
    expect(next.moneyTransactions).toEqual(d.moneyTransactions);
    expect(next.cycleClosings[c.id].balances).toEqual(c.balances);
    expect(Object.keys(next.changeAudits)).toHaveLength(1);
  });
  it("blocks confirmation even for a one-cent difference", () => {
    const {d,c} = closed();
    d.moneyAccounts.a.openingBalanceMinor++;
    expect(closingDifferences(d,c)).toHaveLength(1);
    expect(()=>confirmClosingReview(d,c.id,actor)).toThrow();
  });
  it("warns and permits cancellation of a bank overdraft without creating an issue", () => {
    const d = fixture();
    expect(()=>prepareReviewedUpdates(d,debit,actor,{warn:vi.fn(),confirm:()=>false})).toThrow();
    const p = prompts();
    const next = applyFinancialUpdates(d,prepareReviewedUpdates(d,debit,actor,p));
    expect(p.confirm).toHaveBeenCalledOnce();
    expect(next.balanceIssues).toEqual({});
    const c = buildClosing(next,"2026-09",1,{"account:a":-1000},"",actor);
    expect(()=>buildClosingReconciliationUpdates(next,c,actor)).not.toThrow();
  });
  it("retains an issue for an uncovered reserve", () => {
    const d = fixture();
    d.savingsFunds.f={id:"f",name:"Fondo",currency:"DOP",moneyAccountId:"a",active:true,...meta};
    d.savingsTransactions.s={id:"s",fundId:"f",type:"deposit",amountMinor:5000,currency:"DOP",transactionDate:date,...meta};
    const patch = prepareReviewedUpdates(d,{"moneyTransactions/m":{...debit["moneyTransactions/m"],amountMinor:6000}},actor,prompts());
    expect(Object.values(applyFinancialUpdates(d,patch).balanceIssues)[0].status).toBe("pending");
  });
  it("warns on excess card spending without a pending task", () => {
    const d = fixture();
    d.creditCards.c={id:"c",name:"Card",active:true,openingDate:date,openingCurrentDebtDopMinor:0,
      openingCurrentDebtUsdMinor:0,openingStatementDopMinor:0,openingStatementUsdMinor:0,cutDay:10,dueDay:25,creditLimitUsdMinor:500,...meta};
    const p = prompts();
    const patch = prepareReviewedUpdates(d,{"cardTransactions/t":{id:"t",cardId:"c",currency:"USD",type:"charge",
      amountMinor:501,transactionDate:date,description:"Compra",category:"Otros",...meta}},actor,p);
    expect(p.confirm).toHaveBeenCalledOnce();
    expect(applyFinancialUpdates(d,patch).balanceIssues).toEqual({});
  });
});
