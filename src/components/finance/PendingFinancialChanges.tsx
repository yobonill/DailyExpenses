import { useMemo, useState } from "react";
import type { FinancialData, FinancialPendingOperation } from "../../models/finance";
import { diagnosePendingOperation, pendingOperationRows } from "../../lib/pendingDiagnostics";
import { formatCurrency } from "../../lib/money";

const fieldLabels: Record<string, string> = { name: "Nombre", description: "Descripción", amountMinor: "Importe", actualAmountMinor: "Importe real", expectedAmountMinor: "Importe esperado", estimatedAmountMinor: "Importe estimado", unitPriceCents: "Precio unitario", quantity: "Cantidad", currency: "Moneda", status: "Estado", version: "Versión", transactionDate: "Fecha", occurredDate: "Fecha del gasto", paidDate: "Fecha de pago", dueDate: "Vencimiento", receivedDate: "Fecha de recepción", method: "Método", paymentMethod: "Método de pago", moneyAccountId: "Cuenta", accountId: "Cuenta", cardId: "Tarjeta", type: "Tipo", direction: "Dirección", reversedAt: "Revertido", deletedAt: "Eliminado" };
const asRecord = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const fields = (value: unknown, field: string, row: unknown) => {
  if (value === undefined || value === null) return "—";
  const currency = asRecord(row).currency;
  if (typeof value === "number" && /(?:Minor|Cents)$/.test(field)) {
    const specified = /DopMinor$/.test(field) ? "DOP" : /UsdMinor$/.test(field) ? "USD" : currency;
    if (specified === "DOP" || specified === "USD") return formatCurrency(value, specified);
    return `${(value / 100).toFixed(2)} (moneda no indicada)`;
  }
  return typeof value === "object" ? JSON.stringify(value) : String(value);
};
const json = (value: unknown) => JSON.stringify(value, null, 2) ?? "Sin registro";

function Comparison({ row, hasConfirmed }: { row: ReturnType<typeof pendingOperationRows>[number]; hasConfirmed: boolean }) {
  const local = asRecord(row.local), remote = asRecord(row.remote);
  const keys = [...new Set([...Object.keys(fieldLabels).filter(k => k in local || k in remote), ...Object.keys(local).filter(k => /Minor$/.test(k)), ...Object.keys(remote).filter(k => /Minor$/.test(k))])];
  return <details className="pending-record"><summary>{row.label}{row.requested && row.local === null ? " · Eliminar" : !row.requested ? " · Registro relacionado" : hasConfirmed && row.remote === undefined ? " · Nuevo" : ""}</summary>
    <small className="pending-path">{row.path}</small>
    {keys.length > 0 && <div className="pending-comparison-scroll"><table className="pending-comparison"><thead><tr><th>Campo</th><th>Cambio local</th><th>Firebase</th></tr></thead><tbody>{keys.map(key => <tr key={key} className={row.requested && hasConfirmed && JSON.stringify(local[key]) !== JSON.stringify(remote[key]) ? "pending-difference" : ""}><th>{fieldLabels[key] || key}</th><td>{!row.requested ? "No modificado" : row.local === null ? "Eliminar" : fields(local[key], key, local)}</td><td>{hasConfirmed ? fields(remote[key], key, remote) : "No disponible"}</td></tr>)}</tbody></table></div>}
    <details><summary>Datos completos del registro</summary><p>Solicitud local</p><pre>{row.requested ? json(row.local) : "No modificado"}</pre><p>Última copia confirmada de Firebase</p><pre>{hasConfirmed ? json(row.remote) : "No disponible"}</pre></details>
  </details>;
}

export function PendingFinancialChanges({ operations, confirmed, connected, busy, onRetry, onDiscard }: {
  operations: FinancialPendingOperation[]; confirmed: FinancialData | null; connected: boolean; busy: boolean;
  onRetry: (id: string) => Promise<void>; onDiscard: (id: string) => Promise<void>;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState("");
  const head = operations[0];
  const currentIssue = useMemo(() => confirmed && head?.status === "blocked" ? diagnosePendingOperation(confirmed, head) : null, [confirmed, head]);
  const run = async (action: () => Promise<void>, success: string) => {
    setWorking(true); setMessage("");
    try { await action(); setMessage(success); } catch (reason) { setMessage(reason instanceof Error ? reason.message : String(reason)); } finally { setWorking(false); }
  };
  const download = (operation: FinancialPendingOperation, index: number) => {
    const issue = index === 0 ? currentIssue : null;
    const rows = pendingOperationRows(operation, confirmed, issue || operation.diagnostic);
    const blob = new Blob([JSON.stringify({ format: "daily-expenses-sync-diagnostic", version: 1, exportedAt: new Date().toISOString(), operation, currentDiagnostic: issue, firebaseComparisonAvailable: Boolean(confirmed), firebaseConnected: connected, records: rows }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob); const link = document.createElement("a");
    link.href = url; link.download = `daily-expenses-sync-${operation.id}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  if (!operations.length && !message) return null;
  return <div className="pending-operation-list"><h3>Cambios financieros pendientes</h3>
    {message && <p role="status">{message}</p>}
    {operations.map((operation, index) => {
      const issue = index === 0 ? currentIssue : null;
      const rows = pendingOperationRows(operation, confirmed, issue || operation.diagnostic);
      const main = rows.filter(r => !r.technical && r.requested);
      const isExpanded = expanded === operation.id;
      return <article key={operation.id} className={`pending-operation ${operation.status === "blocked" ? "blocked" : ""}`}>
        <div><strong>Cambio {index + 1}</strong><span>{operation.status === "blocked" ? "Bloqueado" : "Pendiente"}</span></div>
        <small>{new Date(operation.createdAt).toLocaleString("es-DO")}</small>
        {operation.replaceRoot ? <p>Reemplazo completo de datos compartidos</p> : <div className="pending-summary">{main.slice(0, 3).map(row => <p key={row.path}>{row.label}</p>)}{main.length > 3 && <small>+ {main.length - 3} registros vinculados</small>}{!main.length && <p>Cambio técnico o de configuración</p>}</div>}
        {operation.lastError && <p>{operation.lastError}</p>}
        <button type="button" className="button button-secondary" aria-expanded={isExpanded} onClick={() => setExpanded(isExpanded ? null : operation.id)}>{isExpanded ? "Ocultar detalles" : "Ver detalles"}</button>
        {isExpanded && <div className="pending-expanded">
          <p>{confirmed ? connected ? "Comparación con la última copia recibida de Firebase; puede cambiar si otro dispositivo escribe." : "Comparación con la última copia recibida; sin conexión confirmada." : "Firebase no disponible. Se muestra la solicitud local, no una comparación confirmada."}</p>
          {operation.diagnostic && <p><strong>Último intento:</strong> {operation.diagnostic.message} ({operation.diagnostic.code})</p>}
          {index === 0 && operation.status === "blocked" && confirmed && <div className="pending-diagnostic"><strong>Validación actual (sin enviar)</strong><p>{issue ? `${issue.message} (${issue.code})` : "No se detecta un conflicto con esta copia. Puedes reintentar manualmente; Firebase volverá a validar."}</p>{issue?.existedBefore && <p>La misma primera incidencia ya existe en la copia de Firebase; no implica que este movimiento la haya causado.</p>}{issue?.values && <pre>{json(issue.values)}</pre>}</div>}
          {index > 0 && <p>Se validará después de resolver los cambios anteriores; no se ha evaluado de forma aislada.</p>}
          {rows.filter(row => !row.technical).map(row => <Comparison key={row.path} row={row} hasConfirmed={Boolean(confirmed)} />)}
          {rows.some(row => row.technical) && <details><summary>Metadatos técnicos y auditoría</summary>{rows.filter(row => row.technical).map(row => <Comparison key={row.path} row={row} hasConfirmed={Boolean(confirmed)} />)}</details>}
          <div className="settings-actions"><button className="button button-secondary" type="button" onClick={() => download(operation, index)}>Exportar diagnóstico</button>
          <button className="button button-secondary" type="button" disabled={working || busy || !connected || index !== 0 || !!operation.replaceRoot} onClick={() => { if (window.confirm("¿Reintentar únicamente este cambio? Se validará nuevamente antes de escribir en Firebase.")) void run(() => onRetry(operation.id), "Cambio sincronizado."); }}>Reintentar este cambio</button>
          <button className="button button-quiet danger-text" type="button" disabled={working || busy || !connected || index !== operations.length - 1} onClick={() => { if (window.confirm("¿Descartar este cambio únicamente de este dispositivo? Los datos en Firebase no se modificarán. Exporta el diagnóstico antes si deseas conservarlo.")) void run(() => onDiscard(operation.id), "Cambio local descartado."); }}>Descartar cambio</button></div>
          {index !== operations.length - 1 && <small>El descarte individual está disponible desde el último cambio de la cola para preservar dependencias.</small>}
          <p>Para corregir un movimiento bloqueado, exporta sus detalles, descarta el cambio cuando sea seguro y vuelve a registrarlo desde la pantalla correspondiente. No se modifican automáticamente versiones ni vínculos.</p>
          <small>El diagnóstico contiene datos financieros privados. No lo compartas públicamente.</small>
        </div>}
      </article>;
    })}</div>;
}
