import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import type { Expense, SyncState } from "../../models/expense";
import type { AppSettings, FinancialData, FinancialPendingOperation } from "../../models/finance";
import { formatShortDate } from "../../lib/date";
import { createBackup, downloadBackup, restoreBackupAtomically, validateBackupText, type BackupPreview } from "../../services/backup";
import { Modal, PageHeading } from "./Shared";
import { PendingFinancialChanges } from "./PendingFinancialChanges";
import { useSyncLog } from "../../hooks/useSyncLog";

interface SyncDiagnosticChannel {
  state: SyncState;
  message: string;
  pendingCount: number;
  blockedCount?: number;
}

const syncStateLabel = (state: SyncState): string => ({
  connecting: "Conectando",
  saving: "Sincronizando",
  synced: "Sincronizado",
  offline: "Sin conexión",
  error: "Error",
})[state];

const formatLogTimestamp = (timestamp: string): string => new Intl.DateTimeFormat("es-DO", {
  dateStyle: "short",
  timeStyle: "medium",
}).format(new Date(timestamp));

export function SettingsView({
  data,
  expenses,
  syncPendingCount,
  syncDiagnostics,
  financialPendingOperations,
  confirmedFinancialData,
  onRetryFinancialOperation,
  onDiscardFinancialOperation,
  canDiscardFinancialChanges,
  canDiscardExpenseChanges,
  onRetrySync,
  onDiscardExpenseChanges,
  onDiscardFinancialChanges,
  onResetFinancialDevice,
  onCompactSharedHistory,
  financialReady,
  financialWritable,
  financialBusy,
  onUpdateSettings,
  onRecordBackup,
  canInstall,
  onInstall,
  onLogout,
}: {
  data: FinancialData;
  expenses: Expense[];
  syncPendingCount: number;
  syncDiagnostics: { expenses: SyncDiagnosticChannel; financial: SyncDiagnosticChannel };
  financialPendingOperations: FinancialPendingOperation[];
  confirmedFinancialData: FinancialData | null;
  onRetryFinancialOperation: (id: string) => Promise<void>;
  onDiscardFinancialOperation: (id: string) => Promise<void>;
  canDiscardFinancialChanges: boolean;
  canDiscardExpenseChanges: boolean;
  onRetrySync: () => Promise<void>;
  onDiscardExpenseChanges: () => number;
  onDiscardFinancialChanges: () => Promise<number>;
  onResetFinancialDevice: () => Promise<number>;
  onCompactSharedHistory: () => Promise<void>;
  financialReady: boolean;
  financialWritable: boolean;
  financialBusy: boolean;
  onUpdateSettings: (settings: AppSettings) => Promise<void>;
  onRecordBackup: (timestamp: string) => Promise<void>;
  canInstall: boolean;
  onInstall: () => Promise<void>;
  onLogout: () => Promise<void>;
}) {
  const [monthlyDays, setMonthlyDays] = useState(String(data.settings.dueSoonDaysMonthly));
  const [cardDays, setCardDays] = useState(String(data.settings.dueSoonDaysCards));
  const [futureMonths, setFutureMonths] = useState(String(data.settings.nonMonthlyWarningMonths));
  const [usdRate, setUsdRate] = useState(data.settings.estimatedUsdToDopRate > 0 ? String(data.settings.estimatedUsdToDopRate) : "");
  const [transferFeeRate, setTransferFeeRate] = useState(String(data.settings.transferFeeRatePercent));
  const [saved, setSaved] = useState(false);
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const [restoreText, setRestoreText] = useState("");
  const [restoring, setRestoring] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [retryingSync, setRetryingSync] = useState(false);
  const [recoveryMessage, setRecoveryMessage] = useState("");
  const [recovering, setRecovering] = useState(false);
  const [storageEstimate, setStorageEstimate] = useState<StorageEstimate | null>(null);
  useEffect(() => {
    let active = true;
    if (navigator.storage?.estimate) void navigator.storage.estimate().then(value => { if (active) setStorageEstimate(value); }).catch(() => undefined);
    return () => { active = false; };
  }, [data, financialPendingOperations]);
  const syncLog = useSyncLog();
  const runRecovery = async (action: () => Promise<unknown>, success: string) => {
    setRecovering(true); setRecoveryMessage("");
    try { await action(); setRecoveryMessage(success); }
    catch (reason) { setRecoveryMessage(reason instanceof Error ? reason.message : String(reason)); }
    finally { setRecovering(false); }
  };

  const retrySynchronization = async () => {
    setRetryingSync(true);
    try { await onRetrySync(); } finally { setRetryingSync(false); }
  };

  const discardExpenseChanges = () => {
    const count = syncDiagnostics.expenses.pendingCount;
    if (!count || !canDiscardExpenseChanges) return;
    const confirmed = window.confirm(
      `¿Descartar ${count} cambio${count === 1 ? "" : "s"} pendiente${count === 1 ? "" : "s"} del sistema heredado de Gastos diarios?\n\nLos registros que existen únicamente en esta cola local desaparecerán. Presupuesto y finanzas actuales no serán modificados.`,
    );
    if (confirmed) { try { onDiscardExpenseChanges(); } catch (reason) { setRecoveryMessage(String(reason)); } }
  };

  const discardFinancialChanges = () => {
    const count = syncDiagnostics.financial.pendingCount;
    if (!count || !canDiscardFinancialChanges) return;
    const confirmed = window.confirm(
      `¿Descartar ${count} cambio${count === 1 ? "" : "s"} pendiente${count === 1 ? "" : "s"} de Presupuesto y finanzas?\n\nLa aplicación volverá al último estado confirmado por Firebase en este dispositivo. Esta acción no se puede deshacer.`,
    );
    if (confirmed) void runRecovery(onDiscardFinancialChanges, "Cambios locales descartados. Se cargaron los datos compartidos.");
  };

  const resetDevice = () => {
    if (window.confirm("¿Restablecer Presupuesto en este dispositivo?\n\nSe eliminarán únicamente la copia local y sus cambios pendientes. Se descargará la base de Firebase. Los datos en la nube, el otro dispositivo y TaskFollower no se modificarán.")) {
      void runRecovery(onResetFinancialDevice, "Datos de Presupuesto recargados desde Firebase. Cambios locales descartados.");
    }
  };
  const compactHistory = () => {
    if (window.confirm("¿Compactar firmas históricas compartidas?\n\nActualiza primero todos los dispositivos a esta versión y conserva los respaldos anteriores. No se recalculan saldos ni se vuelven a cerrar quincenas.")) {
      void runRecovery(onCompactSharedHistory, "Compactación completada (o no era necesaria). No se modificaron los movimientos ni los saldos de cierre.");
    }
  };
  const saveSettings = async (event: FormEvent) => {
    event.preventDefault();
    await onUpdateSettings({
      ...data.settings,
      dueSoonDaysMonthly: Math.max(0, Number(monthlyDays) || 0),
      dueSoonDaysCards: Math.max(0, Number(cardDays) || 0),
      nonMonthlyWarningMonths: Math.max(0, Number(futureMonths) || 0),
      estimatedUsdToDopRate: Math.max(0, Number(usdRate) || 0),
      transferFeeRatePercent: Math.max(0, Number(transferFeeRate) || 0),
    });
    setSaved(true);
    window.setTimeout(() => setSaved(false), 2500);
  };

  const exportBackup = async () => {
    const backup = createBackup(data, expenses);
    downloadBackup(backup);
    if (financialWritable && !syncDiagnostics.financial.blockedCount) {
      try { await onRecordBackup(backup.exportedAt); } catch (reason) { setRecoveryMessage(`Respaldo descargado. No se registró su fecha: ${String(reason)}`); }
    }
  };

  const selectBackup = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setRestoreText(text);
    setPreview(validateBackupText(text));
    setConfirmation("");
    event.target.value = "";
  };

  const restore = async () => {
    if (!preview?.backup || confirmation !== "RESTAURAR") return;
    setRestoring(true);
    try {
      downloadBackup(createBackup(data, expenses), "respaldo-seguridad-antes-de-restaurar");
      await restoreBackupAtomically(preview.backup);
      window.location.reload();
    } catch {
      setRestoring(false);
      setPreview({ ...preview, errors: [...preview.errors, "No se pudo restaurar. Los datos actuales no fueron reemplazados."], valid: false });
    }
  };

  return <section className="finance-page">
    <PageHeading eyebrow="Sistema" title="Configuración" />

    <section className="settings-card">
      <h2>Avisos y proyecciones del Dashboard</h2>
      <form className="form-grid" onSubmit={saveSettings}>
        <div className="form-columns">
          <label className="field"><span>Gastos mensuales · días antes</span><input type="number" min="0" max="90" value={monthlyDays} onChange={(event) => setMonthlyDays(event.target.value)} /></label>
          <label className="field"><span>Tarjetas · días antes</span><input type="number" min="0" max="90" value={cardDays} onChange={(event) => setCardDays(event.target.value)} /></label>
        </div>
        <label className="field"><span>Gastos no mensuales · meses antes</span><input type="number" min="0" max="60" value={futureMonths} onChange={(event) => setFutureMonths(event.target.value)} /></label>
        <label className="field"><span>Tasa estimada DOP por USD (opcional)</span><input type="number" min="0" step="0.01" inputMode="decimal" value={usdRate} onChange={(event) => setUsdRate(event.target.value)} placeholder="Ej. 63.25" /><small className="field-help">Solo convierte la proyección USD a un equivalente aproximado en pesos. No modifica la deuda ni los pagos reales de la tarjeta.</small></label>
        <label className="field"><span>Comisión sugerida por transferencia (%)</span><input type="number" min="0" step="0.01" inputMode="decimal" value={transferFeeRate} onChange={(event) => setTransferFeeRate(event.target.value)} /><small className="field-help">Valor inicial: 0.15%. Cada pago permite activarla, editarla o dejarla en cero.</small></label>
        <div className="modal-actions"><span className="save-confirmation">{saved ? "Guardado" : ""}</span><button className="button button-primary" disabled={!financialWritable || financialBusy || !!syncDiagnostics.financial.blockedCount}>Guardar configuración</button></div>
      </form>
    </section>

    <section className="settings-card">
      <h2>Respaldo compartido</h2>
      <p>El respaldo incluye gastos diarios, presupuesto, ingresos, bancos, cuentas, efectivo, tarjetas, préstamos, gastos futuros, metas de compra, ahorros y configuración.</p>
      <div className="settings-actions"><button className="button button-primary" type="button" disabled={!financialReady} onClick={() => void exportBackup()}>Descargar respaldo JSON</button><label className="button button-secondary file-button">Seleccionar respaldo<input type="file" accept="application/json,.json" disabled={!financialWritable || financialBusy || syncPendingCount > 0} onChange={(event) => void selectBackup(event)} /></label></div>
      {data.lastBackupAt && <small>Último respaldo registrado: {formatShortDate(data.lastBackupAt.slice(0, 10))}</small>}
      <p className="privacy-note">Restaurar reemplaza el conjunto compartido para Yorki y Yisel. Antes de hacerlo se descarga automáticamente un respaldo de seguridad.</p>
    </section>

    <section className="settings-card">
      <div className="settings-section-heading"><div><h2>Diagnóstico de sincronización</h2><p>Los movimientos actuales se guardan primero en este dispositivo. Un error permanente queda bloqueado para que no se reintente indefinidamente; puedes corregirlo y reintentar o descartarlo deliberadamente.</p></div><button className="button button-secondary" type="button" disabled={retryingSync || recovering || financialBusy} onClick={() => void retrySynchronization()}>{retryingSync ? "Reintentando…" : "Reintentar sincronización"}</button></div>
      <div className="sync-channel-grid">
        <article><div><strong>Gastos heredados</strong><span className={`status-chip ${syncDiagnostics.expenses.state === "error" || syncDiagnostics.expenses.state === "offline" ? "status-danger" : syncDiagnostics.expenses.state === "synced" ? "status-success" : "status-warning"}`}>{syncStateLabel(syncDiagnostics.expenses.state)}</span></div><p>{syncDiagnostics.expenses.message}</p><small>Cola de compatibilidad · pendientes: {syncDiagnostics.expenses.pendingCount}</small></article>
        <article><div><strong>Presupuesto y movimientos actuales</strong><span className={`status-chip ${syncDiagnostics.financial.state === "error" || syncDiagnostics.financial.state === "offline" ? "status-danger" : syncDiagnostics.financial.state === "synced" ? "status-success" : "status-warning"}`}>{syncStateLabel(syncDiagnostics.financial.state)}</span></div><p>{syncDiagnostics.financial.message}</p><small>Pendientes: {syncDiagnostics.financial.pendingCount}{syncDiagnostics.financial.blockedCount ? ` · bloqueados: ${syncDiagnostics.financial.blockedCount}` : ""}</small></article>
      </div>

      <PendingFinancialChanges operations={financialPendingOperations} confirmed={confirmedFinancialData} connected={canDiscardFinancialChanges} busy={retryingSync || recovering || financialBusy} onRetry={onRetryFinancialOperation} onDiscard={onDiscardFinancialOperation} />

      {syncDiagnostics.financial.pendingCount > 0 && <div className="settings-actions"><button className="button button-quiet danger-text" type="button" disabled={retryingSync || recovering || financialBusy || !canDiscardFinancialChanges} onClick={discardFinancialChanges}>Descartar pendientes de Presupuesto</button><small>{canDiscardFinancialChanges ? "Vuelve al último estado confirmado por Firebase en este dispositivo." : "Disponible después de cargar al menos una copia confirmada desde Firebase en esta sesión."}</small></div>}
      {syncDiagnostics.expenses.pendingCount > 0 && <div className="settings-actions"><button className="button button-quiet danger-text" type="button" disabled={retryingSync || syncDiagnostics.expenses.state === "saving" || !canDiscardExpenseChanges} onClick={discardExpenseChanges}>Descartar cola heredada de Gastos diarios</button><small>{canDiscardExpenseChanges ? "Solo afecta la cola antigua de compatibilidad; no borra Presupuesto ni movimientos financieros actuales." : "Disponible después de cargar la copia compartida de Gastos heredados desde Firebase."}</small></div>}

      <div className="settings-actions">
        <button className="button button-secondary danger-text" type="button" disabled={recovering || financialBusy || !canDiscardFinancialChanges} onClick={resetDevice}>Restablecer datos de este dispositivo</button>
        <button className="button button-secondary" type="button" disabled={recovering || financialBusy || !financialWritable || !canDiscardFinancialChanges || syncPendingCount > 0} onClick={compactHistory}>Compactar firmas históricas compartidas</button>
      </div>
      <small>Almacenamiento financiero: IndexedDB · copia actual {(new Blob([JSON.stringify(data)]).size / 1048576).toFixed(2)} MiB · cola {(new Blob([JSON.stringify(financialPendingOperations)]).size / 1024).toFixed(1)} KiB. Las cifras representan JSON sin formato, no la cuota real del navegador.</small>
      {storageEstimate?.quota !== undefined && <small>Origen completo (estimación del navegador): {((storageEstimate.usage || 0) / 1048576).toFixed(1)} MiB usados de {(storageEstimate.quota / 1048576).toFixed(1)} MiB.</small>}
      {recoveryMessage && <p role="status">{recoveryMessage}</p>}
      <div className="sync-log-heading"><h3>Registro local</h3>{syncLog.entries.length > 0 && <button className="text-button" type="button" onClick={syncLog.clear}>Limpiar registro</button>}</div>
      {syncLog.entries.length ? <div className="sync-log-list">{syncLog.entries.map((entry) => <article className={`sync-log-entry sync-log-${entry.level}`} key={entry.id}><div><strong>{entry.source}</strong><time dateTime={entry.timestamp}>{formatLogTimestamp(entry.timestamp)}</time></div><p>{entry.message}</p></article>)}</div> : <p className="muted-panel">Todavía no hay eventos de sincronización registrados.</p>}
    </section>

    <section className="settings-card">
      <h2>Aplicación</h2>
      <dl className="settings-details"><div><dt>Versión</dt><dd>2.8.2</dd></div><div><dt>Esquema de datos</dt><dd>1</dd></div>{data.settings.trackingStartDate && <div><dt>Seguimiento exacto desde</dt><dd>{formatShortDate(data.settings.trackingStartDate)}</dd></div>}{Object.values(data.savingsAccountReconciliations).some((item) => item.status === "completed") && <div><dt>Cuentas y ahorros</dt><dd>Unificados</dd></div>}<div><dt>Cambios por sincronizar</dt><dd>{syncPendingCount}</dd></div><div><dt>Desarrollo</dt><dd>Puerto 42871</dd></div><div><dt>Vista previa</dt><dd>Puerto 42872</dd></div></dl>
      <div className="settings-actions">{canInstall && <button className="button button-secondary" type="button" onClick={() => void onInstall()}>Instalar aplicación</button>}<button className="button button-quiet danger-text" type="button" onClick={() => { if (window.confirm("¿Cerrar la sesión guardada en este dispositivo?")) void onLogout(); }}>Cerrar sesión</button></div>
    </section>

    {preview && <Modal title={preview.valid ? "Revisar restauración" : "Respaldo no válido"} onClose={() => setPreview(null)}><div className="restore-preview">{preview.errors.map((error) => <p className="validation-error" key={error}>{error}</p>)}{preview.valid && <><p>Fecha del respaldo: <strong>{preview.exportedAt?.slice(0, 10)}</strong></p><dl>{Object.entries(preview.counts).map(([label, count]) => <div key={label}><dt>{label}</dt><dd>{count}</dd></div>)}</dl><p className="form-error">Esta acción reemplazará los datos compartidos actuales en ambos dispositivos.</p><label className="field"><span>Escribe RESTAURAR para confirmar</span><input value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="off" /></label></>}</div><div className="modal-actions"><button className="button button-secondary" type="button" onClick={() => setPreview(null)}>Cancelar</button>{preview.valid && <button className="button button-primary" type="button" disabled={confirmation !== "RESTAURAR" || restoring || !restoreText || !financialWritable || financialBusy || syncPendingCount > 0} onClick={() => void restore()}>{restoring ? "Restaurando…" : "Restaurar datos compartidos"}</button>}</div></Modal>}
  </section>;
}
