import { useMemo, useState, type FormEvent } from "react";
import type { Expense } from "../../models/expense";
import type { FinancialData } from "../../models/finance";
import { formatShortDate, toLocalDateKey } from "../../lib/date";
import { formatCurrency, minorToInput, parseMoneyToCents } from "../../lib/money";
import { moneyAccountLabel } from "../../lib/moneyLedger";
import { defaultResolutionRange, resolutionCandidates, resolutionRestriction, searchResolutionCandidates, type Obligation, type ResolutionRequest } from "../../lib/obligationResolution";
import { resolvedPaymentForOccurrence, resolutionLabel, type ObligationSource } from "../../lib/obligationResolutionMetadata";
import { Modal, MoneyField } from "./Shared";

interface Props {
  data: FinancialData; expenses: Expense[]; item: Obligation; sourceType: ObligationSource;
  onResolve: (request: ResolutionRequest) => Promise<void>;
}
type Mode = "menu" | "link" | "external" | "cancel" | "reopen";
const methodLabel = {cash:"Efectivo",bankTransfer:"Transferencia",debitCard:"Débito",creditCard:"Tarjeta de crédito"};

export function ObligationResolutionActions({data,expenses,item,sourceType,onResolve}: Props) {
  const [mode,setMode] = useState<Mode|null>(null);
  const payment = resolvedPaymentForOccurrence(data,item);
  const reopenable = Boolean(payment || (item.status === "cancelled" && item.cancelledAt));
  if (item.status !== "upcoming" && !reopenable) return null;
  return <><button type="button" className="button button-quiet" onClick={()=>setMode(reopenable ? "reopen" : "menu")}>
    {payment?.obligationResolution === "linked" ? "Desvincular pago" : reopenable ? "Reabrir obligación" : "Más opciones ⋮"}
  </button>{mode && <ResolutionModal data={data} expenses={expenses} item={item} sourceType={sourceType} mode={mode} setMode={setMode} onResolve={onResolve} onClose={()=>setMode(null)} />}</>;
}

function ResolutionModal({data,expenses,item,sourceType,onResolve,mode,setMode,onClose}: Props & {mode:Mode; setMode:(value:Mode)=>void;onClose:()=>void}) {
  const range = defaultResolutionRange(item.dueDate);
  const [from,setFrom]=useState(range.from), [to,setTo]=useState(range.to);
  const [query,setQuery]=useState(""),[amountFilter,setAmountFilter]=useState("");
  const [selected,setSelected]=useState("");
  const [externalAmount,setExternalAmount]=useState(minorToInput(item.expectedAmountMinor));
  const [externalDate,setExternalDate]=useState(toLocalDateKey());
  const [notes,setNotes]=useState("");
  const [saving,setSaving]=useState(false),[error,setError]=useState("");
  const restriction=resolutionRestriction(data,item);
  const payment=resolvedPaymentForOccurrence(data,item);
  const candidates=useMemo(()=>resolutionCandidates(data,expenses,item),[data,expenses,item]);
  const filterAmount=amountFilter.trim() ? parseMoneyToCents(amountFilter) : undefined;
  const invalidAmount=Boolean(amountFilter.trim() && !filterAmount);
  const results=useMemo(()=>invalidAmount || (from && to && from>to) ? [] : searchResolutionCandidates(candidates,item,from,to,query,filterAmount || undefined),[candidates,item,from,to,query,filterAmount,invalidAmount]);
  const chosen=results.find(c=>`${c.source}:${c.id}`===selected);
  const submit=async(event:FormEvent)=>{
    event.preventDefault(); if(saving || restriction || mode==="menu") return;
    setError("");
    const base={sourceType,sourceId:item.id};
    let request:ResolutionRequest;
    if(mode==="link") {if(!chosen) return setError("Selecciona un gasto existente.");request={...base,kind:"link",spendingSource:chosen.source,spendingId:chosen.id};}
    else if(mode==="external") {const amountMinor=parseMoneyToCents(externalAmount);if(!amountMinor) return setError("Indica el monto pagado.");request={...base,kind:"external",amountMinor,date:externalDate,notes};}
    else if(mode==="cancel") request={...base,kind:"cancel",reason:notes};
    else request={...base,kind:"reopen"};
    setSaving(true);
    try {await onResolve(request);onClose();} catch(reason){setError(reason instanceof Error ? reason.message : "No se pudo guardar la resolución.");} finally{setSaving(false);}
  };
  const chooseMode=(next:Mode)=>{setMode(next);setError("");setNotes("");};
  return <Modal title={item.name} onClose={()=>{if(!saving) onClose();}} wide>
    <form className="form-grid" onSubmit={submit}>
      <p className="privacy-note">Vencimiento: {formatShortDate(item.dueDate)} · Previsto: {formatCurrency(item.expectedAmountMinor,item.currency)}</p>
      {restriction && <p className="form-error">{restriction}</p>}
      {mode==="menu" && <>
        <button type="button" className="button button-primary" disabled={Boolean(restriction)} onClick={()=>chooseMode("link")}>Vincular pago existente</button>
        <button type="button" className="button button-secondary" disabled={Boolean(restriction)} onClick={()=>chooseMode("external")}>Marcar como pagada externamente</button>
        <button type="button" className="button button-quiet danger-text" disabled={Boolean(restriction)} onClick={()=>chooseMode("cancel")}>Cancelar obligación (no aplica)</button>
        <p className="privacy-note">Estas opciones no retiran dinero de tus cuentas. Para un pago nuevo, utiliza Pagar.</p>
      </>}
      {mode==="link" && <>
        <p className="privacy-note">Busca el gasto que ya registraste. El monto puede ser diferente al previsto. Solo se muestran compras o gastos registrados en {item.currency} que no cubren otra obligación ni una meta de compra.</p>
        <div className="form-columns"><label className="field"><span>Desde</span><input type="date" value={from} onChange={e=>{setFrom(e.target.value);setSelected("");}}/></label><label className="field"><span>Hasta</span><input type="date" value={to} onChange={e=>{setTo(e.target.value);setSelected("");}}/></label></div>
        <button type="button" className="button button-quiet" onClick={()=>{setFrom("");setTo("");setSelected("");}}>Buscar en todas las fechas</button>
        <label className="field"><span>Buscar por descripción o categoría</span><input type="search" value={query} onChange={e=>{setQuery(e.target.value);setSelected("");}} placeholder="Nombre del gasto, comercio, categoría…"/></label>
        <MoneyField label="Filtrar por monto exacto (opcional)" currency={item.currency} required={false} value={amountFilter} onChange={v=>{setAmountFilter(v);setSelected("");}}/>
        {invalidAmount && <p className="form-error">El monto del filtro no es válido.</p>}
        {from && to && from>to && <p className="form-error">El rango de fechas no es válido.</p>}
        <strong>{results.length} coincidencia(s), ordenadas por similitud</strong>
        {!results.length && <p className="muted-panel">No hay gastos elegibles. Amplía las fechas o elimina los filtros.</p>}
        <div className="finance-list" style={{maxHeight:"42vh",overflowY:"auto"}}>{results.map(c=>{
          const key=`${c.source}:${c.id}`;
          const origin=c.cardId ? data.creditCards[c.cardId]?.name : c.accountId ? moneyAccountLabel(c.accountId,data) : undefined;
          return <label key={key} className="checkbox-field" style={{padding:"10px",border:"1px solid #d8ddd9",borderRadius:"12px",alignItems:"start"}}>
            <input type="radio" name="existing-obligation-payment" checked={selected===key} onChange={()=>setSelected(key)}/><span><strong>{c.name} · {formatCurrency(c.amountMinor,c.currency)}</strong><small>{formatShortDate(c.date)} · {c.category || "Sin categoría"}</small><small>{methodLabel[c.method]}{origin ? ` · ${origin}` : ""}</small></span>
          </label>;
        })}</div>
        {chosen && <div className="muted-panel"><strong>Se vinculará {formatCurrency(chosen.amountMinor,chosen.currency)}</strong><p>La obligación quedará pagada. No se registrará otro gasto ni se cambiarán los saldos.</p></div>}
      </>}
      {mode==="external" && <><p className="privacy-note">Utiliza esta opción solo si un tercero pagó la obligación y no existe una salida de dinero propia. El monto se registra para el presupuesto, no como gasto del hogar.</p><MoneyField label="Monto realmente pagado por el tercero" currency={item.currency} value={externalAmount} onChange={setExternalAmount}/><label className="field"><span>Fecha de pago</span><input required type="date" max={toLocalDateKey()} value={externalDate} onChange={e=>setExternalDate(e.target.value)}/></label><label className="field"><span>Motivo / quién pagó (opcional)</span><textarea value={notes} onChange={e=>setNotes(e.target.value)}/></label></>}
      {mode==="cancel" && <><p className="privacy-note">Se cancelará únicamente esta obligación porque no necesitaste pagarla. El historial se conservará y no se eliminarán los otros vencimientos del plan.</p><label className="field"><span>Motivo de cancelación (opcional)</span><textarea value={notes} onChange={e=>setNotes(e.target.value)}/></label></>}
      {mode==="reopen" && <p className="privacy-note">{payment ? `${resolutionLabel(payment)} · ${formatCurrency(payment.amountMinor,payment.currency)} · ${formatShortDate(payment.paidDate)}. ` : "Esta obligación fue cancelada. "}Volverá a estar pendiente. No se eliminará ni se revertirá ningún movimiento monetario original.</p>}
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="modal-actions"><button type="button" className="button button-secondary" disabled={saving} onClick={mode==="menu" || mode==="reopen" ? onClose : ()=>chooseMode("menu")}>{mode==="menu" || mode==="reopen" ? "Cerrar" : "Volver"}</button>{mode!=="menu" && <button className="button button-primary" disabled={saving || Boolean(restriction) || (mode==="link"&&!chosen)}>{saving ? "Guardando…" : mode==="link" ? "Confirmar vínculo" : mode==="external" ? "Confirmar pago externo" : mode==="cancel" ? "Confirmar cancelación" : "Confirmar reapertura"}</button>}</div>
    </form>
  </Modal>;
}
