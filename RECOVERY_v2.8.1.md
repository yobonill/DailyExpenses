# Daily Expenses v2.8.1 — storage recovery source patch

## Install and validate before deploying

This ZIP is an overlay for the supplied v2.8.0 source tree. Extract at the existing project root and replace matching files. Keep existing backups, config, Firebase rules, and deployment workflow. The original `dist/` is stale: **do not deploy it**. Run:

```sh
npm ci
npm test
npm run build
```

The actual Vite build and full Vitest suite could not be run in the delivery environment: npm packages were not cached, and DNS access to registry.npmjs.org was unavailable. Do not treat this as a validated production release until those commands and the integration checks below pass. No changes were made to live Firebase or to the phones.

Optional dedicated storage regression (does not connect to Firebase): use a new disposable browser profile and run `npx vite --host 127.0.0.1 --port 42873 --strictPort`, then open `http://127.0.0.1:42873/tests/recovery/storage-check.html`. The page uses the actual IndexedDB adapter and synthetic data. It fills localStorage, migrates six queued operations, verifies separation of stores and unrelated keys, tests a 12 MiB cache, simulates an atomic transaction failure, and tests reset. Do not run this harness on the live site or an origin containing real finance data. Browser navigation was blocked by the delivery environment, so this harness was not executed here.

## Recovery sequence

1. Keep both supplied JSON exports unchanged. Close all old application tabs and installed PWA instances on all devices. Keep the wife's old app closed/offline; opening the old version online can still submit old pending operations. Do not use shared backup restore.
2. Build and test v2.8.1 and deploy through the existing workflow. Check the version in Configuración on each device before doing any financial actions. The first v2.8.1 load migrates the financial cache and queue to IndexedDB and blocks all pre-upgrade pending operations. It never deletes those operations until deliberate discard. If the old application sends them before the new code loads, no client-side recovery can undo that remote write automatically.
3. On the wife's updated device, go to Configuración → Diagnóstico de sincronización → **Restablecer datos de este dispositivo** (or **Descartar pendientes de Presupuesto**). Wait until Firebase is connected and no financial write is in progress. Confirm the action. Do not press retry on blocked changes you intend to discard. This resets the financial cache and outbox only, then loads the confirmed shared data. The legacy Gastos diarios compatibility queue has its own separate discard button; neither action deletes other apps' storage or writes a shared restore.
4. On the user's updated phone, confirm there are no pending changes and that account balances and historical transactions match the computer. Use the same local reset if necessary.
5. After all devices are on the new release and have zero intended pending changes, from the computer use **Compactar firmas históricas compartidas** in Configuración. This is a transactional migration of existing fingerprint fields; it advances the existing reviewControl version for the Firebase rules. Normal financial transactions also write compact signatures, so older clients must remain closed throughout the rollout. Check actual counts and balances against the safety backup. Do not reimport either original JSON to perform compaction.
6. Reopen both phones; verify balances, month history, pending count, and most recent closure. Test new financial entry and two-device convergence on a separate test Firebase dataset before production use. A missing/invalid shared financial root is now surfaced as an error rather than auto-created from an empty or local cache. An intentionally new database must be initialized explicitly, not by this recovery patch.

## Changes

- New app-scoped IndexedDB database `dailyExpenses.budget.storage.v2` with separate cache and pending-operation stores, atomic local mutations, and migration of the legacy financial localStorage key only after a successful durable commit.
- Legacy pending financial changes are blocked on migration and require explicit retry or discard. Confirmed remote records are shown rather than overlaying blocked changes or dependent later entries. Conflicting operations remain blocked instead of being silently removed.
- Local writes require an initialized, writable state. Remote data can render even when cache persistence fails; in that case new changes are blocked and diagnostics explain why. No automatic seeding of a missing Firebase root. Legacy expense read refresh also publishes remote data if its local cache write fails.
- Device-only reset reads the shared dataset, atomically clears financial queue and invalidates the optimistic cache, then rebuilds the confirmed cache independently. If rebuilding the cache fails, the cleared outbox stays cleared and the application reports a storage error. No `localStorage.clear()`, shared restore, or unrelated storage deletion.
- SHA-256 fingerprint encoding replaces giant serialized closing snapshots with a 71-character tagged digest. The existing fingerprintVersion 1/2 canonicalization and cutoff rules are unchanged. Migration hashes each original stored signature, **not current financial data**. Audit entries retain their record metadata, balances, and other before/after values; only embedded closing fingerprint strings are compacted. Full original fingerprint strings cannot be recovered from the digest; retain the supplied safety exports if that raw snapshot history is ever needed.
- Existing JSON backups normalize old signatures when loaded; existing Firebase rules and schema version 1 are retained. Shared compaction is explicit rather than automatically running a standalone migration during every startup.
- Settings shows compact JSON sizes for cache and queue and the browser's approximate origin-wide storage estimate; service worker shell cache version advanced from v29 to v30.

## Verification performed on the supplied snapshots (read only)

The original and new canonicalization/review logic were compiled with available global TypeScript, then evaluated against both provided December 5 exports. SHA-256 was compared to Node's crypto for empty, ASCII, Unicode, and one-million-character inputs. All matched. The core financial/storage/domain TypeScript modules typechecked. Changed TS/TSX files passed syntax transpilation; financial and legacy synchronization hooks typechecked against temporary interface stubs (not the real React/Firebase dependencies).

| Financial root (compact UTF-8 JSON) | Original bytes | Compacted bytes |
|---|---:|---:|
| Firebase export | 4,104,294 | 1,451,270 |
| Computer backup | 4,112,016 | 1,458,992 |

For each export: seven stored closings and three embedded audit fingerprints changed (ten fingerprint fields total). All other financial-root values were unchanged by the pure compaction helper; all calculated closing balances were identical before/after; every original review result was preserved (six historical closing records already had mismatches, and the latest November Q1 closing did not). Compaction was idempotent. On live manual compaction, reviewControl also advances intentionally. These are snapshot tests, not proof of successful live sync.

## Required release gate / remaining risks

- Run full build and Vitest, including `closingDigest.test.ts`.
- Run the disposable browser harness; repeat on the intended Android Chrome/PWA browsers if possible.
- With a test Firebase project: simulate six legacy pending financial changes and a full localStorage, verify no automatic upload from the migrated queue, reset, restart, compare both users, test offline edits and reconnect, verify queue acknowledgement failure and conflicts, test backup restore, verify stale/missing root cannot be replaced automatically, and test compaction under a concurrent update.
- Check the latest valid closing is not reopened, and existing stale records are not falsely reconciled. Verify historical reports and unrelated TaskFollower storage remain untouched.
- Use one active Daily Expenses tab/window per browser profile until same-profile concurrent-tab outbox coordination has been tested. The current patch serializes operations within one app session; it does not add a cross-tab locking protocol. Firebase still reads/writes the complete financial root (as before); future period-scoped reads remain a scalability improvement.
