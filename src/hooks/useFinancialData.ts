import { useCallback, useEffect, useRef, useState } from "react";
import { get, onValue, ref, runTransaction, set, type Unsubscribe } from "firebase/database";
import type { AppUserDefinition } from "../config/appUsers";
import { createId } from "../lib/id";
import {
  FINANCIAL_ROOT_PATH,
  applyFinancialUpdates,
  applyPendingFinancialOperations,
  createEmptyFinancialData,
  migratePendingFinancialOperation,
  normalizeFinancialData,
  readLocalFinancialState,
} from "../lib/financialState";
import type {
  FinancialData,
  FinancialConflictDiagnostic,
  FinancialPendingOperation,
  LocalFinancialState,
  UseFinancialDataResult,
} from "../models/finance";
import { reconcileVersionedUpdates } from "../lib/financialIntegrity";
import { diagnosePendingOperation } from "../lib/pendingDiagnostics";
import { getAuthenticatedFirebaseServices } from "../services/firebase";
import { appendSyncLog } from "../lib/syncLog";
import { prepareReviewedUpdates } from "../lib/reviewedUpdates";
import { reviewMeta } from "../lib/financialReview";
import { compactStoredFingerprints } from "../lib/closingDigest";
import { discardStoredFinancialState, loadFinancialStorage, persistFinancialState } from "../lib/financialStorage";

export const toFirebaseCompatibleValue = <T,>(value: T): T =>
  JSON.parse(JSON.stringify(value)) as T;

const syncErrorCode = (reason: unknown): string =>
  reason && typeof reason === "object" && "code" in reason
    ? String((reason as { code?: unknown }).code || "")
    : "";

const syncErrorMessage = (reason: unknown): string => {
  const code = syncErrorCode(reason);
  const normalized = code.toLowerCase();
  if (normalized.includes("permission-denied") || normalized.includes("permission_denied")) {
    return "Firebase rechazó la escritura. Revisa que hayas iniciado sesión y que las reglas publicadas correspondan a Daily Expenses.";
  }
  if (normalized.includes("auth") || normalized.includes("token")) {
    return "La sesión de Firebase no es válida. Cierra sesión, vuelve a entrar y reintenta.";
  }
  return code
    ? `No se pudo sincronizar con Firebase (${code}).`
    : "No se pudo sincronizar con Firebase.";
};

const syncErrorDetails = (reason: unknown): string => {
  if (!(reason instanceof Error)) return String(reason || "Error desconocido");
  const code = syncErrorCode(reason);
  return [code, reason.message].filter(Boolean).join(" · ");
};

export const isRetryableFinancialSyncError = (reason: unknown): boolean => {
  if (!navigator.onLine) return true;
  const code = syncErrorCode(reason).toLowerCase();
  const message = reason instanceof Error ? reason.message.toLowerCase() : String(reason || "").toLowerCase();
  const combined = `${code} ${message}`;
  return [
    "network",
    "unavailable",
    "disconnected",
    "connection",
    "timeout",
    "offline",
    "fetch failed",
  ].some((needle) => combined.includes(needle));
};

interface UseFinancialDataOptions { offlineOnly?: boolean }
const emptyState = (): LocalFinancialState => ({ data: createEmptyFinancialData(), pendingOperations: [] });
const visibleOperations = (operations: FinancialPendingOperation[]) => {
  const blockedAt = operations.findIndex(op => op.status === "blocked");
  return blockedAt < 0 ? operations : operations.slice(0, blockedAt);
};

export const useFinancialData = (user: AppUserDefinition, { offlineOnly = false }: UseFinancialDataOptions = {}): UseFinancialDataResult => {
  const [state, setState] = useState(emptyState);
  const [ready, setReady] = useState(false);
  const [writable, setWritable] = useState(false);
  const [syncState, setSyncState] = useState<UseFinancialDataResult["syncState"]>("connecting");
  const [syncMessage, setSyncMessage] = useState("Cargando datos financieros…");
  const [canDiscardPendingChanges, setCanDiscardPendingChanges] = useState(false);
  const [busy, setBusy] = useState(false);
  const localRef = useRef(state);
  const remoteRef = useRef<FinancialData | null>(null);
  const connectedRef = useRef(false);
  const readyRef = useRef(false);
  const healthyRef = useRef(false);
  const busyRef = useRef(false);
  const maintenanceRef = useRef(false);
  const initializedRef = useRef(false);
  const generation = useRef(0);
  const serial = useRef<Promise<unknown>>(Promise.resolve());

  const exclusive = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    const result = serial.current.then(fn, fn);
    serial.current = result.catch(() => undefined);
    return result;
  }, []);
  const report = useCallback((status: UseFinancialDataResult["syncState"], message: string) => {
    setSyncState(status); setSyncMessage(message);
  }, []);
  const publish = useCallback((next: LocalFinancialState) => {
    localRef.current = next; setState(next);
  }, []);
  const setAvailable = useCallback((available: boolean) => {
    readyRef.current = available; setReady(available); setWritable(available && healthyRef.current && (offlineOnly || !navigator.onLine || remoteRef.current !== null));
  }, [offlineOnly]);
  const storageError = useCallback((reason: unknown) => {
    healthyRef.current = false; setWritable(false);
    const message = `Almacenamiento local no disponible. No se guardarán cambios nuevos. ${syncErrorDetails(reason)}`;
    report("error", message); appendSyncLog("Presupuesto", "error", message);
  }, [report]);
  // All callers serialize changes through exclusive(). Local edits/queue changes
  // are published only after a durable commit; remote snapshots can still render
  // if the cache write fails. A read failure must never overwrite an unknown queue.
  const persistAndPublish = useCallback(async (next: LocalFinancialState, cacheOnly = false) => {
    if (!healthyRef.current) {
      if (cacheOnly) { publish(next); return; }
      throw new Error("No hay almacenamiento local disponible. Restablece este dispositivo o vuelve a abrir la aplicación.");
    }
    try { await persistFinancialState(next, cacheOnly); }
    catch (reason) {
      storageError(reason);
      if (cacheOnly) { publish(next); return; }
      throw new Error("No se guardó el cambio: falló el almacenamiento local.");
    }
    publish(next);
  }, [publish, storageError]);

  const showStatus = useCallback(() => {
    if (!healthyRef.current) return;
    if (!readyRef.current) { report("connecting", "Esperando datos financieros de Firebase…"); return; }
    if (localRef.current.pendingOperations.some(op => op.status === "blocked")) {
      report("error", "Hay cambios bloqueados. Puedes descartarlos o reintentar manualmente en Configuración.");
    } else if (offlineOnly || !connectedRef.current || !remoteRef.current || !navigator.onLine) {
      report("offline", "Datos locales · sin confirmación actual de Firebase.");
    } else if (!localRef.current.pendingOperations.length) {
      report("synced", "Sincronizado");
    } else report("saving", "Cambios pendientes de sincronizar…");
  }, [offlineOnly, report]);

  const syncQueue = useCallback(async (forceBlocked = false, onlyId?: string) => {
    if (busyRef.current || !initializedRef.current || !healthyRef.current || offlineOnly || !connectedRef.current || !remoteRef.current || !navigator.onLine) return;
    if (!localRef.current.pendingOperations.length || (localRef.current.pendingOperations[0].status === "blocked" && !forceBlocked)) { showStatus(); return; }
    busyRef.current = true; setBusy(true);
    const session = generation.current;
    try {
      while (generation.current === session && connectedRef.current && navigator.onLine && healthyRef.current) {
        const op = localRef.current.pendingOperations[0];
        if (!op || (onlyId && op.id !== onlyId) || (op.status === "blocked" && !forceBlocked)) break;
        report("saving", "Sincronizando datos financieros…");
        let diagnostic: FinancialConflictDiagnostic | undefined;
        try {
          const { database } = getAuthenticatedFirebaseServices();
          const root = ref(database, FINANCIAL_ROOT_PATH);
          let confirmed: FinancialData;
          if (op.replaceRoot) {
            // A replacement is an explicitly confirmed legacy operation, never an initialization.
            await set(root, toFirebaseCompatibleValue(op.replaceRoot));
            confirmed = normalizeFinancialData(op.replaceRoot);
          } else {
            const result = await runTransaction(root, currentValue => {
              diagnostic = undefined;
              if (!currentValue || currentValue.schemaVersion !== 1) {
                diagnostic = { code: "missing-root", message: "Firebase no devolvió una base válida durante la transacción. No se confirmó el cambio.", paths: [] };
                return undefined;
              }
              const current = normalizeFinancialData(currentValue);
              const requested = { ...op, updates: toFirebaseCompatibleValue(op.updates) };
              diagnostic = diagnosePendingOperation(current, requested) ?? undefined;
              if (diagnostic) return undefined;
              const reconciled = reconcileVersionedUpdates(current, requested.updates);
              if (reconciled.conflict) { diagnostic = reconciled.diagnostic; return undefined; }
              return toFirebaseCompatibleValue(applyFinancialUpdates(current, reconciled.updates));
            }, { applyLocally: false });
            if (!result.committed) throw new Error(diagnostic?.message || "Firebase no confirmó la transacción. Revisa los detalles antes de reintentar.");
            confirmed = normalizeFinancialData(result.snapshot.val());
          }
          if (generation.current !== session) break;
          await exclusive(async () => {
            // If the acknowledgement cannot be persisted, stop retries and retain the durable outbox.
            remoteRef.current = confirmed;
            const pendingOperations = localRef.current.pendingOperations.filter(item => item.id !== op.id);
            await persistAndPublish({ data: applyPendingFinancialOperations(confirmed, visibleOperations(pendingOperations)), pendingOperations });
          });
          forceBlocked = false;
        } catch (reason) {
          if (generation.current !== session || !healthyRef.current) break;
          const details = syncErrorDetails(reason);
          appendSyncLog("Presupuesto", "error", details);
          if (isRetryableFinancialSyncError(reason)) { report("offline", `Pendiente de sincronizar: ${details}`); break; }
          try {
            await exclusive(async () => {
              const current = localRef.current;
              const pendingOperations = current.pendingOperations.map(item => item.id === op.id
                ? { ...item, status: "blocked" as const, blockedAt: new Date().toISOString(), lastError: details, diagnostic } : item);
              await persistAndPublish({ data: remoteRef.current ? applyPendingFinancialOperations(remoteRef.current, visibleOperations(pendingOperations)) : current.data, pendingOperations });
            });
          } catch { /* storageError already surfaced */ }
          if (healthyRef.current) report("error", `Cambio bloqueado: ${details}`);
          break;
        }
      }
      if (generation.current === session && healthyRef.current && !localRef.current.pendingOperations.length) showStatus();
    } finally {
      busyRef.current = false; setBusy(false);
    }
  }, [exclusive, offlineOnly, persistAndPublish, report, showStatus]);

  const retrySync = useCallback(async () => {
    if (localRef.current.pendingOperations[0]?.status === "blocked" && !window.confirm("Este cambio estaba bloqueado. ¿Intentar enviarlo a Firebase? Si no quieres conservarlo, usa Descartar pendientes de Presupuesto.")) return;
    await syncQueue(true);
  }, [syncQueue]);

  const retryPendingOperation = useCallback(async (id: string) => {
    const head = localRef.current.pendingOperations[0];
    if (head?.id !== id) throw new Error("Resuelve primero los cambios anteriores de la cola.");
    if (head.replaceRoot) throw new Error("Un reemplazo completo requiere el flujo de recuperación original.");
    if (busyRef.current || !initializedRef.current || !healthyRef.current || offlineOnly || !connectedRef.current || !remoteRef.current || !navigator.onLine) throw new Error("Conecta Firebase y espera a que termine la sincronización.");
    await syncQueue(true, id);
    if (localRef.current.pendingOperations.some(item => item.id === id)) throw new Error("El cambio sigue pendiente. Revisa el motivo actualizado.");
  }, [offlineOnly, syncQueue]);

  // The global reviewControl version links queued operations in order. Never
  // discard an earlier entry while retaining later entries built on top of it.
  const discardPendingOperation = useCallback(async (id: string) => {
    if (busyRef.current || !initializedRef.current || !healthyRef.current || offlineOnly || !connectedRef.current || !remoteRef.current || !navigator.onLine) throw new Error("Conecta Firebase y espera a que termine la sincronización.");
    busyRef.current = true; maintenanceRef.current = true; setBusy(true);
    try {
      await exclusive(async () => {
        const current = localRef.current;
        if (current.pendingOperations.at(-1)?.id !== id) throw new Error("Hay cambios posteriores que pueden depender de este. Descártalos primero o utiliza el descarte de toda la cola.");
        const { database } = getAuthenticatedFirebaseServices();
        const snapshot = await get(ref(database, FINANCIAL_ROOT_PATH));
        if (!connectedRef.current || !snapshot.exists() || snapshot.val()?.schemaVersion !== 1) throw new Error("No se pudo confirmar Firebase. No se descartó nada.");
        const confirmed = normalizeFinancialData(snapshot.val());
        const pendingOperations = current.pendingOperations.filter(item => item.id !== id);
        remoteRef.current = confirmed;
        await persistAndPublish({ data: applyPendingFinancialOperations(confirmed, visibleOperations(pendingOperations)), pendingOperations });
        showStatus();
        appendSyncLog("Presupuesto", "info", "Cambio individual descartado únicamente de la cola local.");
      });
    } finally { busyRef.current = false; maintenanceRef.current = false; setBusy(false); }
  }, [exclusive, offlineOnly, persistAndPublish, showStatus]);

  // One destructive LOCAL action, no Firebase writes. Require a confirmed online
  // snapshot and stop the queue before reading it. No in-flight write can be undone.
  const resetLocalDevice = useCallback(async (): Promise<number> => {
    if (busyRef.current || !initializedRef.current || offlineOnly || !navigator.onLine || !connectedRef.current || !remoteRef.current) throw new Error("Espera a que Firebase esté conectado y no haya una escritura en curso.");
    busyRef.current = true; maintenanceRef.current = true; setBusy(true);
    try {
      return await exclusive(async () => {
        const { database } = getAuthenticatedFirebaseServices();
        const snapshot = await get(ref(database, FINANCIAL_ROOT_PATH));
        if (!connectedRef.current || !snapshot.exists() || snapshot.val()?.schemaVersion !== 1) throw new Error("No se pudo confirmar una copia válida en Firebase. No se descartó nada.");
        const confirmed = normalizeFinancialData(snapshot.val());
        const count = localRef.current.pendingOperations.length;
        await discardStoredFinancialState();
        healthyRef.current = true;
        remoteRef.current = confirmed;
        publish({ data: confirmed, pendingOperations: [] });
        // Queue was already deleted durably. A cache error cannot restore it.
        try { await persistFinancialState(localRef.current, true); }
        catch (reason) { storageError(reason); }
        setAvailable(true); showStatus();
        appendSyncLog("Presupuesto", "info", `${count} cambios locales descartados. Datos recargados de Firebase; no se escribió en la nube.`);
        return count;
      });
    } finally { busyRef.current = false; maintenanceRef.current = false; setBusy(false); }
  }, [exclusive, offlineOnly, publish, setAvailable, showStatus, storageError]);

  const compactSharedHistory = useCallback(async (): Promise<void> => {
    if (busyRef.current || !healthyRef.current || !remoteRef.current || !connectedRef.current || offlineOnly || localRef.current.pendingOperations.length) throw new Error("Se requiere conexión y cero cambios pendientes antes de compactar.");
    busyRef.current = true; maintenanceRef.current = true; setBusy(true);
    try {
      await exclusive(async () => {
      if (localRef.current.pendingOperations.length) throw new Error("Hay cambios locales pendientes.");
      const { database } = getAuthenticatedFirebaseServices();
      const result = await runTransaction(ref(database, FINANCIAL_ROOT_PATH), raw => {
        if (!raw || raw.schemaVersion !== 1) return undefined;
        const compacted = compactStoredFingerprints(raw);
        if (compacted === raw) return undefined;
        return toFirebaseCompatibleValue({ ...compacted, reviewControl: reviewMeta(user.uid, raw.reviewControl) });
      }, { applyLocally: false });
      if (result.committed) appendSyncLog("Presupuesto", "success", "Firmas históricas compactadas sin cambiar saldos ni estados de cierre.");
      else if (!result.snapshot.exists()) throw new Error("No se pudo confirmar la base compartida.");
      });
    } finally { busyRef.current = false; maintenanceRef.current = false; setBusy(false); }
  }, [exclusive, offlineOnly, user.uid]);

  const queueOperation = useCallback(async (build: (current: FinancialData) => FinancialPendingOperation | null) => {
    await exclusive(async () => {
      if (maintenanceRef.current) throw new Error("Hay una operación de recuperación en curso.");
      if (!initializedRef.current || !readyRef.current || !healthyRef.current || (!offlineOnly && navigator.onLine && !remoteRef.current)) throw new Error("Los datos financieros no están disponibles para guardar.");
      if (localRef.current.pendingOperations.some(item => item.status === "blocked")) throw new Error("Resuelve o descarta los cambios bloqueados antes de registrar otros.");
      const current = localRef.current;
      const op = build(current.data);
      if (!op) return;
      const operation = migratePendingFinancialOperation(op);
      const next = { data: operation.replaceRoot ? normalizeFinancialData(operation.replaceRoot) : applyFinancialUpdates(current.data, operation.updates), pendingOperations: [...current.pendingOperations, operation] };
      await persistAndPublish(next);
      showStatus();
    });
    void syncQueue();
  }, [exclusive, offlineOnly, persistAndPublish, showStatus, syncQueue]);

  const commitUpdates = useCallback(async (updates: Record<string, unknown>) => {
    if (!Object.keys(updates).length) return;
    await queueOperation(current => ({ id: createId(), createdAt: new Date().toISOString(), status: "pending",
      updates: prepareReviewedUpdates(current, updates, user.uid, { warn: message => window.alert(message), confirm: message => window.confirm(message) }) }));
  }, [queueOperation, user.uid]);

  const replaceData = useCallback(async (replacement: FinancialData) => {
    await queueOperation(() => ({ id: createId(), createdAt: new Date().toISOString(), updates: {}, replaceRoot: normalizeFinancialData(replacement), status: "pending" }));
  }, [queueOperation]);

  useEffect(() => {
    const session = ++generation.current;
    let stopData: Unsubscribe | undefined, stopConnection: Unsubscribe | undefined;
    const active = () => generation.current === session;
    connectedRef.current = false; remoteRef.current = null; initializedRef.current = false;
    setCanDiscardPendingChanges(false);
    const start = async () => {
      try {
        const saved = await loadFinancialStorage();
        if (!active()) return;
        healthyRef.current = true;
        publish(saved || emptyState()); setAvailable(Boolean(saved) && (offlineOnly || !navigator.onLine));
      } catch (reason) {
        if (!active()) return;
        // Preserve legacy data for inspection; do not replay or persist an unknown queue.
        const saved = readLocalFinancialState();
        publish(saved); storageError(reason); setAvailable(false);
      }
      initializedRef.current = true;
      if (offlineOnly) { showStatus(); return; }
      try {
        const { database } = getAuthenticatedFirebaseServices();
        stopConnection = onValue(ref(database, ".info/connected"), snapshot => {
          if (!active()) return;
          connectedRef.current = snapshot.val() === true;
          setCanDiscardPendingChanges(Boolean(connectedRef.current && remoteRef.current));
          if (!busyRef.current) showStatus();
          if (connectedRef.current) void syncQueue();
        });
        stopData = onValue(ref(database, FINANCIAL_ROOT_PATH), snapshot => {
          if (!active()) return;
          if (!snapshot.exists() || snapshot.val()?.schemaVersion !== 1) {
            remoteRef.current = null; setCanDiscardPendingChanges(false); setAvailable(false);
            report("error", "Firebase no devolvió una base financiera válida. No se inicializará ni reemplazará automáticamente."); return;
          }
          const confirmed = normalizeFinancialData(snapshot.val());
          void exclusive(async () => {
            if (!active()) return;
            remoteRef.current = confirmed;
            const pendingOperations = localRef.current.pendingOperations;
            // Blocked legacy operations are visible in the diagnostics but never
            // overlaid on the confirmed balances after this recovery upgrade.
            const visible = visibleOperations(pendingOperations);
            await persistAndPublish({ data: applyPendingFinancialOperations(confirmed, visible), pendingOperations }, true);
            if (!active()) return;
            setAvailable(true); setCanDiscardPendingChanges(connectedRef.current);
            if (!busyRef.current) showStatus();
          }).then(() => { if (active()) void syncQueue(); }).catch(reason => { if (active()) storageError(reason); });
        }, reason => { if (active()) report("error", `No se pudieron cargar los datos compartidos: ${syncErrorMessage(reason)}`); });
      } catch (reason) { if (active()) report("error", syncErrorMessage(reason)); }
    };
    void start();
    return () => { ++generation.current; connectedRef.current = false; stopData?.(); stopConnection?.(); };
  }, [exclusive, offlineOnly, persistAndPublish, publish, report, setAvailable, showStatus, storageError, syncQueue, user.uid]);

  useEffect(() => {
    const retry = () => { if (!offlineOnly) void syncQueue(); };
    const visible = () => { if (document.visibilityState === "visible") retry(); };
    window.addEventListener("online", retry); document.addEventListener("visibilitychange", visible);
    return () => { window.removeEventListener("online", retry); document.removeEventListener("visibilitychange", visible); };
  }, [offlineOnly, syncQueue]);

  return { data: state.data, ready, writable, busy, syncState, syncMessage,
    pendingOperations: state.pendingOperations, confirmedData: remoteRef.current, retryPendingOperation, discardPendingOperation, pendingCount: state.pendingOperations.length,
    blockedCount: state.pendingOperations.filter(item => item.status === "blocked").length,
    canDiscardPendingChanges, commitUpdates, replaceData, retrySync,
    discardPendingChanges: resetLocalDevice, resetLocalDevice, compactSharedHistory };
};
