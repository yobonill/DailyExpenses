import { prepareReviewedUpdates } from "./reviewedUpdates";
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

describe("card credit balances", () => {
  function setup(openingUsd: number) {
    let data = fixture();
    data.creditCards.c.openingCurrentDebtUsdMinor = openingUsd;
    const actions = () => createFinanceActions({
      data, user, commitUpdates: async patch => {
        const reviewed = prepareReviewedUpdates(data, patch, user.uid, {
          warn: message => { throw new Error(message); }, confirm: () => true,
        });
        data = applyFinancialUpdates(data, reviewed);
      },
    });
    return { actions, read: () => data };
  }

  it("keeps the full DOP debit and fee, then uses credit on USD purchases", async () => {
    const { actions, read } = setup(15026);
    await actions().addCardTransaction("c", "USD", "payment", 15054, "2026-09-20", "Pago", undefined, 932595, true, "DOP", "bankTransfer", 1865);
    expect(getMoneyAccountBalance(read(), "DOP")).toBe(65540);
    expect(getCardCurrentDebt(read(), "c", "USD")).toBe(-28);
    expect(getCardCurrentDebt(read(), "c", "DOP")).toBe(900000);
    expect(calculateReportTotals(read(), [], ["2026-09"], "all", "DOP").cashFlow).toBe(-934460);
    for (const [amount, balance] of [[10, -18], [100, 82]]) {
      await actions().addCardTransaction("c", "USD", "charge", amount, "2026-09-21", "Compra", undefined, undefined, true, undefined, "bankTransfer", 0, "Otros");
      expect(getCardCurrentDebt(read(), "c", "USD")).toBe(balance);
    }
  });

  it("accepts zero-debt payments and cashback, keeps other cards separate and reverses the payment", async () => {
    const { actions, read } = setup(0);
    read().creditCards.other = { ...read().creditCards.c, id: "other", openingCurrentDebtUsdMinor: 500 };
    await actions().addCardTransaction("c", "USD", "payment", 100, "2026-09-20", "Pago", undefined, undefined, true, "USD");
    const payment = Object.values(read().cardTransactions)[0];
    await actions().addCardTransaction("c", "USD", "credit", 25, "2026-09-21", "Cashback");
    const report = calculateReportTotals(read(), [], ["2026-09"], "all", "USD");
    expect(report.endingCardCredit).toBe(125);
    expect(report.endingCardDebt).toBe(500);
    expect(getMoneyAccountBalance(read(), "USD")).toBe(999900);
    await actions().reverseCardTransaction(payment.id);
    expect(getCardCurrentDebt(read(), "c", "USD")).toBe(-25);
    expect(getMoneyAccountBalance(read(), "USD")).toBe(1000000);
  });
});
