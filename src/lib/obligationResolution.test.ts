import { describe, expect, it } from "vitest";
import { createEmptyFinancialData, applyFinancialUpdates } from "./financialState";
import { buildObligationResolutionUpdates, defaultResolutionRange, resolutionCandidates, searchResolutionCandidates, type ResolutionRequest } from "./obligationResolution";
import { isResolutionOnlyPatch } from "./obligationResolutionMetadata";
import { buildClosing, balancesAt, closingNeedsReview, reviewMeta } from "./financialReview";
import { prepareReviewedUpdates } from "./reviewedUpdates";
import { calculateReportTotals } from "./financialCalculations";
import { buildSpendingHistory, getSpendingTotals } from "./spendingHistory";
import { isFinanciallyConsistent } from "./financialIntegrity";
import type { Expense } from "../models/expense";
const actor = "test-user";
const meta = reviewMeta(actor);
const e: Expense = {id:"therapy",name:"Terapia brazos Andrés",category:"Salud",currency:"DOP",unitPriceCents:62400,quantity:1,occurredDate:"2026-08-20",occurredAt:"2026-08-20T12:00:00Z",status:"transferred",paymentMethod:"cash",moneyAccountId:"cash",createdAt:meta.createdAt,updatedAt:meta.updatedAt};
function fixture() {
  const d = createEmptyFinancialData();
  d.moneyAccounts.cash = {id:"cash",kind:"cash",name:"Efectivo",currency:"DOP",openingBalanceMinor:100000,openingDate:"2026-08-15",active:true,...meta};
  d.monthlyOccurrences.bill = {id:"bill",name:"Terapia brazos",category:"Salud",currency:"DOP",expectedAmountMinor:65000,dueDate:"2026-08-21",financialMonth:"2026-08",quincena:1,status:"upcoming",canPayWithCard:true,oneTime:true,...meta};
  return d;
}
function resolve(d:ReturnType<typeof fixture>,r:ResolutionRequest,expenses:Expense[]=[e]) {
  const patch = buildObligationResolutionUpdates(d,expenses,r,actor);
  expect(isResolutionOnlyPatch(d,patch)).toBe(true);
  const result = applyFinancialUpdates(d,prepareReviewedUpdates(d,patch,actor,{warn:()=>{},confirm:()=>true}));
  expect(isFinanciallyConsistent(result)).toBe(true);
  return result;
}
const link:ResolutionRequest = {sourceType:"monthly",sourceId:"bill",kind:"link",spendingSource:"expense",spendingId:e.id};
describe("Obligation resolution without additional monetary movements",()=>{
  it("ranks similar expenses and respects dates, currency and amount",()=>{
    const d=fixture(), item=d.monthlyOccurrences.bill;
    const candidates=resolutionCandidates(d,[e,{...e,id:"other",name:"Comida",category:"Comida",unitPriceCents:2000},{...e,id:"usd",currency:"USD"},{...e,id:"pending",status:"pending"}],item);
    const range=defaultResolutionRange(item.dueDate);
    expect(searchResolutionCandidates(candidates,item,range.from,range.to," ").map(c=>c.id)).toEqual([e.id,"other"]);
    expect(searchResolutionCandidates(candidates,item,"2026-08-21","2026-08-22","")).toHaveLength(0);
    expect(searchResolutionCandidates(candidates,item,"","","andres",62400).map(c=>c.id)).toEqual([e.id]);
  });
  it("links actual amount without duplicating spending or changing a valid closing; unlink preserves expense",()=>{
    let d=fixture(); const c=buildClosing(d,"2026-08",1,{"account:cash":100000},"",actor); d.cycleClosings[c.id]=c;
    const before=balancesAt(d,c.cutoff);
    d=resolve(d,link);
    expect(d.monthlyOccurrences.bill.actualAmountMinor).toBe(62400);
    expect(d.monthlyOccurrences.bill.status).toBe("paid");
    expect(balancesAt(d,c.cutoff)).toEqual(before);
    expect(closingNeedsReview(d,d.cycleClosings[c.id])).toBe(false);
    expect(calculateReportTotals(d,[e],["2026-08"],1,"DOP").spending).toBe(62400);
    expect(getSpendingTotals(buildSpendingHistory(d,[e])).total.DOP).toBe(62400);
    expect(resolutionCandidates(d,[e],d.monthlyOccurrences.bill)).toHaveLength(0);
    d=resolve(d,{sourceType:"monthly",sourceId:"bill",kind:"reopen"});
    expect(d.monthlyOccurrences.bill.status).toBe("upcoming");
    expect(getSpendingTotals(buildSpendingHistory(d,[e])).total.DOP).toBe(62400);
    expect(closingNeedsReview(d,d.cycleClosings[c.id])).toBe(false);
  });
  it("prevents a second obligation from using an already linked expense",()=>{
    const d=resolve(fixture(),link); d.monthlyOccurrences.second={...fixture().monthlyOccurrences.bill,id:"second"};
    expect(()=>buildObligationResolutionUpdates(d,[e],{...link,sourceId:"second"},actor)).toThrow();
  });
  it("records external payment without household spending",()=>{
    const d=resolve(fixture(),{sourceType:"monthly",sourceId:"bill",kind:"external",amountMinor:65000,date:"2026-08-21",notes:"Tercero"},[]);
    const totals=calculateReportTotals(d,[],["2026-08"],1,"DOP");
    expect(totals.monthlyPaid).toBe(65000); expect(totals.spending).toBe(0); expect(getSpendingTotals(buildSpendingHistory(d,[])).total.DOP).toBe(0);
  });
  it("cancels and reopens an individual occurrence without a payment",()=>{
    let d=resolve(fixture(),{sourceType:"monthly",sourceId:"bill",kind:"cancel",reason:"No aplica"});
    expect(d.monthlyOccurrences.bill.status).toBe("cancelled"); expect(Object.keys(d.payments)).toHaveLength(0);
    d=resolve(d,{sourceType:"monthly",sourceId:"bill",kind:"reopen"}); expect(d.monthlyOccurrences.bill.status).toBe("upcoming");
  });
  it("keeps the other non-monthly sessions and the recurrence active",()=>{
    const d=fixture();
    d.nonMonthlyExpenses.plan={id:"plan",name:"Terapia",category:"Salud",currency:"DOP",estimatedAmountMinor:62400,nextDueDate:"2026-08-20",recurrenceKind:"days",recurrenceInterval:1,recurrenceEndDate:"2026-08-21",warningMonths:1,active:true,canPayWithCard:true,...meta};
    const first={id:"plan_2026-08-20",planId:"plan",name:"Terapia",category:"Salud",currency:"DOP" as const,expectedAmountMinor:62400,dueDate:"2026-08-20",status:"upcoming" as const,canPayWithCard:true,...meta};
    d.nonMonthlyOccurrences[first.id]=first;
    d.nonMonthlyOccurrences["plan_2026-08-21"]={...first,id:"plan_2026-08-21",dueDate:"2026-08-21"};
    const next=resolve(d,{sourceType:"nonMonthly",sourceId:first.id,kind:"link",spendingSource:"expense",spendingId:e.id});
    expect(next.nonMonthlyExpenses.plan.active).toBe(true);
    expect(next.nonMonthlyOccurrences["plan_2026-08-21"].status).toBe("upcoming");
    expect(calculateReportTotals(next,[e],["2026-08"],1,"DOP").spending).toBe(62400);
  });
});
