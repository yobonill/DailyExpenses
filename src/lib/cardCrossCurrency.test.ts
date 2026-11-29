import { describe, expect, it } from "vitest";
import { createFinanceActions } from "../hooks/useFinanceActions";
import { createEmptyFinancialData, applyFinancialUpdates } from "./financialState";
import { reviewMeta } from "./financialReview";
import { getCardCurrentDebt, calculateReportTotals, getUsdPaymentEffectiveRate } from "./financialCalculations";
import { getMoneyAccountBalance } from "./moneyLedger";
import { isFinanciallyConsistent } from "./financialIntegrity";
import { buildHistoryUpdates, historyInput } from "./accountHistory";
import type { AppUserDefinition } from "../config/appUsers";
import type { Currency } from "../models/finance";
const user = {uid:"test"} as AppUserDefinition;
const meta = reviewMeta(user.uid);
function fixture() {
  const d = createEmptyFinancialData();
  d.banks.b = {id:"b",name:"Bank",active:true,...meta};
  for (const currency of ["DOP","USD"] as const) d.moneyAccounts[currency] = {id:currency,kind:"bank",bankId:"b",accountType:"checking",name:currency,currency,openingBalanceMinor:1000000,openingDate:"2026-08-15",active:true,...meta};
  d.creditCards.c = {id:"c",name:"Card",active:true,openingDate:"2026-08-15",openingCurrentDebtDopMinor:900000,openingCurrentDebtUsdMinor:50000,openingStatementDopMinor:900000,openingStatementUsdMinor:50000,cutDay:10,dueDay:25,...meta};
  return d;
}
describe("cross-currency card payments", () => {
  it.each([["USD","DOP",625000,10000],["DOP","USD",10000,625000],["USD","USD",10000,10000],["DOP","DOP",10000,10000]] as [Currency,Currency,number,number][])("debits %s and pays %s", async (source,debt,paid,debited) => {
    let d=fixture(); const before=getCardCurrentDebt(d,"c",debt);
    const actions=()=>createFinanceActions({data:d,user,commitUpdates:async patch=>{d=applyFinancialUpdates(d,patch);}});
    if(source!==debt) await expect(actions().addCardTransaction("c",debt,"payment",paid,"2026-09-20","Pago",undefined,undefined,true,source)).rejects.toThrow();
    await actions().addCardTransaction("c",debt,"payment",paid,"2026-09-20","Pago",undefined,source!==debt?debited:undefined,true,source,"bankTransfer",100);
    const tx=Object.values(d.cardTransactions)[0];
    expect(getCardCurrentDebt(d,"c",debt)).toBe(before-paid);
    expect(getMoneyAccountBalance(d,source)).toBe(1000000-debited-100);
    expect(getMoneyAccountBalance(d,source==="USD"?"DOP":"USD")).toBe(1000000);
    expect(isFinanciallyConsistent(d)).toBe(true);
    const report=calculateReportTotals(d,[],["2026-09"],"all",source);
    expect(report.cardPaymentCashOutflow).toBe(debited);
    expect(report.spending).toBe(100);
    expect(report.cashFlow).toBe(-debited-100);
    if(source!==debt) expect(getUsdPaymentEffectiveRate(tx)).toBe(62.5);
    const scope={kind:"card" as const,id:"c"}; const target={source:"cardTransaction" as const,sourceId:tx.id};
    const form=historyInput(d,[],scope,target);
    expect(form.settlementMinor).toBe(source!==debt?debited:0);
    d=applyFinancialUpdates(d,await buildHistoryUpdates(d,[],user,scope,{...form,feeMinor:200},target));
    expect(getMoneyAccountBalance(d,source)).toBe(1000000-debited-200);
    expect(getCardCurrentDebt(d,"c",debt)).toBe(before-paid);
    const fresh=Object.values(d.cardTransactions).find(t=>!t.reversedAt)!;
    await actions().reverseCardTransaction(fresh.id);
    expect(getMoneyAccountBalance(d,source)).toBe(1000000);
    expect(getCardCurrentDebt(d,"c",debt)).toBe(before);
    expect(isFinanciallyConsistent(d)).toBe(true);
  });
});
