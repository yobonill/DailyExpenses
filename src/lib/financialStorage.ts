import type { FinancialData, FinancialPendingOperation, LocalFinancialState } from "../models/finance";
import { FINANCIAL_STATE_KEY, migrateLocalFinancialState } from "./financialState";

const DB_NAME = "dailyExpenses.budget.storage.v2";
const KEY = "current";
const CACHE = "financialCache";
const QUEUE = "pendingOperations";
let opening: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  if (!opening) {
    opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(CACHE);
        request.result.createObjectStore(QUEUE);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("Cierra otras pestañas de Daily Expenses para actualizar el almacenamiento."));
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); opening = undefined; };
        resolve(db);
      };
    }).catch(reason => { opening = undefined; throw reason; });
  }
  return opening;
}
const completed = (tx: IDBTransaction): Promise<void> => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onabort = () => reject(tx.error || new Error("No se pudo guardar en IndexedDB."));
  tx.onerror = () => reject(tx.error || new Error("Error de almacenamiento local."));
});
const resultOf = <T>(request: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

async function readStoredState(): Promise<{ data?: FinancialData; pending?: FinancialPendingOperation[] }> {
  const db = await openDatabase();
  const tx = db.transaction([CACHE, QUEUE], "readonly");
  const [data, pending] = await Promise.all([
    resultOf(tx.objectStore(CACHE).get(KEY)), resultOf(tx.objectStore(QUEUE).get(KEY)), completed(tx),
  ]);
  return { data, pending };
}

// Both stores commit in one transaction for local mutations. A remote-only
// cache update can be persisted without rewriting the durable outbox.
export async function persistFinancialState(state: LocalFinancialState, cacheOnly = false): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(cacheOnly ? [CACHE] : [CACHE, QUEUE], "readwrite");
  const done = completed(tx);
  try {
    tx.objectStore(CACHE).put(state.data, KEY);
    if (!cacheOnly) tx.objectStore(QUEUE).put(state.pendingOperations, KEY);
  } catch (reason) {
    tx.abort(); await done.catch(() => undefined); throw reason;
  }
  await done;
}

// Clear the durable outbox AND invalidate its optimistic cache atomically.
// Rebuilding the confirmed cache is independent, so quota cannot prevent discard.
export async function discardStoredFinancialState(): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction([CACHE, QUEUE], "readwrite");
  const done = completed(tx);
  try {
    tx.objectStore(CACHE).delete(KEY);
    tx.objectStore(QUEUE).delete(KEY);
    // An empty queue marker prevents importing a leftover legacy key again.
    tx.objectStore(QUEUE).put([], KEY);
  } catch (reason) {
    tx.abort(); await done.catch(() => undefined); throw reason;
  }
  await done;
  try { localStorage.removeItem(FINANCIAL_STATE_KEY); } catch { /* IDB is authoritative after migration */ }
}

let loading: Promise<LocalFinancialState | null> | undefined;
export function loadFinancialStorage(): Promise<LocalFinancialState | null> {
  // StrictMode and offline-startup checks share the initial migration.
  if (!loading) loading = load().finally(() => { loading = undefined; });
  return loading;
}
async function load(): Promise<LocalFinancialState | null> {
  const stored = await readStoredState();
  if (stored.pending !== undefined || stored.data !== undefined) {
    // IDB is authoritative after a completed migration, even if a legacy key remains.
    try { localStorage.removeItem(FINANCIAL_STATE_KEY); } catch { /* IDB is authoritative after migration */ }
    if (!stored.data) {
      if (stored.pending?.length) throw new Error("Hay cambios locales sin una copia financiera válida.");
      return null;
    }
    return migrateLocalFinancialState({ data: stored.data, pendingOperations: stored.pending || [] });
  }
  const raw = localStorage.getItem(FINANCIAL_STATE_KEY);
  if (!raw) return null;
  const legacy = JSON.parse(raw) as LocalFinancialState;
  if (!legacy.data || !Array.isArray(legacy.pendingOperations)) throw new Error("La copia local anterior no es válida.");
  const migrated = migrateLocalFinancialState(legacy);
  // Never automatically upload legacy operations during the recovery upgrade.
  migrated.pendingOperations = migrated.pendingOperations.map(op => ({ ...op, status: "blocked", lastError: "Pendiente anterior a la recuperación. Descártalo o confirma el reintento manual." }));
  await persistFinancialState(migrated);
  try { localStorage.removeItem(FINANCIAL_STATE_KEY); } catch { /* IDB is authoritative after migration */ }
  return migrated;
}

export async function hasFinancialCache(): Promise<boolean> {
  try { return Boolean(await loadFinancialStorage()); } catch { return false; }
}
