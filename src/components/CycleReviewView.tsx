import { BalanceIssuePanel } from "./BalanceIssuePanel";
import { useState } from "react";
import type { FinancialData } from "../models/finance";
import type { CycleClosing } from "../models/review";
import { balancesAt, buildClosing, closingDifferences, closingHasPendingIssues, confirmClosingReview, closingNeedsReview, reviewMeta } from "../lib/financialReview";
import { formatMonthTitle, getMonthKey, getQuincena, getQuincenaRange, toLocalDateKey } from "../lib/date";
import { CardBalance } from "./finance/CardBalance";
import { minorToInput, formatLedgerBalance, formatCurrency, parseMoneyToCents } from "../lib/money";
import { createId } from "../lib/id";
import { MoneyField } from "./finance/Shared";
import { getLoanBalance } from "../lib/loanLedger";
import { auditEntries, findAuditValue, isAuditedFinancialPath } from "../lib/changeAudit";
import {
  buildClosingReconciliationUpdates,
  pendingClosingReconciliations,
  previewClosingReconciliation,
  type ClosingReconciliationPreview,
} from "../lib/cycleClosingReconciliation";

const statusNames = { reconciled: "Cerrada y conciliada", differences: "Cerrada con diferencias", incomplete: "Cerrada incompleta" };

const closingStatusLabel = (data: FinancialData, closing: CycleClosing): string => {
  if (closing.reconciledAt && closing.status !== "incomplete") {
    return closingHasPendingIssues(data, closing) ? "Saldos conciliados · incidencias pendientes" : statusNames.reconciled;
  }
  if (closing.reconciledAt && closing.status === "incomplete") return "Cerrada incompleta · saldos confirmados conciliados";
  return statusNames[closing.status];
};

const reconciliationText = (preview: ClosingReconciliationPreview): string => {
  if (!preview.adjustments.length) return "Los saldos confirmados ya coinciden con el cálculo.";
  return preview.adjustments
    .map((line) => `${line.name}: ${formatLedgerBalance(line, line.calculatedMinor)} → ${formatLedgerBalance(line, line.reportedMinor)} (${line.deltaMinor > 0 ? "+" : ""}${formatCurrency(line.deltaMinor, line.currency)})`)
    .join("\n");
};

export function CycleReviewView({data, actor, synced, syncMessage, pendingCount = 0, blockedCount = 0, onRetrySync, onCommit}: {data: FinancialData; actor: string; synced: boolean; syncMessage?: string; pendingCount?: number; blockedCount?: number; onRetrySync?:()=>Promise<void>; onCommit:(patch:Record<string,unknown>)=>Promise<void>}) {
  const today = toLocalDateKey();
  const [month,setMonth] = useState(getMonthKey(today));
  const [quincena,setQuincena] = useState<1|2>(getQuincena(today));
  const [reports,setReports] = useState<Record<string,string>>({});
  const [notes,setNotes] = useState("");
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [adjusting,setAdjusting] = useState<string|null>(null);
  const cutoff = getQuincenaRange(month,quincena).endDateKey;
  const balances = balancesAt(data,cutoff);
  const closings = Object.values(data.cycleClosings).filter(c=>c.financialMonth===month && c.quincena===quincena).sort((a,b)=>b.revision-a.revision);
  const latest = closings[0];
  const stale = latest && closingNeedsReview(data, latest);
  const differences = stale ? closingDifferences(data, latest) : [];
  const verify = async () => {
    if (!synced || busy || !latest) return;
    setError("");
    setBusy(true);
    try {
      const patch = confirmClosingReview(data, latest.id, actor);
      if (window.confirm("¿Confirmas que revisaste los cambios al " + cutoff + "? Los saldos coinciden. Se conservarán todos los movimientos y ajustes.")) {
        await onCommit(patch);
      }
    } catch (e) { setError(e instanceof Error ? e.message : "No se pudo verificar el cierre."); }
    finally { setBusy(false); }
  };
  const legacyPendingClosings = pendingClosingReconciliations(data);
  const changePeriod = (m:string,q:1|2) => {setMonth(m);setQuincena(q);setReports({});setError("");};

  const reconcileExistingClosing = async (closing: CycleClosing) => {
    setError(""); setBusy(true);
    try {
      if (!synced) throw new Error("Espera a que la aplicación termine de sincronizar antes de reconciliar un cierre anterior.");
      const preview = previewClosingReconciliation(data, closing);
      if (preview.errors.length) throw new Error(preview.errors.join("\n"));
      if (!window.confirm(`Reconciliar ${formatMonthTitle(closing.financialMonth)} · Quincena ${closing.quincena}, al ${closing.cutoff}.\n\n${reconciliationText(preview)}\n\nLos ajustes se fecharán en el cierre, no contarán como ingreso ni gasto y todos los movimientos posteriores permanecerán intactos. ¿Aplicar reconciliación?`)) return;
      await onCommit(buildClosingReconciliationUpdates(data, closing, actor));
    } catch(e) { setError(e instanceof Error ? e.message : "No se pudo reconciliar el cierre."); }
    finally { setBusy(false); }
  };

  const save = async () => {
    setError("");setBusy(true);
    try {
      if (!synced) throw new Error("Espera a que ambos conjuntos de datos estén sincronizados antes de cerrar.");
      const values: Record<string,number|undefined> = {};
      for (const b of balances) {
        const text = reports[b.key]?.trim() === "-" ? "" : reports[b.key]?.trim();
        const parsed = text ? parseMoneyToCents(text.replace(/^-/,"")) : undefined;
        if (text && parsed == null) throw new Error(`Saldo inválido en ${b.name}.`);
        values[b.key] = parsed == null ? undefined : text?.startsWith("-") ? -parsed : parsed;
      }
      const closing = buildClosing(data,month,quincena,values,notes,actor);
      const preview = previewClosingReconciliation(data, closing);
      if (preview.errors.length) throw new Error(preview.errors.join("\n"));
      const action = preview.adjustments.length ? "Cerrar y reconciliar" : "Cerrar";
      if (!window.confirm(`${action} ${formatMonthTitle(month)} · Quincena ${quincena}, al ${cutoff}.\n\n${reconciliationText(preview)}\n\nLos ajustes de conciliación no cuentan como ingresos ni gastos y se usarán como base para los balances posteriores. ¿Confirmar?`)) return;
      await onCommit(buildClosingReconciliationUpdates(data, closing, actor));
      setReports({}); setNotes("");
    } catch(e) {setError(e instanceof Error?e.message:"No se pudo cerrar.");} finally {setBusy(false);}
  };

  const adjust = async (key:string) => {
    const b = balances.find(x=>x.key===key);
    if (!b) return;
    setError("");
    try {
      if (b.unavailable) throw new Error("No se puede ajustar una fecha anterior al saldo inicial. Confirma primero el punto de partida.");
      if (!notes.trim()) throw new Error("Escribe un motivo obligatorio antes de crear un ajuste manual.");
      const raw=reports[key]?.trim();
      const parsed=raw?parseMoneyToCents(raw.replace(/^-/,"")):null;
      if (parsed===null) throw new Error("Indica el saldo real reportado.");
      const actual=raw?.startsWith("-")?-parsed:parsed;
      const delta=actual-b.calculatedMinor;
      if (!delta) throw new Error("El saldo ya coincide.");
      if (b.kind==="account" && actual<b.reservedMinor && (b.reservedMinor>0 || !data.moneyAccounts[b.id]?.bankId)) throw new Error("Primero revisa los ahorros: el saldo real es menor que el dinero apartado.");
      if (!window.confirm(`${b.name}: calculado ${formatLedgerBalance(b, b.calculatedMinor)} → reportado ${formatLedgerBalance(b, actual)}.\nSe registrará ${formatCurrency(delta,b.currency)} como ajuste manual al ${cutoff}; también afectará los balances posteriores. No contará como ingreso ni gasto. ¿Confirmar?`)) return;
      const id=createId();
      const base={id, currency:b.currency, transactionDate:cutoff,description:`Ajuste manual de conciliación · ${notes.trim()}`,notes:notes.trim(),...reviewMeta(actor)};
      await onCommit(b.kind==="account" ? { [`moneyTransactions/${id}`]: {...base,accountId:b.id,type:"adjustment",direction:delta>0?"in":"out",amountMinor:Math.abs(delta)} }
        : { [`cardTransactions/${id}`]: {...base,cardId:b.id,type:"adjustment",amountMinor:delta} });
      setAdjusting(null);
    } catch(e) {setError(e instanceof Error?e.message:"No se pudo ajustar.");}
  };

  return <section className="finance-page"><div className="finance-heading"><div><span className="eyebrow">Verificación de balances</span><h1>Revisar y cerrar quincena</h1></div></div>
    {legacyPendingClosings.map((closing) => { const preview = previewClosingReconciliation(data, closing); return <article className="balance-review-card closing-reconciliation-card" key={`legacy-${closing.id}`}>
      <span className="eyebrow">Reconciliación pendiente</span>
      <h2>{formatMonthTitle(closing.financialMonth)} · Quincena {closing.quincena}</h2>
      <p>Este cierre guardó los saldos reales, pero la versión anterior no los incorporó al ledger. Puedes aplicar ahora los ajustes del {closing.cutoff} sin modificar los pagos, gastos, transferencias o ingresos registrados después.</p>
      <div className="reconciliation-preview-list">{preview.adjustments.map((line) => <p key={line.key}><strong>{line.name}</strong>: {formatLedgerBalance(line, line.calculatedMinor)} → {formatLedgerBalance(line, line.reportedMinor)} · ajuste {line.deltaMinor>0?"+":""}{formatCurrency(line.deltaMinor,line.currency)}</p>)}</div>
      {preview.errors.map((message) => <p className="form-error" key={message}>{message}</p>)}
      <button className="button button-primary" type="button" disabled={busy || !synced || preview.errors.length>0} onClick={()=>void reconcileExistingClosing(closing)}>Aplicar reconciliación del cierre</button>
    </article>; })}
    <div className="review-filter"><label className="field"><span>Mes financiero</span><input type="month" required value={month} onChange={e=>{if(e.target.value)changePeriod(e.target.value,quincena);}} /></label><label className="field"><span>Quincena</span><select value={quincena} onChange={e=>changePeriod(month,Number(e.target.value) as 1|2)}><option value={1}>Quincena 1</option><option value={2}>Quincena 2</option></select></label></div>
    <p className="form-warning">Reporta los balances al finalizar el {cutoff}, no los de hoy si estás cerrando tarde. En banco: saldo total que incluye tus ahorros. En tarjeta, indica la deuda o marca «Saldo a favor» e ingresa el monto positivo. Comprueba por separado cargos pendientes de contabilizar para comparar la misma base.</p>
    <p>Al confirmar, los saldos reales se concilian mediante ajustes contables fechados en el cierre. Esos ajustes no son ingresos ni gastos y se convierten en la base de los balances posteriores.</p>
    <div className="balance-review-card"><strong>Cierres de {formatMonthTitle(month)}</strong>{([1,2] as const).map(q=>{const c=Object.values(data.cycleClosings).filter(x=>x.financialMonth===month&&x.quincena===q).sort((a,b)=>b.revision-a.revision)[0];return <p key={q}>Quincena {q}: {c?(closingNeedsReview(data,c)?"Requiere revisión":closingStatusLabel(data,c)):"Sin cerrar"}</p>;})}</div>
    {stale && <article className="balance-review-card">
      <h3>Revisión del cierre al {cutoff}</h3>
      {differences.length ? <ul>{differences.map((line,i)=><li key={i}>{line}</li>)}</ul>
        : <p>Los saldos y apartados coinciden. Cambió el historial del corte. Consulta el registro de cambios antes de confirmar.</p>}
      {closingHasPendingIssues(data, latest) && <p>Revisa primero las incidencias pendientes hasta el corte.</p>}
      {latest.reconciledAt && !differences.length && !closingHasPendingIssues(data, latest)
        && latest.balances.every(b=>!b.unavailable && b.reportedMinor !== undefined)
        ? <button type="button" className="button button-primary" disabled={busy || !synced} onClick={()=>void verify()}>Confirmar revisión sin ajustes</button>
        : <button type="button" className="button button-secondary" disabled={busy} onClick={()=>{
            const saved = new Map(latest.balances.map(b=>[b.key,b]));
            setReports(previous=>{
              const next = {...previous};
              for (const b of balances) {
                const old = saved.get(b.key);
                if (!next[b.key] && old?.currency === b.currency && !b.unavailable) next[b.key] = minorToInput(old.reportedMinor);
              }
              return next;
            });
          }}>Completar campos vacíos con saldos reportados</button>}
    </article>}
    {cutoff>today && <p className="form-warning">Esta quincena aún no termina. Podrás cerrarla desde su último día.</p>}
    {balances.map(b=>{const signed = b.kind==="card" || Boolean(data.moneyAccounts[b.id]?.bankId && !b.reservedMinor);const parsed=reports[b.key]?.trim()?parseMoneyToCents(reports[b.key].replace(/^-/,"")):null;const value=parsed===null?null:reports[b.key]?.startsWith("-")?-parsed:parsed;return <article className="balance-review-card" key={b.key}>
      <h3>{b.name} · {b.currency}</h3><p>Calculado: <strong>{b.unavailable ? "No reconstruible antes del saldo inicial" : b.kind==="card" ? <CardBalance amount={b.calculatedMinor} currency={b.currency}/> : formatCurrency(b.calculatedMinor,b.currency)}</strong></p>
      {b.kind==="account" && <p>Apartado: {formatCurrency(b.reservedMinor,b.currency)} · Disponible sin apartar: {formatCurrency(b.calculatedMinor-b.reservedMinor,b.currency)}</p>}
      {signed && <label><input type="checkbox" checked={!!reports[b.key]?.startsWith("-")}
        onChange={e=>setReports({...reports,[b.key]:(e.target.checked?"-":"")+(reports[b.key]||"").replace(/^-/,"")})}/> {b.kind==="card"?"Saldo a favor":"Sobregiro"}</label>}
      <MoneyField label="Saldo real al cierre (vacío = no pude confirmarlo)" value={signed ? (reports[b.key]||"").replace(/^-/,"") : reports[b.key]||""} onChange={v=>setReports({...reports,[b.key]:signed && reports[b.key]?.startsWith("-")?"-"+v.replace(/^-/,""):v})} currency={b.currency} required={false} />
      {value!==null && !b.unavailable && <p className={value===b.calculatedMinor?"remaining-value is-positive":"form-error"}>Diferencia / ajuste al confirmar: {formatCurrency(value-b.calculatedMinor,b.currency)}</p>}
      <button type="button" className="text-button" onClick={()=>setAdjusting(adjusting===b.key?null:b.key)}>Revisar diferencias y movimientos</button>
      {adjusting===b.key && <div><p>Comprueba ingresos omitidos, gastos duplicados, forma de pago, transferencias, comisiones y dinero apartado. Corrige el movimiento original desde su sección antes de usar un ajuste manual.</p>
        <ul>{(b.kind==="account" ? Object.values(data.moneyTransactions).filter(t=>t.accountId===b.id && !t.reversedAt && t.transactionDate<=cutoff) : Object.values(data.cardTransactions).filter(t=>t.cardId===b.id && t.currency===b.currency && !t.reversedAt && t.transactionDate<=cutoff)).sort((a,c)=>c.transactionDate.localeCompare(a.transactionDate)).map(t=><li key={t.id}>{t.transactionDate} · {t.description} · {formatCurrency(t.amountMinor,t.currency)}</li>)}</ul>
        <button className="button button-secondary" type="button" disabled={cutoff>today || !synced} onClick={()=>void adjust(b.key)}>Crear ajuste manual explicado</button></div>}
    </article>;})}
    <label className="field"><span>Notas del cierre / motivo de un ajuste manual</span><textarea value={notes} onChange={e=>setNotes(e.target.value)} /></label>
    {Object.values(data.loans).filter(l=>!l.archivedAt).map(l=><p key={l.id}>{l.name} · Deuda calculada: {formatCurrency(getLoanBalance(data,l.id,cutoff),l.currency)} (los préstamos no se ajustan automáticamente desde el cierre).</p>)}
    {error && <p role="alert" className="form-error">{error}</p>}
    {(busy || cutoff>today || !synced) && <div id="closing-block-reasons" role="status" className="form-warning">
      {busy && <p>Hay una operación en proceso. Espera a que termine.</p>}
      {cutoff>today && <p>La quincena seleccionada termina el {cutoff}. Podrás cerrarla desde esa fecha.</p>}
      {!synced && <>
        <p><strong>El cierre está bloqueado hasta que Gastos y Presupuesto estén completamente sincronizados.</strong></p>
        {pendingCount>0 && <p>Cambios pendientes: {pendingCount}.{blockedCount>0?` Bloqueados en Presupuesto: ${blockedCount}. Los cambios posteriores esperan a que se resuelva el primero.`:""}</p>}
        {syncMessage && <p>{syncMessage}</p>}
        <p>Revisa los detalles en Más → Configuración. Conserva los pendientes para mantener tus ajustes locales.</p>
        {onRetrySync && <button type="button" className="button button-secondary" disabled={busy} onClick={()=>{void onRetrySync().catch(e=>setError(e instanceof Error?e.message:"No se pudo reintentar la sincronización."));}}>Reintentar sincronización</button>}
      </>}
    </div>}
    <button className="button button-primary" aria-describedby={busy || cutoff>today || !synced?"closing-block-reasons":undefined} disabled={busy || cutoff>today || !synced} onClick={()=>void save()}>{busy?"Procesando…":"Cerrar y reconciliar saldos"}</button>
    <BalanceIssuePanel data={data} actor={actor} onCommit={onCommit} period={{month,quincena}} />
    <h2>Cierres guardados</h2>{closings.map(c=><details className="balance-review-card" key={c.id}><summary>Revisión {c.revision} · {closingNeedsReview(data,c)?"Requiere revisión":closingStatusLabel(data,c)} · {new Date(c.createdAt).toLocaleString("es-DO")}</summary><p>{c.notes}</p>{c.reconciledAt&&<p>Balances incorporados al ledger: {new Date(c.reconciledAt).toLocaleString("es-DO")} · {c.reconciliationTransactionIds?.length||0} ajuste(s).</p>}{c.balances.map(b=><p key={b.key}>{b.name}: calculado {formatLedgerBalance(b, b.calculatedMinor)} · reportado {b.reportedMinor===undefined?"Sin confirmar":formatLedgerBalance(b, b.reportedMinor)}{b.reportedMinor!==undefined&&b.reportedMinor!==b.calculatedMinor?` · diferencia ${formatCurrency(b.reportedMinor-b.calculatedMinor,b.currency)}`:""}</p>)}</details>)}
    <details className="balance-review-card"><summary>Registro de cambios y correcciones</summary>{Object.values(data.changeAudits).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).map(a=><details key={a.id}><summary>{new Date(a.createdAt).toLocaleString("es-DO")} · {a.description}</summary>{auditEntries(a.after).filter(entry=>isAuditedFinancialPath(entry.path)).map(({path,value})=>{
      const after=value as {description?:string;name?:string;amountMinor?:number;unitPriceCents?:number;quantity?:number;currency?:"DOP"|"USD";reversedAt?:string;notes?:string;deletedAt?:string}|null;
      const before=findAuditValue(a.before,path) as typeof after|undefined;
      if (!after) return <p key={path}>Movimiento eliminado</p>;
      return <p key={path}>{after.description||after.name||"Movimiento"}: {before?formatCurrency(before.amountMinor||(before.unitPriceCents||0)*(before.quantity||1),before.currency||"DOP"):"Nuevo"} → {after.reversedAt||after.deletedAt?"Revertido":formatCurrency(after.amountMinor||(after.unitPriceCents||0)*(after.quantity||1),after.currency||"DOP")}{after.notes&&` · ${after.notes}`}</p>;
    })}</details>)}</details>
  </section>;
}


export { BalanceIssuePanel } from "./BalanceIssuePanel";
