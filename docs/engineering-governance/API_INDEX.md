# API Index

## Host installation and discovery

- ST owns discovery of the root manifest; this precedes Loom Core/UI execution. A local source path is not an installable module URL or an HTTP Git repository URL. Install the complete repository into the active host's user extension directory (configured dataRoot + user + extensions) or global third-party directory; preserve the root manifest.
- A Windows directory junction is supported by the verified ST 1.19.1 discovery/static routes. Follow the actual launcher's working directory and dataRoot; do not infer the server root from the folder containing its launcher. Same-name user installs take precedence over global installs. A junction also makes host Git update/branch operations act on the linked source repository.
- After install, use the host's native discovery endpoint and manifest/UI/Core/Host HTTP responses, then check `LoomUI.isReady()` and both launchers. Wait for the host initialization overlay to naturally finish before coordinate interaction; Loom can become ready before the rest of ST.
- 2026-12-11 local installation: ST 1.19.1 at 127.0.0.1:8100, `D:\APP\SillyTavern-1.19.1\data\default-user\extensions\Loom` → `E:\DSH\Loom`; runtime/API were 0.44.0 when that deployment repair was verified; current version is listed below. This is deployment state, not a path hard-coded into the runtime. See [CHG-20261211-056](history/recent/CHG-20261211-056.md) and [installation instructions](../../README.md).

## Public Runtime API (`globalThis.Loom`)

Defined in `Loom Core/index.js` with generic execution in `Loom Core/capabilities.js` and owned revisions in `Loom Core/state-revisions.js` (runtime version 0.53.0).

- `registerExtension({ id, name, version?, description?, author?, declaredId?, content?, contentHash? })`: register an extension identity. `id` is the runtime-unique instance id; `author` + `declaredId` form the stable declared identity (`declaredId` defaults to `id`, `author` defaults to none). `content` is fingerprinted into `contentHash` unless a matching `contentHash` is supplied.
- `registerCapability(extensionId, { id, name, description?, input?, output?, permissions?, servicePermissions?, contractVersion?, effects?, hostCompatibility?, errors?, compatibility?, execute })`: register a public capability for a registered extension. `execute(input, context)` must be a function. Schemas use the subset below; public input/output must be JSON data even without schemas. Permission declarations never grant access. Metadata and compatibility rules are described below.
- `listExtensions()`: return copies of registered extension metadata, including `author`, `declaredId`, `identityKey`, and `contentHash`.
- `computeContentHash(content)`: deterministic `fnv1a64:...` fingerprint for a string or JSON-like value. This is duplicate-detection metadata, not a signature or security boundary.
- `checkInstall(candidate)`: compare a proposed install (`id`, `name`, `author?`, `declaredId?`, `version?`, `content?`, `contentHash?`) against registered extensions without registering. Resolves to `{ status: 'new'|'duplicate'|'conflict', reason, identity, contentHash, idTaken, matches }`. Same identity with matching hashes is `duplicate`; same identity with different or missing hashes is `conflict`.
- `listIdentityGroups()`: group registered extensions by declared identity, marking each group `single`, `duplicate`, or `conflict`.
- `listIdentityConflicts()`: return only conflict groups for user-facing warnings.
- `listCapabilities(extensionId?)`: return copied public descriptors, including schemas, permissions, servicePermissions, contractVersion, effects, hostCompatibility, errors and compatibility; never executable handlers. A listed entry may be unavailable; inspect before use and handle call failures.
- `executeCapability(extensionId, capabilityId, input, options = {})`: return a Promise of `{ success: true, data }` or `{ success: false, error: { code, message, details? } }`. Options: `caller` (legacy, defaults to target), exact `contractVersion`, `signal: AbortSignal`, `timeoutMs` (integer 1–2147483647). A thrown string `error.code` is retained; other exceptions become `EXECUTION_FAILED`. Prefer a bound client at an extension entry point and `context.call` inside handlers.
- `inspectCapability(extensionId, capabilityId, options = {})`: synchronous success/failure envelope. Success data is the public descriptor plus extensionId; rejection explains missing capability/caller, unavailable provider/caller, incompatible contract or denied permission. This is a point-in-time check, not a reservation or automatic provider selection.
- `createCapabilityClient(owner)` synchronously creates a frozen client during activation or while the owner is active and healthy or unmanaged. It exposes `signal`, `call(target, capabilityId, input, options = {})`, `inspect(target, capabilityId, options = {})`, `getState(key)`, `setState(key, value)`, `deleteState(key)` and `openVersionedState(key, options?)`. Call and inspect bind the current registration generation and ignore a supplied caller override. State access is synchronous and copies JSON. Missing keys read as undefined. Invalid data throws `INVALID_STATE`. An unavailable owner throws `CALLER_UNAVAILABLE`. A stopped generation never revives.
- `grantPermission(extensionId, permission)` / `revokePermission(extensionId, permission)` / `checkPermission(extensionId, permission)` / `listPermissions(extensionId?)`: manage the grant table. `listPermissions()` returns `[{ extensionId, permissions: string[] }]` sorted; grants are dropped by default when the extension is unregistered. `{ preserveData: true }` keeps them for the same extension id to restore on re-registration. See "Permissions" below for the boundary.
- `requestPermission(extensionId, permission, { reason? })`: ask for a grant instead of failing silently. Resolves to `{ requestId, status }` where `status` is `pending`, `granted` (already held — no prompt), and `requestId` is `null` in that case. Requesting the same pair twice reuses the open request instead of stacking prompts. Asking never grants anything. `reason` is truncated to 500 characters. Emits `core:permission:requested` with `{ request: { id, extensionId, permission, reason, requestedAt } }`.
- `listPermissionRequests()`: return the open requests as `[{ id, extensionId, permission, reason, requestedAt }]` sorted by extension then permission.
- `resolvePermissionRequest(requestId, { approved })`: answer a request. Returns `{ requestId, status }` with `status` `granted`, `denied`, or `unknown` (a stale id from a surface that raced another one is reported, not thrown). Granting goes through the same path as `grantPermission`, so the decision is persisted by the store. Emits `core:permission:resolved` with `{ requestId, extensionId, permission, status }`.
- `setPermissionStore(store | null)`: attach an optional persistent store for the grant table. `store` must provide `load()` (returning a grant snapshot) and `save(grants)`; Core owns the table and the store only decides where the snapshot lives. Attaching a store restores the snapshot: grants for already-registered extensions apply immediately, the rest apply when their extension registers, so install order does not matter. Malformed entries are dropped, and a throwing store is reported but never breaks the in-memory table. Passing `null` detaches without clearing the table.

### Capability composition, data and cancellation (0.44.0)

- Identity is the explicit pair (provider extensionId, capabilityId). Package version and contractVersion are separate. Contract versions are positive safe integers, default 1; a supplied version must match exactly. No semver ranges, automatic fallback or provider election.
- Effects are a non-empty array of pure/read/write/generate/unknown, default ['unknown']; pure cannot be combined with another effect. hostCompatibility is an optional string (default empty). Effects, hostCompatibility, declared errors and legacy compatibility are author metadata; only the exact contract version is enforced.
- Every public input and output is copied as finite JSON data: null, string, boolean, finite number, plain object or dense array. Undefined input becomes null; undefined output is invalid. Functions, DOM/host instances, bigint, symbols, sparse/extra-property arrays, accessors, cycles, non-finite numbers and data deeper than 128 are rejected. Output and error details cannot retain private mutable references. Global state APIs keep their existing local-value semantics; bound/context state methods require JSON.
- Handler context: caller (immediate requester), origin (root requester), target, capabilityId, requestId (page-scoped correlation), callChain (frozen frames { caller, target, capabilityId, contractVersion }), capabilityPermissions, servicePermissions, signal, assertActive(), hasPermission(permission), call(nextTarget, nextCapability, nextInput, nextOptions = {}), getState(key), setState(key, value), deleteState(key). Context state belongs to the executing target. hasPermission checks all known request principals. context.call supplies provenance internally and ignores a caller override; the same pair repeated on a chain fails CALL_CYCLE, and the maximum is 32 frames.
- Bind a client in activate for UI/timer entry points. Inside a capability use context.call, not a fresh client/global executeCapability: those start a new root and cannot preserve the parent's chain. Arbitrary caller/origin/chain data supplied as input never establishes provenance. Returning a child failure envelope directly would make it successful outer data; explicitly throw a coded error or return a documented business degradation.
- Healthy active/unmanaged providers accept calls; an activating provider permits self-call only. A healthy provider can be used by an activating caller. Inactive/failed/loaded providers and unhealthy dependency chains reject. Dependency loss, stop, failure, unload, registration replacement or required permission revocation cancels affected running calls; caller signal and timeout also cancel. The request signal is aborted when a call closes, including success. A stale handler cannot use context.call/state/assertActive or return late success. A client signal ends with its owner generation.
- assertActive throws CALL_CANCELLED when the request has closed. Adapters must recheck after awaits and before further side effects. This cannot interrupt synchronous loops, arbitrary JavaScript, host operations already submitted, or deliberate use of unrestricted globals; no rollback of committed host/network writes is promised.
- Error codes include INVALID_OPTIONS, INVALID_ID, CAPABILITY_NOT_FOUND, CALLER_NOT_FOUND, CALLER_UNAVAILABLE, PROVIDER_UNAVAILABLE, CONTRACT_INCOMPATIBLE, PERMISSION_DENIED, CALL_CYCLE, CALL_DEPTH_EXCEEDED, INVALID_INPUT, INVALID_OUTPUT, EXECUTION_FAILED, CALL_CANCELLED and CALL_TIMEOUT. Permission details contain missing (union), denied [{ extensionId, missing }] for operation grants, and serviceMissing for direct-caller service grants.
- core:capability:completed is emitted asynchronously only after a handler was entered and its context closed. Payload: { requestId, origin, caller, target, capabilityId, contractVersion, durationMs, success, errorCode }; successful errorCode is null. It omits input, output, chat content, secrets and error details. Pre-execution rejection does not emit completion; consumers must inspect the returned envelope. Core does not persist diagnostics.

### Extension Loading and Lifecycle

`Loom Core/loader.js` adds a manifest-driven layer on top of `registerExtension`. Loading and activation are deliberately separate: loading only validates and registers identity, activation runs extension code.

- `loadExtension(manifest)`: validate `{ id, name, version?, description?, author?, declaredId?, entry?, dependencies?, permissions?, activate?, deactivate?, content? }` and register identity without running code. Malformed/duplicate/self-dependent manifests throw. Returns `{ id, name, version, state, entry, dependencies, missingDependencies, permissions, error }`, initially loaded; emits `core:extension:loaded`.
- `activateExtension(id)`: check healthy dependencies and checkpoint owner data before requesting declared permissions and running synchronous `activate({ id, name, version })`. Store/dependency snapshot failures skip the hook. Failure releases owner resources and restores pre-activation cloneable data; identity remains failed. Unknown ids throw; active calls are idempotent and failed records may be retried.
- A managed dependency must be healthy active including its transitive managed chain. `unmanaged` bootstrap providers are operational; loaded, inactive and failed managed dependencies are unmet.
- `deactivateExtension(id)`: invalidate calls/clients before running the synchronous deactivate hook, then mark inactive (hook errors become DEACTIVATION_FAILED). Data, grants, registered resources and subscriptions remain until unload, but capabilities reject new calls. On the next activate, each retained capability may be replaced once; duplicates within that activation or while active still reject. Other resources have no replacement window: hooks must keep listeners/types/components idempotent or use unload with preserveData followed by import for a fresh activation. Emits core:extension:deactivated.
- `unloadExtension(id, options?)`: deactivate if active, then pass `options` to `unregisterExtension`. Only `options.preserveData === true` retains cloneable state and grants for the same extension id; cleanup hooks, listeners, capabilities, types, pending permission requests and registration are still removed. Default unloading deletes retained/persisted data, including for an already-unloaded id (`removed: false`). Emits `core:extension:unloaded` for a managed record. Returns `{ removed, cleanupErrors }`.
- `listExtensionStates()` / `getExtensionState(id)`: every registered extension with its lifecycle state, including `unmanaged` for extensions registered directly through `registerExtension` (the host adapter and UI do this). `getExtensionState` returns `null` for an unknown id.
- `startExtensions({ ids } = {})`: activate selected managed candidates in dependency order; omit ids for all. Explicit ids are validated/deduplicated. Returns `{ activated: string[], failed: { id, error }[] }`; unknown/unmanaged candidates report `EXTENSION_NOT_LOADED`. External dependencies are checked, never started; active external chains contribute selected ancestors to ordering. Cycles fail `DEPENDENCY_MISSING`; active degraded candidates report failure without being stopped.
- `importExtension(specifier, { activate?, manifest? })`: dynamically `import()` a module, take its manifest (default export object, default export function returning one, `manifest` named export, or `options.manifest`), register it and — unless `activate: false` — activate it. Import, factory, manifest and activation problems are returned as a structured failure (`IMPORT_FAILED`, `MANIFEST_FAILED`, `MANIFEST_MISSING`, `MANIFEST_INVALID`) with `state: 'failed'`, never thrown: one broken package must not take the boot sequence down. The result carries the `specifier` it came from.
- Declared `permissions` are **requested**, not granted: activation raises consent prompts (`reason: 扩展 <name> 在清单中声明了该权限`). A permission request failure is recorded on the extension but never blocks activation.
- The loader reconciles lazily: if an extension is unregistered through Core directly, its manifest record is dropped on the next lifecycle call, so the two registries cannot drift.

Lifecycle events: `core:extension:loaded`, `core:extension:activated`, `core:extension:failed`, `core:extension:deactivated`, `core:extension:unloaded`, and `core:extension:dependency-changed`. Snapshots include `missingDependencies: string[]` (empty for unmanaged), including missing providers in transitive active chains. Set changes emit `{ id, missing, previousMissing }`. Provider failures do not cascade-unload or rerun active consumers.

Lifecycle failure boundary (0.43.0):

- Hooks remain synchronous. Recognizable async/async-generator hooks fail before their body; returned thenables fail immediately and their rejection is consumed. Async module factories remain supported. Uncontrolled external asynchronous work cannot be forcibly cancelled; Core-controlled capability requests are invalidated on failed activation (0.44.0). Errors retain `ACTIVATION_FAILED`/`DEACTIVATION_FAILED` with `details.reason: ASYNC_LIFECYCLE_UNSUPPORTED`.
- Activation rollback releases this registration's capabilities/types/listeners/cleanups/UI/prompt resources, then restores pre-activation cloneable state, grants and requests. It does not roll back Host data, another owner, arbitrary external effects, disposed DOM or non-cloneable values. Registration identity protects same-id replacements created during cleanup.
- Unknown persistent state/grant snapshots are retried before activation. Continued read failure skips the hook with `details.reason: STATE_STORE_SNAPSHOT_FAILED` or `PERMISSION_STORE_SNAPSHOT_FAILED`; no partial snapshot overwrites unread data.
- Optional `details.rollback` is `{ cleanupErrors: { code?, message }[], restoreErrors: { code, message }[], skippedStateKeys: string[] }`. Codes include `ASYNC_CLEANUP_UNSUPPORTED`, snapshot failures, `STATE_STORE_RESTORE_FAILED`, `PERMISSION_STORE_RESTORE_FAILED`, and `EXTENSION_REGISTRATION_CHANGED`. Write errors preserve restored memory and the original activation error.

- New-call validation checks options and bound/parent lifetime, ids → capability/caller lookup → availability → pinned version → required grants → cycle/depth → JSON input/schema → handler → JSON output/schema. Availability and grants are rechecked during controlled work. Omitted input is null. Callers should handle the structured code rather than infer execution from a listed descriptor.
- `subscribe(extensionId, eventName, handler, options?)`: listen to a Loom event. The listener belongs to the given registered extension and is removed automatically when that extension is unregistered. `options.once` removes it after the first delivery. Returns an unsubscribe function (`true` when a listener was removed).
- `emit(eventName, payload)`: deliver `payload` to listeners in subscription order, awaiting each. Resolves to `{ delivered, errors }`; listener failures are collected as `{ extensionId, message }` and never abort delivery.
- `listEvents()`: return `[{ name, count }]` sorted by name.
- `addCleanup(extensionId, cleanup)`: register synchronous disposal before listeners/capabilities are removed; returns a remover. Native async callbacks reject; dynamic thenables report `ASYNC_CLEANUP_UNSUPPORTED` while remaining cleanups continue.
- `setState(extensionId, key, value)` / `getState` / `deleteState` / `listStateKeys(extensionId)`: read and write values inside the extension's own state namespace. State is namespaced by extension id and dropped by default when the extension is unregistered. `{ preserveData: true }` retains a cloneable snapshot for re-registration; live resources such as functions and DOM nodes are released. Across page reloads, data is retained only when a state store is attached (see `setStateStore`). Cooperative callers share state through capabilities; supplying an extension id selects a namespace, not an authenticated caller (L-003/L-004 remain open).
- `setStateStore(store | null)` attaches an optional store providing `load(extensionId) → object|null`, `save(extensionId, snapshot)` and `remove(extensionId)`. Load synchronously returns a plain or null-prototype dictionary. Only explicit null denotes absence. Undefined, promises and malformed containers block enrollment and partial saves until recovery. The compatibility snapshot is merged only after the local records load successfully. Registered namespaces restore immediately, later registrations on demand. Ordinary live keys win over the ST snapshot. Functions and DOM values stay in memory and are skipped with a warning. Activation retries the load before running hooks. Removing the last key clears the ST namespace. Detaching keeps live values and account bindings. Reattaching expires old providers.

### Versioned owned state (0.53.0)

- `client.openVersionedState(key)` returns a frozen provider. Version 1 exposes synchronous `read() → revision` and `commit(expectedRevision, { present, value }) → revision`. The client reads the value. A stale revision throws `HOST_REVISION_CONFLICT` before mutation. Safe integers strictly increase on each commit including equal values and deletions. Deletion requires `present: false, value: null`. A stored null has `present: true`. Promoted keys detach old aliases and require finite JSON across global, client and handler writes. The handler context retains its existing API.
- `client.openVersionedState(key, { storage: 'browser' })` requires version 2 or throws. Restored browser keys also return version 2 on default open. Pass a fresh operation ID or null as the third commit argument. Only `readReceipt({ operationId, revision }, signal)` is asynchronous. A positive result contains exactly `contractVersion: 1`, the matching ID and revision, and both `readback` and `durable` set to true. Abort, timeout, failed proof, a superseding write or expired authority reject. Waiting never rolls back a commit. Handlers, legacy writes and null IDs cannot request a proof for a new operation.
- The Host's optional `scope()` identifies the current settings object. A trusted optional `versioned` adapter supplies synchronous `assertAvailable()`, `load(owner) → row[]`, `removeOwner(owner)`, and `save(row)` returning an independently verified row or a promise for one. An adapter may provide a lifetime `signal` and `verifyScope(signal)` for confirmation. The installed browser adapter uses both. A fulfilled save must reflect a committed transaction. Embeddings must enforce write ordering and single-writer ownership before offering v2.
- `Loom Host/browser-state.js` holds one Web Lock per ST account and origin. `Loom Host/account.js` shares account partitioning with UI package management. The independent IndexedDB database `loom-owned-state-v1:<scope>` stores the latest `owner, key, revision, operationId, present, value` row at `[owner, key]` in `keys`. Local rows, including tombstones, override ST mirrors on recovery. Confirmation requires strict transaction completion, an independent read and current account verification. No server or cross-device proof is issued. Old receipts expire across reloads. Access is cooperative within a page.
- See the [guide for limits, errors and migration](../guides/versioned-state.md), [types](../../types/loom-state.d.ts), [example](../../examples/versioned-state/preview.js), [Core checks](<../../Loom Core/state-revisions.test.js>), [browser checks](../../tests/browser/versioned-state.mjs) and [ADR-20261226-014](decisions/ADR-20261226-014.md).

### Removal and runtime information

- `unregisterExtension(extensionId, options?)` runs cleanups and removes listeners, capabilities, types, pending permission requests and registration. By default it also clears in-memory state and grants and requests deletion from attached stores, even for an unregistered id. The synchronous result does not confirm asynchronous disk deletion. Use the page holding the browser lock for browser data removal. With `{ preserveData: true }`, retain cloneable state and grants for that id to restore at registration, while runtime resources are still released. An unknown id returns `removed: false` after the applicable data cleanup. Returns `{ removed, cleanupErrors }`.
- `getRuntimeInfo()`: return Loom version and registry counts (`extensionCount`, `activeExtensionCount`, `failedExtensionCount`, `capabilityCount`, `eventCount`, `listenerCount`, `stateKeyCount`, `grantedPermissionCount`, `permissionRequestCount`, `permissionStoreAttached`, `stateStoreAttached`).

IDs accept letters, digits, `.`, `_`, and `-`, and must start with a letter or digit. Identity authors and declared ids follow the same rules. Permission names also accept `:`. Registry state is in-memory and scoped to the browser page.

### Permissions

Capability permissions are operation grants checked against every known requester on the current call chain, including its origin and intermediate providers when they become callers. servicePermissions are service-access grants checked only against the immediate caller. A provider's unrelated grants are never inherited. Grants are explicit, per extension, and never implied by declarations or registration.

The grant table is an **access constraint, not a sandbox**. Every Loom script shares the page realm, so a script can call `grantPermission` for itself or reach `SillyTavern.getContext()` directly; Loom does not attempt to defend against hostile in-page code (see the Core requirements' non-goal of a full security system). What it does provide: a visible, revocable consent record that the UI can present, plus a single enforcement point so accidental cross-extension writes are rejected with `PERMISSION_DENIED`.

Grants persist when a store is attached. `Loom Host` installs one backed by SillyTavern's persisted settings, storing the snapshot under the reserved `extensionSettings.__loom.grants` key; extension ids cannot start with `_`, so the root cannot collide with a caller namespace. Core state is persisted through the Host state store under `extensionSettings.__loom.state[extensionId]`. Without the corresponding store, retained grants/state last only for the current runtime. Saving the grant table merges registered grants and restored grants whose extensions have not registered yet, so an unrelated save cannot erase a disabled or later-loading extension's approval. Failed grant reads withhold saves and retain in-memory grant/revoke/removal deltas for merging after a successful retry. Retention remains keyed by extension id; changing source or `contentHash` does not revoke grants. Store failures are reported, and cross-page recovery still depends on a successful store write.

An extension that needs a permission should call `requestPermission` rather than let a call fail with `PERMISSION_DENIED`. Loom UI subscribes to `core:permission:requested` and renders a consent prompt (see below), so the user sees *why* a grant is wanted instead of having to find the panel.

### Identity and Duplicate Detection

`identityKey` is `<author or anonymous>:<declaredId>`. Two installs can share an identity while having different runtime `id`s (for example, the same extension unpacked into two folders). Content is compared with `contentHash`. Conflicts are reported, never silently dropped; user-modified content is not treated as illegal.

### Supported Schema Subset

Supports `type` (including a type array), `enum`, `const`, `required`, `properties`, `items`, `additionalProperties` (`false` or a schema), `minimum`, `maximum`, `minLength`, `maxLength`, `minItems`, and `maxItems`. Unknown schema keywords and malformed schemas are rejected during capability registration. This is a deliberately limited subset, not full JSON Schema; refs, composition, formats, and coercion are not supported.

## Built-in Host Capabilities (`loom-host`)

Registered by `Loom Host/index.js` against verified `SillyTavern.getContext()` fields and the documented host endpoints below. Read operations declare read, writers declare write, and chat.send declares both write/generate. Async writers check context.assertActive after waits and before further operations; cancellation does not undo a write already submitted. Independent ordinary adapter extensions may publish additional verified host operations without Core business branches.

Read capabilities (input `null` unless stated):

- `context.snapshot`: returns `{ chatId, hasChat, characterName, messageCount, characterCount, worldCount }`.
- `characters.list`: returns `[{ name, avatar }]` in host order.
- `characters.get` (`{ name }`, matched against name or avatar filename, case-insensitive): returns `{ name, avatar, description, personality, scenario, firstMessage, exampleMessages, creatorNotes, tags }`, or `null` when absent.
- `worlds.list`: returns `[string]` world-info names.
- `worlds.selection.get`: returns `{ names: [string] }` for SillyTavern's **global** world-book selection. It does not include character, chat, or persona bindings, and it does not read or change each entry's `enabled` flag.
- `worlds.entries` (`{ name, limit?, offset?, query? }`, limit 1–200 default 200, offset ≥ 0 default 0, query ≤ 200 chars): loads the world book through `getContext().loadWorldInfo()` and returns `{ name, total, offset, limit, hasMore, entries }`, where `entries` is `[{ uid, comment, keys, secondaryKeys, content, enabled, constant, selective, order, truncated }]` sorted by `order` then `uid`. `query` is a case-insensitive substring over comment, keys, secondary keys and the visible content; `total` is the number of matches (not the page size), so a caller can page or report a count. Missing books and books without entries return `total: 0` with an empty page; a host without `loadWorldInfo` fails with `HOST_UNSUPPORTED`. Entry `content` is truncated at 2000 chars with `truncated: true` — read `worlds.export` when the full text is needed for editing. **Breaking change in 0.30.0:** the output used to be the bare array; it is now the page object (the empty result used to be `[]`).
- `chat.messages` (`{ limit?, offset?, query?, order? }` or `null`; limit 1–200 default 20, offset is a **page offset after filtering and ordering** default 0, query ≤ 200 chars, order `oldest`|`newest`): returns `{ total, offset, limit, hasMore, messages }`, where `messages` is `[{ index, name, isUser, isSystem, text, truncated }]`. `total` counts matches (the whole chat when no query), `index` is the absolute chat position, and `text` is truncated at 2000 chars. `order: 'newest'` reverses traversal while keeping absolute indexes. **Requires `host.chat.read`** — chat content is the user's private conversation, so it is the one gated read. **Breaking change in 0.36.0:** the output used to be a bare array and `offset` counted backwards from the newest message.
- `viewport.get`: returns `{ width, height, pixelRatio, isMobile }`; `isMobile` uses `matchMedia('(max-width: 768px)')` with a width fallback.

Caller-scoped settings capabilities read and write the caller's own namespace inside SillyTavern's persisted `extensionSettings`, keyed by the caller's Loom extension id:

- The namespace is `extensionSettings[caller]`; a caller cannot read or write another extension's namespace. Writes call `saveSettingsDebounced()`, so values survive a reload. `settings.get` and `settings.keys` never create an empty namespace.
- Keys must be 1–128 characters and may not be `__proto__`, `prototype`, or `constructor`. Values crossing these capabilities must be finite JSON data; otherwise the call fails with `INVALID_INPUT`.
- A caller id that is not a valid extension id fails with `CALLER_REQUIRED`; a missing host fails with `HOST_UNAVAILABLE`.

Gating rationale: library assets (world books, character cards) are readable without a grant because SillyTavern already displays them in its own UI; chat content is not on screen by default in a machine-readable form and is gated. Read capabilities return mapped primitives and never expose host objects (`extra`, `swipes`, API keys).

Write capabilities (the read/write split required by Core requirements §5):

| Capability | Input | Output | Required permission |
|---|---|---|---|
| `settings.set` | `{ key, value }` | `{ key, written }` | `host.settings.write` |
| `settings.remove` | `{ key }` | `{ key, removed }` | `host.settings.write` |
| `worlds.entry.update` | `{ name, uid, patch }` | `{ name, uid, updated }` | `host.worldinfo.write` |
| `worlds.entry.create` | `{ name, entry? }` | `{ name, uid, created }` | `host.worldinfo.write` |
| `worlds.entry.remove` | `{ name, uid }` | `{ name, uid, removed }` | `host.worldinfo.write` |
| `worlds.selection.set` | `{ names: [string] }` | `{ names: [string], previous: [string] }` | `host.worldinfo.manage` |
| `chat.append` | `{ text, type? }` | `{ appended, type, index }` | `host.chat.write` |
| `chat.input.set` | `{ text, mode? }` | `{ text, mode, length }` | `host.chat.write` |
| `chat.send` | `{ text, name?, generate?, wait? }` | `{ index, name, length, generationStarted, generationCompleted }` | `host.chat.send` |
| `prompt.set` | `{ text, position?, depth?, role?, key? }` | `{ key, position, depth, role, length }` | `host.prompt.inject` |
| `prompt.clear` | `{ key }` or `{ all: true }` | `{ cleared: [key] }` | `host.prompt.inject` |
| `prompt.list` | — | `[{ key, position, depth, role, length, preview }]` | `host.prompt.inject` |
| `chat.edit` | `{ index, text }` | `{ index, previous, saved, rendered }` | `host.chat.write` |
| `chat.delete` | `{ index, expect }` | `{ index, removed, remaining }` | `host.chat.write` |
| `worlds.create` | `{ name }` | `{ name, created }` | `host.worldinfo.manage` |
| `worlds.remove` | `{ name, confirm }` | `{ name, removed }` | `host.worldinfo.manage` |
| `worlds.export` | `{ name }` | `{ name, entries, data }` | — |
| `worlds.import` | `{ name, data }` | `{ name, entries, created }` | `host.worldinfo.manage` |
| `worlds.rename` | `{ name, to, confirm, migrateCards? }` | `{ from, to, migrated }` | `host.worldinfo.manage` (+ `host.characters.write` when `migrateCards` rewrites a card) |
| `characters.create` | `{ name, fields? }` | `{ avatar, name, created }` | `host.characters.manage` |
| `characters.remove` | `{ avatar, confirm }` | `{ avatar, removed }` | `host.characters.manage` |

`worlds.selection.set` replaces SillyTavern's global world-book selection; an empty `names` array closes all globally selected books. It requires `host.worldinfo.manage`, matches names exactly against `worlds.list`, removes duplicates, and returns selected names in host list order. The adapter supports ST 1.19.1's numeric option values and name-valued options while callers exchange book names only. Missing books fail with `WORLD_NOT_FOUND`; an absent or incompatible native control fails with `HOST_UNSUPPORTED`; stale options, rejected native changes, or a read-back mismatch fail with `WORLD_SELECTION_FAILED`. The native change handler schedules SillyTavern's normal settings save, so success confirms the in-memory selection, not disk flush. This selection is independent of character, chat, or persona bindings and does not change entry-level `enabled` flags. `host:worldinfo:selection:changed` is forwarded from `WORLDINFO_SETTINGS_UPDATED`.

Data movement and renaming:

- `worlds.export` returns a **detached copy of the host's raw book object**, not the mapped subset `worlds.entries` exposes, so import can round-trip fields Loom does not model. It is ungated like the entry reads; the entry text it contains is already readable through `worlds.entries`.
- `worlds.import` refuses an existing name (`WORLD_EXISTS`) and validates the payload before any request: `entries` object, entry objects, no reserved uid, ≤ 5000 entries and ≤ 5 MB. What reaches the host is re-serialised plain JSON.
- `worlds.rename` requires `confirm` to echo the current name, refuses a case-insensitive no-op and an existing target. Card references are split by kind: `extensions.world` is a **link** that can be rewritten, a card's embedded `character_book.name` is a **copy** that cannot. An embedded copy always blocks (`WORLD_IN_USE`, `details.embeddedBooks`). A bound card blocks by default (`WORLD_IN_USE`, `details.characters`, `details.hint`); with `migrateCards: true` the adapter rewrites each bound card's `extensions.world` through `/api/characters/merge-attributes`, which additionally requires `host.characters.write` (`PERMISSION_DENIED` with `details.missing` otherwise). Card links are moved **before** the old book is deleted, so a failed migration (`CARD_LINK_MIGRATION_FAILED`, `details.failed`) leaves the old book in place and every reference still resolves; the new copy may already exist and is reported by presence. It also refuses a globally activated book (`details.selection`) because the host rebuilds that dropdown. Chat (`chat_metadata.world_info`) and persona (`power_user.persona_description_lorebook`) bindings are migrated and reported in `migrated` (`chat`, `persona`, `cards`). Copy-then-delete: the original survives a failed copy.
- **Host cache:** writes go through `context.saveWorldInfo(name, data, true)` when available, because the raw endpoint writes the file but leaves SillyTavern's in-memory world cache stale (a deleted-then-recreated book used to read back its old entries). Deletion still goes through `/api/worldinfo/delete`, which cannot evict that cache — so reads immediately after a delete may return cached data until reload.

Whole-book lifecycle (destructive, hence a separate permission):

- `worlds.create` makes an empty book. An existing name fails with `WORLD_EXISTS` before any request, so "create" can never clobber. After the host call the adapter refreshes the world list and requires the book to appear (`WORLD_CREATE_FAILED` otherwise).
- `worlds.remove` requires `confirm` to repeat `name` exactly; a mismatch fails with `CONFIRMATION_REQUIRED` and makes no request. A missing book is `WORLD_NOT_FOUND`; a deletion that leaves the book listed is `WORLD_REMOVE_FAILED`. Deletion is irreversible — there is no soft delete.
- Neither operation has a `getContext()` function, so the adapter calls SillyTavern's own `/api/worldinfo/edit` and `/api/worldinfo/delete` with `getRequestHeaders()`. This is a documented exception to the `getContext()`-only rule; reads are unaffected by endpoint changes.
- `host.worldinfo.manage` is separate from `host.worldinfo.write`: granting entry edits never implies book deletion.

`chat.append` writes one **system message** into the open chat:

- `type` is an allowlist of the types **the host actually defines a template for**: `generic` (default) and `assistant_note`. SillyTavern 1.19 lists `narrator` and `comment` in its type enum but has no template for them, so `sendSystemMessage` returns `undefined`, pushes it into the chat and throws while rendering — those types are rejected up front with `INVALID_INPUT` instead of shipping a default that always fails. Unknown types fail with `INVALID_INPUT`; `text` is 1–4000 characters.
- A chat must be open: no chat id and an empty chat buffers to `NO_CHAT` instead of writing nowhere.
- `sendSystemMessage` renders but does not save, so the handler calls `saveChat?.()` afterwards; a message that is not persisted would silently disappear on the next reload.
- **Rollback is mandatory.** SillyTavern pushes the message *before* rendering it, so a render failure (or an unsupported type on some builds) can leave a half-written entry. The handler catches the throw, pops everything it added, and reports `HOST_UNSUPPORTED`. A failed append never mutates the chat.
- Known host hazard (fixed for the default type): when the current chat already contains a malformed entry, SillyTavern's own rendering path can throw `Cannot read properties of undefined (reading 'is_user')`. The handler rolls that back and reports it. The earlier `narrator`/`comment` types failed *unconditionally* on this host version because they have no template; that is why the allowlist now follows the templates. The same `is_user` message can also appear in an environment without a selected persona, which is why the browser harness verifies append/edit/delete on a scratch character's chat rather than the user's.

`chat.input.set` and `chat.send` close the composer gap that `chat.append` leaves open:

- `chat.input.set` writes the **composer** (`#send_textarea`) and nothing else: no message, no save. `mode` is `replace` (default) or `append`. It dispatches an `input` event afterwards because SillyTavern keeps its send-button state there; setting the value alone leaves the button disabled. The returned `text` is read back from the element, not echoed from the request, so a host that rewrites the value is reported honestly. Requires `host.chat.write`; a missing composer is `HOST_UNSUPPORTED`.
- `chat.send` writes a **user turn**: it pushes the message onto `context.chat`, renders it with `addOneMessage`, and persists with `saveChat`. `{{user}}`-style macros are expanded through `context.substituteParams` when available. It does **not** apply SillyTavern's user-input regexes: `getRegexedString` is not exposed by `getContext()`, so that pipeline is out of reach and the difference is documented rather than hidden.
- `generate` is opt-in (default `false`) because it spends tokens; `wait` controls whether the call resolves after the generation (`generationCompleted: true`) or returns immediately with `generationStarted: true` and a logged failure if generation breaks. The generation hook is checked **before** the message is written, so a request that cannot be honoured leaves no trace.
- Own permission `host.chat.send`, separate from `host.chat.write`: an extension that may draft a reply is not automatically allowed to speak as the user.
- A render failure rolls the pushed message back, for the same reason `chat.append` rolls back: the user must never see a message they did not type.

`chat.edit` changes an existing message's text:

- The message is mutated in `context.chat`, then re-rendered through the host's `updateMessageBlock(index, message)`; without the re-render the DOM would keep showing the old text while the data changed.
- `previous` is returned **before** the write, which is the undo token: restoring is a second `chat.edit` with the old text.
- **Rollback:** if re-rendering throws, the pre-write message object is put back and the call fails with `MESSAGE_UPDATE_FAILED`. A failed edit never leaves a half-written message.
- `saved`/`rendered` report the outcomes. A host whose `saveChat` rejects leaves the text in memory with `saved: false`, so the caller can see a reload would lose the edit; a host without `updateMessageBlock` still writes and reports `rendered: false`.
- Out-of-range index is `MESSAGE_NOT_FOUND` with `details.length`; no open chat is `NO_CHAT`.

`chat.delete` removes a message:

- **`expect` must repeat the current text exactly** (`CONFIRMATION_REQUIRED`, `details.current`). Index-based deletion is irreversible, so a stale index must not be able to destroy a different message.
- Delegates to the host's `deleteMessage(index, undefined, false, true)`: swipe/tool-call cascade, prompt-item cleanup and the debounced save are SillyTavern's own bookkeeping, and a raw `chat.splice` would silently diverge from it. The host's confirmation dialog is suppressed (`askConfirmation: false`) because consent is Loom's permission gate plus the `expect` echo; a capability cannot drive that dialog.
- `removed` is measured (`lengthBefore - lengthAfter`), not assumed — a cascade can remove more than one entry. A host that removes nothing fails with `MESSAGE_DELETE_FAILED`.
- The browser harness proves the round trip on a scratch character's chat: edit → the chat file on disk contains the new text → delete → the file no longer does → the scratch card and its chat are removed. The user's chats are never opened.

`characters.update` writes a character card:

- `{ avatar, description?, firstMessage?, exampleMessages?, tags? }` → `{ avatar, name, updated, refreshed }`. The card is addressed by `avatar` (the PNG filename), SillyTavern's stable key for a card; `name` is display text.
- **Only the fields that were sent are written**; `''` clears a field and an absent field is untouched. `updated` lists exactly the changed fields in a fixed order (`description`, `firstMessage`, `exampleMessages`, `tags`), so "wrote nothing" is distinguishable from "wrote an empty value". Tags are trimmed, de-duplicated and stripped of empties before writing.
- The write goes through SillyTavern's own `/api/characters/merge-attributes` (the endpoint its editor uses) rather than a hand-rolled PNG rewrite: the endpoint deep-merges into the V2 `data` block, which the host normalises over the legacy top-level copy when reading. Writing the legacy copy too would create a second source of truth the host does not maintain — third-party tools that read V1 fields without `data` therefore see stale text (documented limitation, not a workaround).
- The in-memory `context.characters` copy is refreshed through the host's `getCharacters()`; a card that still shows the old text after the write fails with `CHARACTER_UPDATE_FAILED` instead of reporting a silent success.
- The browser harness writes a scratch card, parses the PNG's `chara` tEXt chunk to assert the V2 `data` block carries the edit, and deletes the scratch card afterwards.

`characters.create` / `characters.remove` are the card lifecycle:

- Both require `host.characters.manage` — separate from `host.characters.write`, so editing fields never implies creating or deleting a card. SillyTavern exposes no `getContext()` function for either, so the adapter calls `/api/characters/create` and `/api/characters/delete` (the same documented exception as the world-book lifecycle).
- `create` validates the name before any request (≤ 80 chars, no path/filename characters, since the name becomes a filename), refuses a case-insensitive existing name (`CHARACTER_EXISTS`, `details.avatar`), accepts the same initial-field whitelist as `characters.update`, refreshes `getCharacters()` and requires the new card to be listed (`CHARACTER_CREATE_FAILED`).
- `remove` requires `confirm` to echo the avatar filename **or** the character name (`CONFIRMATION_REQUIRED`, `details.avatar`/`details.name`), refuses the currently open character (`CHARACTER_IN_USE`, because the host reloads the chat area mid-call), and deletes with `delete_chats: false` — the card goes, the conversations stay. A card still listed after deletion is `CHARACTER_REMOVE_FAILED`.

`worlds.entry.update` is the world-book write contract. Capability identity includes both provider extension ID and capability ID, so an extension may publish a domain-specific provider without widening the Host contract:

- `loom-host:worlds.entry.update` remains the general eight-field contract (`content`, `comment`, `keys`, `secondaryKeys`, `enabled`, `constant`, `selective`, `order`). Its caller patches fields and never supplies a whole book; unknown patch fields fail with `INVALID_INPUT` instead of being ignored.
- The standalone world-book-manager registers world-book-manager:worlds.entry.update with a strict 40-field native settings contract. Its editor and list toggle call that provider through the public capability executor and still require host.worldinfo.write; other Host callers and their eight-field contract are unchanged. Scene profiles extend the existing worldBookGroups owned state additively with optional card-avatar, chat-id and tag-rule fields; no Host/Core contract or ST native binding is changed. Field mapping is documented in [NATIVE_FIELDS.md](https://github.com/shayo-yoo/world-book-manager/blob/main/NATIVE_FIELDS.md), profile behavior in the [user guide](../guides/world-book-manager.md).
- Both adapters re-read and clone the book, apply only submitted fields, and save with `immediately = true`, so a resolved success means SillyTavern accepted the write rather than queued a debounce.
- **Last write wins.** There are no version tokens yet, so a concurrent editor can overwrite a field the caller did not patch. A future revision should add an entry revision token before multi-editor flows are supported.
- `enabled` maps onto SillyTavern's inverted `disable` flag; fields outside the patch are untouched.
- The bundled manager maps `keys`/`secondaryKeys` to native `key`/`keysecondary`; its full native contract also protects UID/hash/display internals and unknown plugin fields. Unchanged absent/nullable values are not emitted in a patch. Deactivation during a pending load cancels that write; a submitted native save cannot be rolled back by the extension.
- An empty patch returns `updated: []` without touching the book. A missing or empty book fails with `WORLD_NOT_FOUND` (SillyTavern answers an unknown name with no entries), a missing entry with `ENTRY_NOT_FOUND`, and a host without `loadWorldInfo`/`saveWorldInfo` with `HOST_UNSUPPORTED`.

`worlds.entry.create` / `worlds.entry.remove` complete the entry lifecycle:

- `create` requires the name to be in the host's world list (`getWorldInfoNames()`), because saving into an unknown name would silently create a new book file — a typo must fail with `WORLD_NOT_FOUND`, not produce a stray book. An existing but *empty* book is a valid target.
- Create returns an integer uid; update/remove require `String(created.data.uid)`. The uid is the **first free integer from 0**, mirroring SillyTavern's own `getFreeWorldEntryUid` and its "new entry" button (not max+1, so a freed uid is reused). Both the object key and the entry's `uid` field are treated as reserved, since imported books can disagree.
- New entries start from a default field set that mirrors SillyTavern 1.19.0's `newWorldInfoEntryTemplate` (this duplication is deliberate: the adapter does not import host internals, so the table must be revisited on a host upgrade). Caller-supplied `entry` fields override the defaults; unknown fields fail with `INVALID_INPUT`.
- `remove` deletes by uid and fails with `ENTRY_NOT_FOUND` / `WORLD_NOT_FOUND`. Both write immediately (`immediately = true`) and are gated behind `host.worldinfo.write`.

All host capabilities return mapped primitives rather than host objects. When SillyTavern is unavailable (for example outside the browser), calls fail with a structured host-unavailable error.

`Loom UI` exposes 18 built-in components: `text`, `button` (`label`), `input`, `textarea` (`value`, `placeholder`, `rows`, `disabled`; emits `change` on blur), `toggle`, `select` (options accept strings or `{ value, label }`), `field`, `card`, `row`, `column`, `grid`, `divider`, `list`, `badge`, `image`, `tabs`, `modal`, `menu`. Event handlers receive `{ event, payload, path, viewId, extensionId }`; `select`/`input`/`textarea`/`toggle` put the new value in `payload`. View nodes are `{ component, props?, children?, on?, key? }`; `path` for `setProps`/`setChildren` is an array of child indexes from the root.

### UI styling and HTML components (0.48.0)

View nodes additionally accept optional top-level className:string and style:Record<string,string>. CSS names use kebab-case or --custom-property names; values are strings. Helpers lift both fields out of component props. Metadata survives description/serialization/declarative structure; omitted metadata preserves legacy tree shape. Node styling owns only its added classes and overlaid declarations. Style-only updates retain the component DOM and do not call its update. Engine transactions include style state for rollback.

forExtension(owner).mount({css,...}) applies fixed instance-scoped CSS, reusing the existing CSSOM/@scope validation and nested boundary rules. Style resources are removed on app destruction and failed mounting.

LoomUI.registerHtmlComponent(owner,definition), the UI-owner single-definition overload, and scope.registerHtmlComponent(definition) register static HTML templates as ordinary reusable components. Definition includes id/name/description?/props?/events?/html:string/css?:string; scope namespaces the ID. Templates clone per instance, bind data into existing DOM and optionally expose one empty data-loom-children outlet. No outlet means non-container.

Bindings: data-loom-text binds string/number/boolean to leaf textContent; data-loom-value binds string on text input/textarea/select; data-loom-checked binds boolean on checkbox. data-loom-on-click/input/change names a declared emitted event; click payload is {}, text controls emit {value}, checkbox emits {checked}. Input composition is deferred until confirmation and trailing duplicate input is suppressed. Unchanged declared values preserve drafts. Static active markup and inline event scripts are rejected; author templates are not a hostile-code sandbox. First release has no HTML definition hot-update/export/import; dependencies remain runtime component references. See [guide](../guides/ui-styling.md).

Extensions can register composite components in two mutually exclusive modes:

- `registerCompositeComponent(extensionId, { id, name, description?, props?, events?, css?, hooks?, build(props, context) })`, or provide `structure` instead of `build`. Builders remain compatible; nested views reconcile keyed nodes and forward declared events.
- `describeCompositeComponent(id)` returns the component descriptor plus `{ mode, editable, dependencies, css, resource }`. JSON defaults are defensive copies; opaque builder defaults remain local.
- `updateCompositeComponent(extensionId, id, { structure?, css? })` is owner-only. Build mode edits CSS only. Structure/CSS validates before all mounted instances update in one internal synchronous view transaction; failure restores engine-managed changes before committing the definition. Arbitrary custom external effects are outside this boundary.
- `exportCompositeComponent(id)` exports only structure mode. `importCompositeComponent(extensionId, resource, { id?, hooks? } = {})` validates and registers. Referenced components must exist; visible declarative cycles reject.

`CompositeResourceV1 = { kind: 'loom.composite', schemaVersion: 1, id, name, description?, props?, events?, structure, css? }`.
`CompositeNode = { component, key?, props?, bind?, on?, children? }`. Bind maps a child prop to a declared, type-compatible parent prop without expressions. On maps an event to a declared emit event or a named local hook. Hooks receive `(eventEnvelope, resolvedCompositeProps, compositeContext)` and are passed at definition/import, never included in JSON. JSON excludes functions, accessors, DOM/live objects, dangerous keys, non-finite numbers, cycles and sparse arrays.

Save with `Loom.setState(ownerId, key, LoomUI.exportCompositeComponent(id))`; recovery explicitly imports and rebinds hooks. Ordinary `serializeView` retains composite id/props, not its definition. Dependencies and hook code are not bundled. Provider unload releases nested views/styles; same-id re-registration mounts the new component definition.

CSS is parsed and normalized with CSSOM, then scoped per instance with native `@scope`; nested composites form a boundary even with empty CSS. Ordinary/nested rules and `@media`/`@supports` are accepted, including CSSNestedDeclarations. Other at-rules including import/font-face/keyframes/layer/property/user-scope reject. Non-empty CSS requires `CSSStyleSheet.replaceSync` and `CSSScopeRule`; unsupported browsers report an error. Scope controls cascade, not scripts/network, inheritance, variables or host CSS. Custom DOM uses `registerComponent`; fixed managed HTML uses `registerHtmlComponent` in 0.48.0. Composite JSON does not execute scripts or interpret HTML.


Views can also be mounted **inside SillyTavern's own panels** instead of floating:

- `LoomUI.slots` → `{ settings: '#extensions_settings', settings2: '#extensions_settings2', menu: '#extensionsMenu', leftNav: '#left-nav-panel', panel: '#loom_panel .loom_panel_content' }`. The generic panel slot allows an ordinary extension to add its own section without putting business markup into Loom UI.
- Cleanup also drops its owner-bound marker, so a later registration with the same id binds a fresh cleanup and leaves no old panel mounts.
- `mountToSlot(extensionId, slot, viewOptions)` appends a view into that container inside a `.loom-slot` wrapper and returns the view, or `null` when the container is not in the DOM yet (call again later).
- `unmountFromSlot`, `listSlotMounts` complete the lifecycle; every mount is registered as an extension cleanup, so unloading an extension never leaves UI inside a host panel.
- The slot list is an allowlist: an unknown slot throws with the known names, so an extension cannot target arbitrary host elements.

## Capability metadata

In addition to contractVersion/effects/hostCompatibility and the two permission arrays above, descriptors retain these optional advisory fields:

- `errors`: `[{ code, description? }]` — declared failure codes (`UPPER_SNAKE_CASE`). Advisory: a handler can still fail with any code.
- `compatibility`: `{ since?, deprecated?, notes? }` — when the interface appeared and whether it is deprecated.

These fields appear in `listCapabilities()` and successful inspection; compatibility.since is not a version gate. `registerType(extensionId, { id, name, description?, schema? })` / `getType` / `listTypes` give data types a stable identity (`extensionId:typeId`); the schema is validated but never interpreted.

## Extension Packages and Installation

A Loom extension package is a directory `extensions/<id>/` with `manifest.json` (`id`/`name`/`version`/`entry`, optional `dependencies`/`permissions`) and the entry module. `npm run extensions:index` writes the deterministic `extensions/index.json` that the browser reads.

`globalThis.LoomUI` exposes installation and management:

- `installExtension(url)` → resolves `url` against Loom's root (or accepts an absolute URL), imports the module through Core's `importExtension`, remembers `{ id, entry }` in `loom-ui`'s persisted state, and returns the entry URL. A failed import rejects with the Core message and leaves no record.
- `uninstallExtension(idOrEntry)` → removes the matching source record and unloads its runtime. For a local package it delegates to the local manager, which also deletes the saved package and the extension ID's data/grants.
- `setExtensionEnabled(id, enabled)` → routes by installed source. Bundled/URL records retain `loom-ui` state and URL sources use a fresh runtime `loomReload` token when re-imported. Local package state remains in its existing IndexedDB record and uses its transactional manager.
- `reloadExtension(id)` → routes to the matching source manager. Bundled sources keep their index content-hash behavior; manual URL sources use a fresh token; local packages reload from validated stored bytes and preserve data/grants.
- `getInstalledExtensions()` → unified rows for bundled, manually installed URL and local packages, including `{ id, entry, bundled, state, name, version, permissions, dependencies, error }`. Provider-backed rows additionally expose `providerId` and source metadata such as `enabled`, `originLabel`, `fileCount`, `contentHash` and `github` when available. `providerId` is UI-internal metadata; extensions must not rely on it for source registration.
- `isReady()` → whether boot finished loading the index, packages and scripts.
- `getInstallProblems()` → the messages collected from failed imports and script runs.
- `rescanExtensions()` → re-reads `extensions/index.json` and (re)imports every package that is not active, skipping disabled ones; a package that is registered but inactive is unloaded with `{ preserveData: true }` first, because a second import is refused by the loader. Returns the known ids. Boot/rescan load enabled candidates before selectively starting them in dependency order; enabled scripts join the boot batch. Provider recovery also retries allowed `DEPENDENCY_MISSING` records, without starting disabled/unrelated loaded records or rerunning active consumers. The installer section has a 重新扫描 button for this.

## External (self-registering) extensions

A third party that is not in the package index can ask to register itself, with the user's confirmation:

- `registerExternal({ id, name, version?, author?, description?, permissions? })` → `{ id, status }`. The first call creates a **pending** record and shows a prompt listing the id, version, author, description and declared permissions; nothing is registered yet. `status: 'denied'` throws instead of re-prompting.
- `approveExternal(id)` → marks the record approved and registers it with Core using `origin: 'external'`; its declared permissions then go through the normal permission requests. `denyExternal(id)` unregisters and marks it denied. `removeExternal(id)` forgets the record so it will ask again.
- `listExternalExtensions()` → rows joined with the live state (`{ id, name, version, author, description, permissions, status, registered, error }`); `registered` is true only when the extension is actually active.
- The decision is persisted in `loom-ui` state (`externalExtensions`), so a reload does not re-prompt and boot only re-registers approved records.
- Every registration carries `origin`: `managed` (loader), `external` (this flow), or `direct` (bootstrap code). Unknown values are rejected.
- **Cooperative gate, not a sandbox:** code that bypasses this flow and calls the global runtime directly is not stopped. The gate provides consent UX and visibility, which matches Loom's stated boundary.

Scripts are the lightweight package form:

- `saveScript(name, source)` → generates an id (`script-<slug>`, collision-suffixed), imports the source through a Blob URL with that identity, and keeps `{ id, name, source, enabled }` in `loom-ui` state; enabled scripts re-run on boot. Returns the id.
- `setScriptEnabled(id, enabled)` → disabling unloads with `{ preserveData: true }` and keeps its source, cloneable state and grants; enabling re-runs it. Boot skips disabled scripts, which stay listed as `已停用`.
- `updateScript(id, source)` preserves cloneable state/grants. Disabled editing stores source without import or top-level execution. If an enabled replacement fails, only its matching failed registration is released before explicitly restoring prior source; failed restoration is reported and old source stays retryable. `deleteScript(id)` clears data even if disabled. `listScripts()` returns summaries `{ id, name, length }`.
- Script save/enable/update/delete operations are serialized; concurrent edits recover the latest committed source. New ids avoid all registered ids; failed-import cleanup checks its unique entry URL and leaves conflicting registrations intact. Manual rerun synchronizes the enabled selection.
- The module default export only needs hooks (`activate`/`deactivate`); identity, permissions and error attribution come from Loom. `saveScript` rejects if the import fails, so a broken script is not stored.
- There is no sandbox: this is a local loader with the same trust boundary as an extension.

On phones, SillyTavern renders with a transformed, zero-height root; Loom's fixed panel therefore declares `height: 100vh/100dvh` instead of relying on `inset: 0`, and the manager anchors from the top. Fixed overlays in extensions should do the same.

`importExtension(entryUrl, options)` merges `options.manifest` (a package's `manifest.json`) with the module's exported manifest: the explicit manifest wins field by field, but `activate`/`deactivate` come from code when the JSON manifest has none. A package therefore keeps identity in JSON and behaviour in code.

Bundled packages load on every boot unless disabled; a missing `extensions/index.json` is not an error. Manually installed URLs and scripts are re-imported on the next boot; a failed import is shown in the panel with its error and keeps its record until removed.

## Prompt injection (`host.prompt.inject`)

Writing into the generation context is the most invasive family, so it has its **own** permission that no other capability declares: editing a world book does not imply shaping the prompt.

- `prompt.set` stores the text with SillyTavern's `setExtensionPrompt`. Positions are mirrored from the host enum (`in_prompt` = 0, `in_chat` = 1, `before_prompt` = 2) and roles likewise (`system` = 0, `user` = 1, `assistant` = 2), because `getContext()` exposes the setter but not the enums. Defaults: `in_chat`, depth 4, `system`, key `default`. Text ≤ 20 000 chars, depth ≤ 10 000.
- The caller's key is namespaced as `loom:<callerId>:<key>`, so extensions cannot collide with or clear each other, and `prompt.list` shows only the caller's own entries.
- The write is **read back** from `context.extensionPrompts`; a host that drops it yields `PROMPT_INJECT_FAILED` instead of a false success.
- The first write registers one Core cleanup for the caller, so unloading an extension removes every injection it made.
- `prompt.clear` takes one `key` or `all: true`; clearing a missing key returns an empty `cleared` list rather than failing.
- **Not supported:** mutating generation itself (`GENERATION_AFTER_COMMANDS`). Its options object is undocumented host internals; wrapping it would be a fragile contract. Observation remains available through `host:generation:started` / `host:generation:ended`.

## Prompt visibility (blocks)

An extension can put a **display-only region** in message text so a UI can be drawn there while the model never reads it:

```
⟦loom:widget⟧{"slot":"hud"}⟦/loom⟧   paired block, payload inside
⟦loom:hud⟧                          pointer, payload lives in Loom state
```

- Grammar lives in `Loom Core/markers.js` (`formatBlock`, `parseBlocks`, `hasBlocks`, `stripBlocks`, `stripBlocksFromMessage`); block ids must match `^[a-z0-9][a-z0-9._-]*$`.
- The host adapter strips blocks from **both** prompt families by listening to SillyTavern's public mutation hooks: `CHAT_COMPLETION_PROMPT_READY` (`{ chat: [...] }`) and `GENERATE_AFTER_COMBINE_PROMPTS` (`{ prompt }`). A stored message keeps its block (so a future renderer can draw it); the model receives the text with the block removed.
- `stripBlocks(text, { replacement })` can keep a compact summary instead of removing the block entirely — the extension decides what the model should still see.
- `prompt.filterStats` (read, ungated) → `{ scanned, stripped }`, for diagnostics without exposing prompt content.
- **Scope:** Loom only removes its own block syntax. Hiding arbitrary user text stays with SillyTavern's regex extension (the rule is user-written and user-visible), which is why Loom does not ship a second regex engine.
- **Rendering lives in Loom UI, not in an extension.** `LoomUI.registerBlock(extensionId, { id, name?, build(context) })` registers a widget kind (business content); the capability to render is part of UI.
- `LoomUI.refreshBlocks(root?)` renders every block under a root (default `#chat`) into a live view, touching text nodes only. Messages without a block are skipped. `disposeMessageBlocks(messageId)`, `listBlocks(extensionId?)` complete the lifecycle; a kind with no renderer, or a `build` that throws, degrades to a hidden placeholder instead of visible syntax.
- Re-rendering a message replaces its widget rather than adding another, and unregistering the owner removes its kinds and mounts.
- Blocks do not appear by themselves: an extension must write the marker into a message. Treat that as a visible side effect — write only when the user asks (a capability plus a menu-slot entry), never on activation or on a host event.
- `LoomUI.rerenderBlocks(extensionId?)` rebuilds the **live** views in place. Rendering replaces the marker with the widget container, so a widget that changes its own data must call this; `refreshBlocks` only finds markers that are still in the message text.

## Built-in Host Events (`loom-host`)

The adapter forwards an allowlist of SillyTavern events as Loom events, with payload `{ source: 'sillytavern', event: <HOST_EVENT_KEY> }`. Raw host arguments are intentionally not forwarded.

| Loom event | SillyTavern event key |
|---|---|
| `host:chat:changed` | `CHAT_CHANGED` |
| `host:message:sent` | `MESSAGE_SENT` |
| `host:message:received` | `MESSAGE_RECEIVED` |
| `host:character:edited` | `CHARACTER_EDITED` |
| `host:worldinfo:updated` | `WORLDINFO_UPDATED` |
| `host:worldinfo:selection:changed` | `WORLDINFO_SETTINGS_UPDATED` |
| `host:generation:started` | `GENERATION_STARTED` |
| `host:generation:ended` | `GENERATION_ENDED` |

Only event keys present in the host's `eventTypes` are attached. The bridge detaches when the `loom-host` extension is unregistered.

## Local package importer (provider 0.2.2; Loom 0.51.0)

Since 0.50.0, `Loom UI/local-importer/` is owned and booted by loom-ui rather than a bundled optional extension. Since 0.51.0, bundled, URL, local package and saved script records appear in the same native installed-extension list. The shared UI delegates enable, reload and remove to the owning source; script editing and local GitHub update preview stay as source-specific row actions. The internal provider registry is not an extension-facing registration API. `LoomUI.getInstalledExtensions()` now returns the merged rows. ZIP/directory inputs, preview, package storage, relocation, GitHub update preview and local runtime management remain in the local adapter; its package-record schema, URL state and account keys are unchanged. `startInstallationManager`/`stopInstallationManager` are internal lifecycle functions. The old local-importer ID remains reserved but absent from the bundled index/runtime, and its old disabled preference is ignored. Static instructions use an internal native help dialog. Usage and author rules: [local import guide](../guides/local-extension-import.md); current decision: [ADR-20261222-012](decisions/ADR-20261222-012.md); ownership decision: [ADR-20261217-011](decisions/ADR-20261217-011.md); earlier provider choice: [ADR-20261211-003](decisions/ADR-20261211-003.md).
The import tools also retain package status counts, batch retry for enabled non-active packages, and batch GitHub checks.

- `archive.js`: `readZip(input: Blob|Uint8Array)` and `readDirectory(FileList, { mode?: 'directory'|'files' })` asynchronously return `[{ path, data: Uint8Array }]`; default directory mode requires every file's nonempty webkitRelativePath. Explicit files mode accepts root filenames only and refuses mixed directory selections. Neither mode invents lost paths or reads unselected siblings. Empty input and missing manifest/entry have actionable package errors; `normalizePackage(files)` returns `{ manifest, files, byteLength }`. UTF-8/NFC paths, unique root/wrapper manifest, store/deflate, CRC and all declared limits are checked before execution. Limits: 512 items, 5 MiB/file, 20 MiB compressed archive and 20 MiB expanded total. No encrypted/ZIP64/multidisk/links/traversal/duplicate canonical names or node_modules.
- `modules.js`: `analyzePackage(pkg, options?)` parses reachable ESM with vendored Acorn 8.16.0 (MIT); no import/eval during preview. Static/re-export/literal dynamic imports, cycles, `@loom/core` and new URL(path, import.meta.url) resources are relocated using a unique native import map and blob URLs. Variable/template/concatenated asset paths use one attempt-owned resource helper and the referencing module's directory; literals validate in preview, dynamic resources on use. Raw assets retain bytes, including JS-as-resource. Preview returns optional notes for runtime paths, never executes expressions; AST identifier names avoid helper shadowing, including Unicode-escaped bindings. Computed import(), bare dependencies and other import.meta forms still reject; resource paths must stay package-local files with no query/hash or absolute URL. `fingerprintPackage(pkg)` is SHA-256 over path/byte lengths and every normalized file byte, sorted by locale-independent UTF-16 comparison; not a signature or author authentication. `materializePackage(pkg, options?)` returns `{ entry, namespace, release }`; release reclaims allocated object URLs/script nodes, not arbitrary executed JavaScript or the browser module cache.
- `storage.js`: `openPackageStore({ scope, indexedDB? })` returns async `list/get/put/remove` and synchronous `close`. Database `loom-local-importer-v1:${scope}`, version 1, store `packages`, keyPath `id`; scope is `JSON.stringify([handle])` for default-user with ST accounts explicitly disabled, otherwise `JSON.stringify([handle, String(created)])` from actual GET `/api/users/me`, with no shared fallback. Each record is `{ schemaVersion: 1, id, manifest, files, byteLength, contentHash, enabled, installedAt, updatedAt }`, files contain Uint8Array, timestamps are integer epoch milliseconds. Missing get returns undefined; writes resolve only at transaction complete. Closed/version-changed stores reject new work while already-started transactions may complete. Package bytes are browser/origin/account-local, not Host entity-file persistence.
- `manager.js`: `createPackageManager({ core, store, rescan?, onChange?, materialize?, analyze?, fingerprint? })` exposes ready/restoring/warning/list/preview/install/setEnabled/reload/remove/close for this provider's session. Operations serialize; preview and commit revalidate bytes and ownership. Enabled saved packages load before ordered start. Missing dependencies keep a visible retryable record; installing a local provider retries candidates, while an external URL provider requires the local consumer's reload. Updates preserve state/grants and restore the prior bytes/runtime on ordinary import/activation/storage failure; restore failures are explicit. Foreign/reserved IDs and changed authors reject.
- `index.js` / `panel.js`: distinct session previewZip/previewDirectory/previewFiles route native ZIP, directory and root-file selections through package validation. The panel checks native picker API presence, guides unsupported/lost-directory inputs to ZIP, renders optional notes as text and reports running only for actual active state. The root panel remains open, with a ZIP shortcut and a default-collapsed “文件夹、GitHub 与旧包恢复” details section; installed package metadata and lifecycle buttons are rendered by Loom UI's shared “安装与扩展” list, while this panel keeps import, preview and update tools. ID, file count and GitHub SHA are in the shared row details; preview file paths/fingerprint are collapsible while dependencies, permissions and compatibility errors remain visible. Details disclosure survives panel rerenders in one session, not a full page reload. Controls have a 32px minimum height on desktop and a 44px minimum height at viewport widths up to 600px or with coarse pointers. Stop suppresses delayed preview/install results and disables retained actions. The UI owner starts a cancellable async session, wait for UI readiness/panel, resolve the real account, then hold an exclusive Web Lock `loom-local-importer:${scope}`. A second tab reports busy; it does not mutate a stale package snapshot. Stop releases owned runtime generations while preserving package bytes/data. Unique attempt entry identity guards late import/factory cleanup; import itself is not abortable. Close waits only started writes, never an unfinished module factory, and cannot undo a write already submitted. No new persistence writes/rollback start after close.
- Local package records remain in their own package store rather than being copied into `loom-ui`'s URL install records; scripts retain their source records too. The native UI merges rows at display time. Rescan still respects disabled records and retries allowed nonactive URL/bundled failures. No new Core/Host events or permission names. All sources use existing lifecycle APIs and normal permission consent; package code shares the page trust boundary.

## Loom UI API (`globalThis.LoomUI`)

Defined in `Loom UI/index.js`, `Loom UI/authoring.js`, `Loom UI/authoring-helpers.js`, `Loom UI/components.js`, `Loom UI/views.js`, and `Loom UI/view-tree.js`. The additive authoring facade is available in runtime 0.47.0.

- `registerComponent(component)` / `registerComponent(extensionId, component)`: register a component owned by Loom UI or by another registered extension. Component ids are global; extensions should namespace them (for example `myext.chart`).
- `listComponents(extensionId?)`: return descriptors (`id`, `extensionId`, `name`, `description`, `container`, `props`, `events`) without mount functions. Cloneable defaults are defensively copied at registration, inspection and resolution; opaque trusted local values remain compatible.
- `createView(options)` / `createView(extensionId, options)`: mount a declarative tree. Options: `{ id?, target?: Element|string, root }`; the target defaults to `document.body`.
- `serializeView(viewId)` / `serializeNode(node)`: plain JSON-compatible data for a mounted view (or any node), with event handlers stripped. Throws for an unknown view id.
- `createViewFromSerialized(serialized, options?)` / `createViewFromSerialized(extensionId, serialized, options?)`: mount a handler-free tree produced by serialization. Rejects any `on` at any level, so a serialized resource cannot smuggle behaviour in.
- `getView(id)`: return a handle with `setRoot`, `reconcileRoot(node)`, `runMountCallbacks()`, `setProps(path, props)`, `setChildren(path, children)`, `appendChild(path, child)`, `remove(path)`, `describe()`, `serialize()`, `destroy()`, and `element`.
- `listViews(extensionId?)`: return `{ id, extensionId, root }` descriptions.
- `destroyAllViews(extensionId?)`: remove all views, optionally scoped to one extension.

### Extension UI Authoring (0.47.0)

- `LoomUI.forExtension(extensionId)` binds an authoring scope to the active Core client generation. Call during synchronous `activate({ id })` (or while the extension is active); a stale scope never revives after re-enable. It owns mounted apps and locally registered components and disposes them on extension cleanup. `scope.dispose()` explicitly expires that scope. This is cooperative lifecycle management in the shared page, not a sandbox.
- `scope.mount({ name?, slot?, target?, timeoutMs?, signal?, onError?, state?, actions?, render })` creates an app and returns its handle synchronously; `app.ready` resolves when mounted or rejects on timeout/error/disposal. Default slot is `panel`; alternatively provide an Element or selector as `target`, but do not combine it with `slot`. Missing containers are retried until the default 15s timeout. `name` is scoped and becomes `extensionId.name`; omitted names are unique. Each app has independent state and renders through the existing keyed view engine.
- App state is a plain finite JSON object (copied and deeply frozen for reads); `setState(patch)` or synchronous updater shallow-merges a JSON patch and renders synchronously. `bind(key)` binds an existing top-level field; its `set(value)` updates that field and returns the app's full state. Render must be synchronous and must not update state or start actions. UI state is local to the app and is **not automatically persisted** to Core or the server; extension authors must explicitly save/recover through their own Core state client if desired.
- `actions` are named async functions receiving `{ signal, state, setState, call }`. `app.actions[name]` exposes `pending`, `error`, `result`, `run(...args)` and cooperative `cancel()`. `cancel()` returns a boolean indicating whether an action was cancelled; the running `run()` Promise resolves with the cancellation failure envelope. Repeated run while pending reuses the same Promise; result envelopes resolve as `{ success, data }` or `{ success: false, error }`. Disposal cancels action signals and rejects late context updates/calls, but cannot stop arbitrary synchronous JavaScript or roll back an already submitted external side effect.
- `app.destroy()` disposes one app; scope disposal/unregister disposes every owned app and component. `status`, `error`, `element`, `signal`, `ready`, `refresh()` are exposed on the app.
- `LoomUI.nodes` provides plain existing-tree constructors: `text`, `button`, `row`, `column`, `card`, `input`, `textarea`, `toggle`, `select`, `field`, `actionButton`, and `feedback`. `key` is extracted as a reconciliation key, not forwarded as a component prop. `field(label, control, { hint, error })` wraps a control with a real label and accessible description/error. Bound input/textarea/select values are strings; toggle is boolean. `input`/`textarea` default to `change`; `{ event: 'input' }` opts into live edits and binds only that event. Native input composition is respected by the built-in control. Numeric values require explicit conversion and validation.
- `nodes.actionButton` reflects pending state and calls the action without passing a DOM event as business input. `nodes.feedback` prioritizes pending, error, empty, then message. `LoomUI.paginate(items, { page = 1, pageSize = 10 })` slices a local array without mutation or Host access; page is clamped, pageSize must be a positive safe integer, and empty input yields page 1 of 1.
- `scope.componentId(name)`, `scope.registerComponent(definition)` and `scope.registerCompositeComponent(definition)` provide extension-prefixed component IDs; scope cleanup unregisters only definitions still owned by that scope. The existing global `registerComponent`, `registerCompositeComponent`, `createView`, `createViewFromSerialized`, `mountToSlot`, and explicit view mutation APIs remain supported and retain their prior ownership/cleanup behavior.

See [UI author guide](../guides/ui-authoring.md), [examples](../../examples/ui-authoring/README.md), and [CHG-20261213-062](history/recent/CHG-20261213-062.md).

Views and components are removed automatically when their owning extension is unregistered from Loom Core.

### Node Shape

A node is a shorthand string (rendered as `text`) or `{ component, props?, children?, on?, key? }`. `children` are only allowed on components declared as `container`. `key` is an optional string or finite number that identifies a child across updates (siblings must not repeat a key). Event handlers declared in `on` receive `{ event, payload, path, viewId, extensionId }`; handlers are invoked with isolation so a throwing handler cannot break rendering.

### Component Lifecycle

`mount(props, context)` receives a context with `{ emit, path, extensionId }` plus two registration hooks:

- `context.onCleanup(fn)` — teardown that runs when the node leaves the DOM: view destroyed, root replaced, or a structural change rebuilt the tree. Cleanups run **most recent first**, before the component's `unmount`, and failures are reported without stopping the rest. This is what lets a component own document-level listeners without leaking them.
- `context.onMount(fn)` — work that needs a *connected* element (focus moves, size measurement). The engine runs it after the tree is attached, parent-first, once per mount. It does not re-run on in-place prop updates, and does re-run after a structural rebuild.

A component may declare `unmount(element, props, context)` for teardown that needs the element; it runs after cleanups. Components without `update` fall back to a rebuild on `setProps`, which disposes and re-mounts them, so cleanups and mount callbacks run again.

`components.js` validates and stores `mount`, `update` and `unmount`; descriptors never expose handlers.

### Built-in Components

`text`, `button`, `input`, `toggle`, `select`, `card`, `row`, `column`, `grid`, `divider`, `list`, `badge`, plus (0.14.0) `image`, `tabs`, `modal`, `menu`. Props are validated by type and required flag; unknown props are rejected. Text values are assigned via `textContent`, never injected as HTML.

`grid` accepts `columns` (number), `responsive` (boolean, default `true`) and `gap`. When `responsive` is on, the grid collapses to a single column at viewport widths ≤ 768px; columns are applied through the `--loom-columns` CSS variable so the stylesheet can override them in media queries.

New in 0.14.0:

- `image`: `src` (required), `alt` (required), `caption`, `fit` (`cover`/`contain`). Only `http:`, `https:`, `data:` and `blob:` sources are accepted; anything else throws at mount **and** at update (an update that throws rolls the tree back). Emits `load` / `error` with `{ src }`; rendered with `loading="lazy"`.
- `tabs`: container, `labels` (string array) with children in label order, `active` (default 0). **Controlled**, like `modal`: clicking a tab or pressing an arrow/Home/End key emits `change` with `{ index }` and moves focus, but the visible panel only changes when the caller passes a new `active`. This keeps `describe()`/`serialize()` truthful about what is on screen instead of tracking a local selection the tree does not know about.
- `modal`: container, `open` (required), `title`, `closable` (default true). Controlled: the close button, backdrop and Escape only emit `close`, the caller must set `open: false`. Escape is handled by a **document-level** listener released through `onCleanup`, so it works regardless of where focus sits and cannot outlive the view. Opening moves focus into the dialog (via `onMount`, so it works when the modal is created already open) and closing restores focus to the opener when it is still connected. Tab/Shift+Tab wrap between the dialog's focusable controls.
- `card`: an empty `title`/`subtitle` is hidden rather than left as a blank node.
- `menu`: `items` (`[{ id, label }]`), emits `select` with `{ id }`.

### Partial Updates, Reconciliation and Serialization

- `setProps(path, props)` reuses compatible updated components or rebuilds only their subtree. Root fallback synchronizes handle.element, indexes and cleanup lifetime. `reconcileRoot(node)` incrementally updates a full candidate tree and returns the same handle; `setRoot` remains full rebuild. Prepare before commit, retire old nodes only after success. Invalid props/keys, partial mount, update or placement failure restores engine-managed tree/DOM/handlers and disposes candidate resources. A custom update whose rollback also throws destroys the affected view and reports `AggregateError`; arbitrary external effects cannot be reversed.
- `setChildren(path, children)` reconciles instead of rebuilding: children are matched by `key` (or, when unkeyed, by index + component id). Matched children keep their element, listeners and internal state; only inserted children are mounted and only removed children are disposed (leaves first, then `onCleanup`, then `unmount`). Matching children whose props changed are updated in place; a changed component id at the same position is remounted.
- `appendChild` mounts just the new child; `remove` disposes just that subtree.
- Reorder restores accidental focus/selection loss by identity; a successful deliberate component focus/selection change wins (for example modal close restores its opener), while failure forces restoration of the old snapshot. Unchanged unavailable-provider nodes can stay inert while siblings update/remove them; modifying or newly mounting unavailable nodes rejects. Same-id registration of a new definition remounts it rather than reusing disposed instances.
- `setRoot` replaces the whole tree; that is the one path that legitimately rebuilds everything, and it restores focus/selection/scroll by path.
- A component `mount` may return `{ element, content }`; when `content` is a function `(index) => Element`, each child gets its own container (used by `tabs` for panels).
- Serialization drops handlers and non-JSON prop values (functions, symbols, `undefined`) but **keeps `key`**, so a re-mounted list keeps its identity semantics. `runMountCallbacks()` flushes deferred connected callbacks for initially detached nested views. View id, target and extensionId are not part of the tree and must be supplied again on mount.

### Layout and Mobile Constraints

- Panel/drawer widths use fluid values (`min(440px, 100%)`), never fixed pixel widths, so narrow viewports stay usable.
- Interactive controls keep a minimum 44×44px tap target and use `touch-action: manipulation`.
- The panel body is a single column flex container with a sticky header; content scrolls inside it.
- Long identifiers and contract JSON wrap (`overflow-wrap: anywhere`) instead of forcing horizontal scroll.
- Breakpoints are literal values in CSS (media queries cannot read CSS custom properties); currently 768px for grids and 600px for panel chrome.
- No hover-only interactions and no fixed-position coordinates are required by components.

### Settings Entry

The extension settings panel (`#extensions_settings`) contains an inline drawer `#loom_settings_entry` with runtime counts, conflict count, host status and a button that opens the Loom panel. The drawer relies on SillyTavern's global `.inline-drawer-toggle` handler; do not add a second click listener or the drawer will toggle twice.

### UI Capabilities

- `loom-ui:ui.components` (null input, read effect): detached JSON component descriptors. Undefined defaults are absent; non-JSON local defaults are omitted and marked defaultOmitted: true. The local LoomUI.listComponents facade retains builder metadata.
- `loom-ui:ui.views` (null input, read effect): detached JSON view descriptions without handlers. Non-JSON props are omitted per node and named in omittedProps. Local view/facade behavior is unchanged.

### Extension List

The panel renders `#loom_extensions` from `listExtensionStates()`: name, id, version, lifecycle badge (已装载 / 已激活 / 已停用 / 失败 / 直接注册), declared dependencies and permissions, and the recorded error for a failed extension. It refreshes from the `core:extension:*` lifecycle events, so a load or activation failure is visible without reopening the panel. `#loom_extension_state_count` summarises active/failed counts.

### Permission Section (0.46.0)

The panel renders one collapsed group per currently registered extension in `#loom_permissions`. `summarizePermissions({ capabilities, extensions, states, granted, requests })` joins that owner's manifest permissions, open requests and retained grants into the primary list. Each row contains permission, granted, declared, requested, requestIds, reason and requiredBy; each group contains extensionId, name, state, permissions and availablePermissions. Capability permissions/servicePermissions constrain callers, so they never imply that a provider itself needs a grant. Other capability permissions remain in a separately collapsed advanced list, excluded from primary batch operations.

`buildPermissionSectionHtml(rows, { openExtensions })` and `countGranted(rows)` are pure builders. Single toggles read live Core grants; grant/revoke batches act only on the selected group's current primary rows. Internal `applyPermissionDecision(runtime, extensionId, permission, approved)` first requires the owner to remain registered, resolves older requests for that pair as denied, then applies one final grant/revoke. This retires stale UI prompts without changing Core's direct grant API semantics. The panel preserves open groups, advanced expansion, focus and scroll across redraws, and refreshes permission/reminder surfaces on request/resolution/lifecycle events. Unregistered disabled packages are not executed to populate the list; re-enable them to manage their retained grants. Existing grants survive normal disable/re-enable, reload and same-ID update; never-held added permissions stay off until manual approval. No persistence-schema migration.

Capability entries separately show contract version, provider availability/dependency status, effects, host compatibility, operation permissions (call chain) and service permissions (immediate caller). See the [permission guide](../guides/permission-management.md).

### Consent Reminder (0.46.0)

Unheld open requests produce a compact `#loom_consent` reminder through the existing view engine. `summarizeRequests` still joins request/capability contracts for local consumers; `describeContract` remains available, but full contract summaries are no longer repeated in the reminder. `buildConsentNodes(summaries, { review, deny })` groups by extension, renders at most three groups and offers a view-all entry when needed. “管理权限” opens the shared panel and expands the matching group; “暂不授权” resolves that group's displayed request IDs as denied, leaving grants off. There are no inline grant buttons. The reminder is hidden while the panel is open, reappears on close if needed, and disappears when no unheld requests remain. Core owns the queue; rejection is not a persistent block on future requests and never automatically grants on re-request.
