import "./top-only"
import "@fontsource-variable/source-sans-3"
import "@fontsource-variable/source-sans-3/wght-italic.css"
import "@fontsource-variable/source-serif-4"
import "@fontsource-variable/source-serif-4/wght-italic.css"
import "@fontsource-variable/source-code-pro"
import "@fontsource-variable/source-code-pro/wght-italic.css"
import {
  launch as launchNsite,
  focusInstance,
  revealInstance,
  launchSystem,
  mountWithLoading,
  wipe,
  destroyByNappId,
  reinstallFiles,
  reloadIframesByNappId,
  callIframe,
  replayActions,
  tileWindows,
  bestFitPack,
  setStageSettling,
  broadcastTheme,
  nappOriginFor,
  bootNapp,
  bootDevApp,
  setDevHandle,
  setDevUrl,
  removeDevHandle,
  setInstanceIdSerial,
  teardownSpaceWindows,
  unmountNappWindows,
  listOpenWindows,
  setActiveSpace,
  isWindowInactive,
  moveWindowToSpace,
  markPackNew,
  packNewFitsOnScreen,
  clearPackNew,
  placeInFreeSpot,
  hasOpenWindow,
  findOpenSystemWindow,
  allInstanceIds,
  resolveViewPayload,
  isViewAction,
  applyNappPolicy,
  closeNappletSubs,
  launchNapplet,
  reloadNappletWindows,
  syncStageBottomSpacer,
  getStageBounds,
  readNappFiles,
  setNappLogSink,
  setLocalInstaller,
  findOpenWindowByNappId
} from "./sandbox/host.js"
import {
  authors as kitAuthors,
  badge,
  button,
  chip,
  empty,
  icon,
  overline,
  tab
} from "./system-napps/ui.js"
import { nappNameText } from "./napp-name.js"
import { openDialog } from "./dialog.js"
import {
  promptNappPolicy,
  promptSharedSpace,
  promptAppGrants,
  NEW_SPACE,
  type PolicyPromptOpts
} from "./napp-permissions.js"
import {
  buildShareLink,
  decodePayload,
  defaultActionFrom,
  encodePayload,
  parseShareLink,
  type LinkAction,
  type LinkWindow,
  type ShareLink
} from "./share-link.js"
import { resolveInput } from "./nsite/resolve.js"
import { formatPayload } from "./utils.js"
import {
  fetchManifest,
  fetchNsite,
  manifestRelays,
  blobServers,
  manifestPaths,
  NSITE_NAMED_KIND,
  NAPP_NAMED_KIND,
  WASM_NAMED_KIND
} from "./nsite/fetch.js"
import { ensureReplicatedAll, type ReplicationTarget } from "./nsite/heal.js"
import { pruneArtifacts } from "./nsite/artifact-cache.js"
import { openShareDialog, type ShareCheck, type ShareWindow } from "./share-dialog.js"
import {
  resolveNapplet,
  declaredDomains,
  isNappletKind,
  nappletDomains,
  loadNappletFromManifest,
  NAPPLET_NAMED_KIND,
  type ResolvedNapplet
} from "./nsite/napplet.js"
import {
  collectLocalFolder,
  collectLocalFiles,
  isWasmDevUrl,
  isWasmDirHandle,
  isWasmListing,
  slug
} from "./nsite/local.js"
import {
  directIconSrc,
  iconBlobFrom,
  iconBlobFromDir,
  installedIconSrc,
  installedIconSources
} from "./nsite/icon.js"
import { reconnectIfNeeded } from "./signers/index.js"
import { disconnectBunkerSigner } from "./signers/nip46.js"
import { forgetLocalKey } from "./signers/local.js"
import { resetRefusal, setLoginStatusSink } from "./login.js"
import * as account from "./account.js"
import { clearDecisions, onRowRevoked } from "./permissions.js"
import { openPopover } from "./popover.js"
import { setPointer, getPointer } from "./pointer.js"
import { moveBefore } from "./dom.js"
import { buildHandlerBody, type HandlerBodyOpts } from "./system-napps/handler.js"
import { suggestionRow } from "./suggestion-row.js"
import * as persist from "./persistence.js"
import * as handlers from "./handlers.js"
import * as routes from "./action-routes.js"
import type {
  SuggestionItem,
  NsiteResult,
  NsiteFile,
  NappWindowState,
  NappPolicy,
  SystemCtx,
  NappWindow,
  LaunchOpts,
  InstalledApp,
  DefaultAction,
  Position
} from "./types.js"
import {
  registry as systemRegistry,
  slashCommands,
  list as systemList,
  actionRegistry,
  slashActions,
  actionList
} from "./system-napps/index.js"
import { pool } from "@nostr/gadgets/global"
import { loadFollowsList } from "@nostr/gadgets/lists"
import type { NostrEvent } from "@nostr/tools/pure"
import { naddrEncode, npubEncode } from "@nostr/tools/nip19"
import * as relayAuth from "./relay-auth.js"
import { buildUserIndex, loadNostrUserIndexed } from "./user-search.js"
import { verifyEvent } from "./verify.js"
import { destroyStore } from "./store.js"
import { hardenPublish } from "./pool-publish.js"

console.info(`nostrapps build ${__BUILD__.id}${__BUILD__.dirty ? "-dirty" : ""} ${__BUILD__.date}`)

pool.trackRelays = true
// Relays capture pool.verifyEvent when they connect: set it before any does.
pool.verifyEvent = verifyEvent
// A socket that died quietly (wifi off, sleep) still reads as open, and its
// subscriptions wait on it for good. Pinged, it closes and they can reopen.
pool.enablePing = true
// …and until the ping finds it, a publish over it times out: given longer, and
// checked and sent again on a fresh connection when it does (pool-publish.ts).
hardenPublish(pool)

// gadgets' list fetchers (lists.ts) fill their relay set with
// randomPick(hardcodedRelays), and every loader except kind 3 and 10002 is
// built with an EMPTY hardcoded list — `serial++ % 0` is NaN, so the pick is
// `undefined` and three of them get pushed per request. Those reach the pool
// as the literal string "undefined" and each opens a doomed wss://undefined/
// socket. Drop those before they become connections; this also catches any
// other junk relay hint that reaches us.
const relayAllowed = pool.allowConnectingToRelay
pool.allowConnectingToRelay = (url, operation) => {
  // Only the host is checked, and only for junk: subscribeMap does NOT
  // normalize, and a legitimate fallback arrives here bare ("relay.damus.io"),
  // so requiring a scheme would silently disable those.
  const host = typeof url === "string" ? url.replace(/^wss?:\/\//, "").split(/[/?#]/)[0] : ""
  if (!host || host === "undefined" || host === "null") return false
  return relayAllowed ? relayAllowed(url, operation) : true
}
pool.automaticallyAuth = () => {
  // Nothing while logged out: the challenge sits unanswered, and the pool asks
  // here again on every use of the relay, so the first use after login arms it.
  // currentSigner() is never null (it falls through to the extension), so the
  // account is the check. Otherwise a signer is handed back even when auto-auth
  // is off: returning non-null is what routes challenges to us at all, and the
  // wrapper then decides per challenge — auto mode signs everything; otherwise
  // a stored per-relay decision is honored or a confirmation toast is shown and
  // remembered.
  if (!account.getPubkey()) return null
  return relayAuth.relayAuthSigner()
}

const stage = document.getElementById("stage")!
const form = document.getElementById("launch-form")!
const input = document.getElementById("nsite-input") as HTMLInputElement
// The input reads "loading…" while windows are on their way (a restore, a
// link import); its own placeholder is back once the last holder lets go.
const inputPlaceholder = input.placeholder
let loadingHolds = 0
function holdLoading(): () => void {
  if (loadingHolds++ === 0) input.placeholder = "loading…"
  let held = true
  return () => {
    if (!held) return
    held = false
    if (--loadingHolds === 0) input.placeholder = inputPlaceholder
  }
}
const suggestions = document.getElementById("suggestions")!
const localFolderInput = document.getElementById("local-folder") as HTMLInputElement
const tileBtn = document.getElementById("tile-windows")!
const packToggleBtn = document.getElementById("pack-toggle")!
const spacesBar = document.getElementById("spaces-bar")!
// Swap the placeholder glyphs for consistent SVG icons.
tileBtn.replaceChildren(icon("tile"))

tileBtn?.addEventListener("click", () => tileWindows(stage))

// ─── spaces (saved window configurations) ──────────────────────
// The live window set lives in persistence's `open`; each space owns its own
// `open` snapshot. currentSpaceId tracks which we're showing.
let currentSpaceId = persist.getCurrentSpaceId()
// Spaces whose windows are mounted in this session. Switching to a space the
// first time mounts its windows; after that we just toggle visibility, so the
// windows (and their iframe state) survive switches.
const materializedSpaces = new Set<string>()

// ─── pack mode (Packery-style auto-layout on move/resize) ───────
// Pack mode is per-space, stored in the spaces document (space.packMode).
let packModeOn = persist.getSpacePackMode(currentSpaceId)

// Re-entry guard: bestFitPack itself fires onStateChange (per persisted
// position) which would loop right back here. We coalesce all state
// changes during a single tick into one rAF-scheduled pack, and skip
// scheduling while the pack is mid-flight.
//
// Also skip while a drag or resize is in progress (`body.napp-dragging` /
// `body.napp-resizing`): each runs its own focused live-pack which
// already keeps the operating window's style untouched. A generic
// bestFitPack here would re-include it and fight the user's input.
let repackQueued = false
let repackInProgress = false
function maybeRepack() {
  if (!packModeOn || repackInProgress || repackQueued) return
  if (
    document.body.classList.contains("napp-dragging") ||
    document.body.classList.contains("napp-resizing")
  ) {
    return
  }
  repackQueued = true
  requestAnimationFrame(() => {
    repackQueued = false
    // packModeOn is read again here, not just at schedule time: a space switch in
    // between (moving a window out of a packed space into a freeform one) would
    // otherwise land this pack on the space we arrived in and flatten a layout
    // that was never meant to be packed.
    if (!packModeOn || floatNewWithoutRoom()) return
    repackInProgress = true
    try {
      bestFitPack(stage)
    } finally {
      repackInProgress = false
    }
  })
}

// A new window packs into the grid only if it lands on screen. With no room
// left there it would go below the fold, so it stays floating where it opened
// and the space goes to free mode, which leaves the grid as it is.
function floatNewWithoutRoom(): boolean {
  if (packNewFitsOnScreen(stage)) return false
  clearPackNew()
  packModeOn = false
  applyPackMode()
  scheduleSpacesBar()
  setStatus("Grid full, switched to free mode")
  return true
}

function applyPackMode() {
  // Distinct glyph per state: a 4-quadrant grid when active, the pack-corners
  // hint when off (opacity alone wasn't a clear enough signal).
  packToggleBtn?.replaceChildren(icon(packModeOn ? "grid" : "pack"))
  // The tooltip names the mode the click switches TO, not the current one.
  const packLabel = packModeOn ? "free mode" : "grid mode"
  packToggleBtn?.setAttribute("title", packLabel)
  packToggleBtn?.setAttribute("aria-label", packLabel)
  // The drag handler (in napp-window.js) reads this class to decide
  // whether to render a drop placeholder during the drag.
  stage?.classList.toggle("pack-mode", packModeOn)
  persist.setSpacePackMode(currentSpaceId, packModeOn)
  if (packModeOn) maybeRepack()
}

packToggleBtn?.addEventListener("click", () => {
  packModeOn = !packModeOn
  applyPackMode()
  scheduleSpacesBar()
})

applyPackMode()

// Feed the launcher's own cursor into the shared pointer store (cursor-anchored
// UI like the action-handler popover reads it). Napp-dispatched actions instead
// carry the in-iframe pointer, converted to screen coords in host.ts.
window.addEventListener("pointermove", e => setPointer(e.clientX, e.clientY), { passive: true })

// ─── theme store ────────────────────────────────────────────────
const THEME_KEY = "nostrapps:theme"
const themeSubs = new Set<(choice: string) => void>()
function applyTheme(choice: string) {
  if (choice === "light" || choice === "dark") {
    document.documentElement.dataset.theme = choice
  } else {
    delete document.documentElement.dataset.theme
  }
}
const theme = {
  get() {
    return localStorage.getItem(THEME_KEY) || "auto"
  },
  set(choice: string) {
    if (choice === "auto") localStorage.removeItem(THEME_KEY)
    else localStorage.setItem(THEME_KEY, choice)
    applyTheme(choice)
    for (const fn of themeSubs) fn(choice)
  },
  subscribe(fn: (choice: string) => void) {
    themeSubs.add(fn)
    return () => themeSubs.delete(fn)
  }
}
applyTheme(theme.get())
theme.subscribe(() => broadcastTheme())

// Header theme toggle — a single button that cycles light → dark → auto, showing
// the current state with the same glyphs as the Settings theme row. (Experiment;
// Settings still has the full switcher.)
const THEME_CYCLE = ["light", "dark", "auto"]
// Only ☀ defaults to a wide color emoji, so it gets the text-presentation
// selector (\uFE0E) to stay monochrome; ☾/◐ are already plain glyphs.
const THEME_GLYPH: Record<string, string> = {
  light: "☀︎",
  dark: "☾",
  auto: "◐"
}
const themeToggleBtn = document.getElementById("theme-toggle")!
function renderThemeToggle(choice: string) {
  themeToggleBtn.textContent = THEME_GLYPH[choice] || THEME_GLYPH.auto
  themeToggleBtn.title = `Theme: ${choice}`
}
themeToggleBtn.addEventListener("click", () => {
  const next = THEME_CYCLE[(THEME_CYCLE.indexOf(theme.get()) + 1) % THEME_CYCLE.length]
  theme.set(next)
})
renderThemeToggle(theme.get())
theme.subscribe(renderThemeToggle)

// ─── log bus ────────────────────────────────────────────────────
// Each entry is `{ seq, at: msTimestamp, msg }`; seq only grows, so a view can
// append what is new and drop what was evicted. Consumers (currently /logs)
// format the timestamp how they want. A napp keeps its last
// LOG_KEEP_PER_NAPP lines, so a noisy one only pushes out its own; the whole
// log keeps LOG_KEEP.
const LOG_KEEP = 2000
const LOG_KEEP_PER_NAPP = 200
const logHistory: Array<{ seq: number; at: number; msg: string; source: string }> = []
const logCounts = new Map<string, number>()
const logSubs = new Set<() => void>()
let logSeq = 0
function pushLog(source: string, msg: string) {
  logHistory.push({ seq: ++logSeq, at: Date.now(), msg, source })
  const n = (logCounts.get(source) ?? 0) + 1
  logCounts.set(source, n)
  if (source !== "launcher" && n > LOG_KEEP_PER_NAPP) {
    logHistory.splice(
      logHistory.findIndex(e => e.source === source),
      1
    )
    logCounts.set(source, n - 1)
  }
  if (logHistory.length > LOG_KEEP) {
    const gone = logHistory.shift()!
    logCounts.set(gone.source, logCounts.get(gone.source)! - 1)
  }
  notifyLogs()
}
function notifyLogs() {
  for (const fn of logSubs) {
    try {
      fn()
    } catch {}
  }
}
function setStatus(msg: string) {
  pushLog("launcher", msg)
}
const logs = {
  history: () => logHistory.slice(),
  clear() {
    logHistory.length = 0
    logCounts.clear()
    notifyLogs()
  },
  subscribe(fn: () => void) {
    logSubs.add(fn)
    return () => logSubs.delete(fn)
  }
}

const appSubs = new Set<() => void>()
function notifyAppsChanged() {
  for (const fn of appSubs) {
    try {
      fn()
    } catch {}
  }
}

// ─── account actions ────────────────────────────────────────────
// Logging in lives in login.ts — the settings panel and the prompt a napp
// raises when it asks for a key nobody has connected build the same controls
// from there. Its progress lines come back through here.
setLoginStatusSink(setStatus)
// The host's records of what it did for a napp (each relay's answer to a
// publish) and a napp's own report lines (window.napp.log) join the same
// log, prefixed with the source.
setNappLogSink((source, msg) =>
  pushLog(source, `[${source === "launcher" ? source : nappNameText(source)}] ${msg}`)
)
// napp.dev.installLocal: a napp granted `dev` hands over an app's files, and
// they install the way a picked folder does.
setLocalInstaller(async (files, by) =>
  installLocalApp(await collectLocalFiles(files, "local", setStatus), by)
)
// A prompt's "deny always" unticked a row: an installed napp's origin learns
// it, so its window.nostr drops the methods from the next load on.
onRowRevoked(nappId => {
  if (nappId.startsWith("napplet~") || !persist.getInstalledApp(nappId)) return
  applyNappPolicy(nappOriginFor(nappId), nappId, { reload: false }).catch(() => {})
})

// The kit's author(): profiles through the loader that feeds the search
// index, a click opens the profile, and the account's follow list gives the
// petnames and who is followed.
kitAuthors.use({
  load: loadNostrUserIndexed,
  npub: npubEncode,
  open: pubkey => void handlers.dispatchAction("launcher", "profile", pubkey).catch(() => {})
})
function viewerFollows(pk: string | null) {
  if (!pk) return kitAuthors.viewer(null)
  loadFollowsList(pk)
    .then(list => {
      if (account.getPubkey() === pk) kitAuthors.viewer(list.event)
    })
    .catch(() => {})
}
account.subscribe(viewerFollows)
viewerFollows(account.getPubkey())

async function disconnect(): Promise<void> {
  if (account.getType() === "nip46") {
    try {
      await disconnectBunkerSigner()
    } catch {}
  }
  if (account.getType() === "local") forgetLocalKey()
  account.clearPubkey()
  // Logging out is a fresh start: a napp that was told "later" earlier gets to
  // ask again.
  resetRefusal()
  setStatus("Disconnected")
}

const uninstallingNapps = new Set<string>()

async function finalizeNappRemoval(nappId: string, actionLabel = "Uninstalling") {
  clearDecisions(nappId)
  persist.forgetInstalledNapp(nappId)
  persist.clearPolicy(nappId)
  persist.clearNappletStorage(nappId)
  persist.clearNappletConfig(nappId)
  persist.forgetWindowSize(nappId)
  closeNappletSubs(nappId)
  handlers.removeApp(nappId)
  removeDevHandle(nappId)
  setStatus(`${actionLabel} ${nappId}…`)
  // Its records are gone, so this list is what still knows the origin: a
  // failed wipe is retried at the next boot, and erase all data finds it.
  persist.rememberEphemeralOrigin(nappId)
  try {
    if (nappId.startsWith("napplet~")) {
      await pruneArtifacts(
        persist
          .getInstalledEvents()
          .filter(event => isNappletKind(event.kind))
          .flatMap(event => event.tags.filter(t => t[0] === "x" && t[1]).map(t => t[1]))
      )
    }
    await wipe(nappId)
    persist.forgetEphemeralOrigin(nappId) // origin is clean; nothing left to sweep
    setStatus(`${actionLabel === "Wiping" ? "Destroyed" : "Uninstalled"} ${nappId}`)
  } catch (err: any) {
    setStatus(`Wipe error: ${err.message}`)
    throw err
  }
}

// Wipe every trace of the launcher: every napp's origin storage, every
// `nostrapps:*` localStorage entry, the launcher's IndexedDB, caches, and any
// OPFS data. Then reload to a clean slate. Confirm gated upstream.
async function factoryReset() {
  setStatus("Starting full reset…")

  // 1. Every napp we know of, before the spaces that list some of them go:
  //    installed, dev and temp ones, and whatever any space has open.
  const allNappIds = new Set<string>(persist.getInstalledNappIds())
  for (const { window: w } of persist.allOpenWindows()) {
    if (w.nappId && !w.system) allNappIds.add(w.nappId)
  }

  // 2. Nothing runs while it is wiped: every napp window comes down, and the
  //    spaces with them.
  for (const nappId of unmountNappWindows()) allNappIds.add(nappId)
  persist.clearSpaces()

  // 3. Wipe each napp's origin. A napplet has none; what it kept is under
  //    `nostrapps:*`, cleared below.
  const failed: Array<{ nappId: string; error: string }> = []
  for (const nappId of allNappIds) {
    if (nappId.startsWith("napplet~")) continue
    setStatus(`Wiping ${nappNameText(nappId)}…`)
    try {
      await wipe(nappId)
    } catch (err: any) {
      failed.push({ nappId, error: err?.message ?? String(err) })
    }
  }

  // A napp we could not wipe still has its data. Stop before the launcher's
  // own records go, so the next attempt still knows what to wipe, and say so.
  if (failed.length) {
    setStatus(
      `Erase stopped: ${failed.length} app${failed.length === 1 ? "" : "s"} could not be wiped`
    )
    const list = document.createElement("ul")
    for (const f of failed) {
      const li = document.createElement("li")
      li.textContent = `${nappNameText(f.nappId)}: ${f.error}`
      list.append(li)
    }
    const intro = document.createElement("p")
    intro.textContent =
      "Nothing else was erased. These apps still have their data, so the " +
      "launcher's records of them were kept. Try again after the reload."
    const body = document.createElement("div")
    body.append(intro, list)
    await openDialog<void>({
      title: "Erase stopped",
      body,
      actions: [{ label: "ok", value: undefined, variant: "primary", autofocus: true }],
      dismissValue: undefined
    })
    // The windows and spaces are gone; a reload rebuilds the launcher around
    // what is left.
    location.reload()
    return
  }

  // 2. Clear every `nostrapps:*` localStorage key.
  setStatus("Clearing localStorage…")
  const lsKeys = []
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)
    if (k && k.startsWith("nostrapps:")) lsKeys.push(k)
  }
  for (const k of lsKeys) localStorage.removeItem(k)
  try {
    sessionStorage.clear()
  } catch {}

  // 3. Drop every IndexedDB on the launcher origin.
  setStatus("Clearing IndexedDB…")
  try {
    if (typeof (indexedDB as any).databases === "function") {
      const dbs: any[] = await (indexedDB as any).databases()
      await Promise.all(
        dbs.map(
          (d: any) =>
            new Promise<void>(resolve => {
              if (!d.name) return resolve()
              const req = indexedDB.deleteDatabase(d.name)
              req.onsuccess = () => resolve()
              req.onerror = () => resolve()
              req.onblocked = () => resolve()
            })
        )
      )
    }
  } catch {}

  // 4. CacheStorage on the launcher origin.
  if (typeof caches !== "undefined") {
    try {
      const keys = await caches.keys()
      await Promise.all(keys.map(k => caches.delete(k)))
    } catch {}
  }

  // 5. OPFS (used by @nostr/gadgets/redstore for the global event store).
  // Close and erase the store properly first, then sweep whatever is left.
  setStatus("Erasing event store…")
  try {
    await destroyStore()
  } catch (err) {
    console.warn("[reset] closing the event store failed", err)
  }
  if (navigator.storage?.getDirectory) {
    try {
      const root = await navigator.storage.getDirectory()
      const entries = []
      for await (const handle of root.values?.() ?? []) {
        entries.push(handle.name)
      }
      for (const name of entries) {
        try {
          await root.removeEntry(name, { recursive: true })
        } catch {}
      }
    } catch {}
  }

  // 6. Service workers on the launcher origin (probably none, but be sure).
  if (navigator.serviceWorker?.getRegistrations) {
    try {
      const regs = await navigator.serviceWorker.getRegistrations()
      await Promise.all(regs.map(r => r.unregister()))
    } catch {}
  }

  setStatus("Reset complete — reloading…")
  setTimeout(() => location.reload(), 400)
}

function loadFolder() {
  localFolderInput.click()
}

async function uninstall(nappId: string) {
  const wasInstalled = !!persist.getInstalledApp(nappId)
  uninstallingNapps.add(nappId)

  // Destroy any open windows; their onDestroy chain runs the per-instance
  // cleanup and (when the last open instance dies) the global wipe path.
  try {
    destroyByNappId(nappId)
    routes.forgetRoutesTo(nappId)
    routes.forgetDefaultsTo(nappId)

    // Close any remaining (closed) sessions in persistence so they don't
    // linger as orphan entries.
    for (const s of persist.readOpen()) {
      if (s.nappId === nappId) {
        persist.removeOpen(s.instanceId)
      }
    }

    if (wasInstalled) {
      await finalizeNappRemoval(nappId, "Uninstalling")
    }
  } finally {
    uninstallingNapps.delete(nappId)
    refreshSuggestions()
  }
}

function capabilitiesFromEvent(event: { tags: string[][] } | null | undefined): string[] {
  if (!event) return []
  const actions = []
  for (const t of event.tags) {
    if (t[0] === "action" && typeof t[1] === "string" && t[1]) {
      actions.push(t[1])
    }
  }
  return actions
}

// NIP-5D capability domains declared in a manifest: a napp's requires tags, a
// napplet's R and O. The host only performs the NAP shell handshake for apps
// that asked for the seam.
function requiresFromEvent(event: { kind: number; tags: string[][] } | null | undefined): string[] {
  return event ? declaredDomains(event) : []
}
// The ones a napplet can do without (its O tags), for the permission screen.
function optionalFromEvent(event: { kind: number; tags: string[][] } | null | undefined): string[] {
  return event && isNappletKind(event.kind) ? nappletDomains(event).optional : []
}

// Update flow: re-fetch the manifest + files at the same target, swap them
// into the napp's existing origin storage (no new window), persist the new
// version, and force any open iframes to reload so they pick up new files.
async function updateNapp(target: {
  pubkey: string
  dTag: string
  relayHints: string[]
  kind?: number
  version?: string
}) {
  if (!target?.pubkey) throw new Error("updateNapp: missing pubkey")
  console.debug("[launch] updateNapp", {
    pubkey: target.pubkey,
    dTag: target.dTag,
    relayHints: target.relayHints
  })
  if (target.kind != null && isNappletKind(target.kind)) return updateNapplet(target)
  setStatus(`Checking update…`)
  const updateResult = (await fetchNsite(target, setStatus)) as unknown as NsiteResult
  const { nappId, files, title, manifest } = updateResult
  // Before the files land on the installed app's origin.
  if (manifest) persist.assertSameAuthor(nappId, manifest.pubkey)
  const label = title || nappId
  setStatus(`Updating ${label}…`)
  await reinstallFiles(nappId, files, setStatus, label)
  if (manifest) persist.storeInstalledEvent(manifest)
  handlers.addApp(nappId, capabilitiesFromEvent(manifest))
  const reloaded = reloadIframesByNappId(nappId)
  setStatus(
    `Updated ${label}` +
      (reloaded ? ` — reloaded ${reloaded} window${reloaded === 1 ? "" : "s"}` : "")
  )
  refreshSuggestions()
}

// Napplet update: re-resolve + re-verify the newest manifest, store it, and
// swap open windows onto the new bytes (srcdoc is baked at launch, so this
// rebuilds it rather than reloading).
async function updateNapplet(target: {
  pubkey: string
  dTag: string
  relayHints: string[]
  kind?: number
  version?: string
}) {
  setStatus(`Checking update…`)
  const resolved = await resolveNappletVersion({ ...target, kind: target.kind! })
  const nappId = persist.computeNappId(resolved.manifest)
  const label = resolved.title || resolved.dTag
  setStatus(`Updating ${label}…`)
  persist.storeInstalledEvent(resolved.manifest)
  const reloaded = reloadNappletWindows(nappId, resolved.html)
  setStatus(
    `Updated ${label}` +
      (reloaded ? ` — reloaded ${reloaded} window${reloaded === 1 ? "" : "s"}` : "")
  )
  refreshSuggestions()
}

// A napplet at a version when it's found, else the latest.
async function resolveNappletVersion(target: {
  pubkey: string
  dTag: string
  relayHints: string[]
  kind: number
  version?: string
}): Promise<ResolvedNapplet> {
  const { version, ...rest } = target
  if (version) {
    try {
      return await resolveNapplet({ ...rest, id: version }, setStatus)
    } catch {}
  }
  return resolveNapplet(rest, setStatus)
}

// An installed app older than `version`, updated to it when it's found. At
// that version or newer, or the version gone, it's kept.
async function updateToVersion(naddr: string, version: string) {
  const target = resolveInput(naddr)
  const installed = persist.getInstalledApp(nappIdFor(target))?.event
  if (!installed || installed.id === version) return
  const { manifest } = await fetchManifest({ ...target, version })
  if (manifest?.id !== version || manifest.created_at <= installed.created_at) return
  await updateNapp({ ...target, version })
}

// ─── inter-app calling (actions) ────────────────────────────────

async function runNappAction(
  callerNappId: string,
  name: string,
  payload: unknown,
  options?: { instance?: string; auxiliary?: boolean }
) {
  if (typeof name !== "string" || !name) {
    throw new Error("napp.action: action name is required")
  }

  const auxiliary = !!options?.auxiliary
  let auxWin: NappWindow | null = null

  let instanceId = options?.instance
  if (!instanceId && name === "view") {
    // A generic view whose event we can load is routed as view:<kind>, so it
    // reaches the napps for that kind too (those listening for "view" still
    // get it as "view").
    if (typeof payload === "string") {
      const event = await resolveViewPayload(payload)
      if (event) payload = event
    }
    const kind = (payload as { kind?: unknown } | null)?.kind
    if (typeof kind === "number") name = `view:${kind}`
  }
  if (!instanceId) {
    // no instance specified, will open a new window, often prompting the user first
    const [candidates, openCandidates] = handlers.findHandlersForAction(name, { auxiliary })
    // No app takes it (a system napp's fallback doesn't count): the napps that
    // do, out there, and the action waits for the one the user tries.
    const any = [...candidates, ...openCandidates.map(c => c.window.nappId)]
    if (!auxiliary && !any.some(id => !handlers.systemIdOf(id))) {
      return showHandlersInApps(callerNappId, name, payload)
    }
    try {
      // Where it goes, in order: the caller's remembered route, the action's
      // default when forced, the one way there is (the one app, or the one
      // open window: an open system napp, which isn't offered again as a new
      // one), the picker, with a default that isn't forced first in it.
      const fits = (id: string) =>
        candidates.includes(id) || openCandidates.some(c => c.window.nappId === id)
      const route = routes.getRoute(callerNappId, name)
      const handler = routes.getDefaultHandler(name)
      const dflt = handler && fits(handler.nappId) ? handler.nappId : undefined
      // A singleton default's window in this space, when it has one.
      const dfltWindow =
        dflt && handler!.singleton
          ? openCandidates.find(c => c.window.nappId === dflt && c.spaceId === currentSpaceId)?.window
              .instanceId
          : undefined
      let nappId: string
      let existingInstanceId: string | undefined
      let picked = false
      let remember = false
      let via = ""
      if (route && !!route.auxiliary === auxiliary && fits(route.nappId)) {
        nappId = route.nappId
        // The chosen window while it's open; gone, the new one takes its place.
        if (route.instanceId && openCandidates.some(c => c.window.instanceId === route.instanceId))
          existingInstanceId = route.instanceId
        remember = !!route.instanceId && !existingInstanceId
        via = "remembered"
      } else if (dflt && handler!.mode === "forced") {
        nappId = dflt
        existingInstanceId = dfltWindow
        via = "default"
      } else {
        picked = candidates.length + openCandidates.length !== 1
        if (!picked) {
          nappId = candidates[0] ?? openCandidates[0].window.nappId
          existingInstanceId = candidates[0] ? undefined : openCandidates[0].window.instanceId
        } else {
          ;[nappId, existingInstanceId, remember] = await pickHandler({
            callerNappId,
            actionName: name,
            payload,
            candidates,
            openCandidates,
            remember: true,
            ...(dflt
              ? { suggest: { nappId: dflt, instanceId: dfltWindow, timed: handler!.mode === "timed" } }
              : {})
          })
        }
      }

      // Revealed when a window opened, or the user picked (or remembered)
      // one to see; an auto-selected open window answers behind the caller.
      let reveal = true
      // the user may have picked an existing window.
      // if not, open a new window here and get its id
      const sysId = handlers.systemIdOf(nappId)
      if (sysId && systemRegistry[sysId]) {
        // Opened, or surfaced where it is: a system napp is a single window.
        instanceId = launchSystemNapp(sysId).getState().instanceId
      } else if (existingInstanceId) {
        // Raised like a new window would be, or it answers behind the caller.
        reveal = picked || !!via
        // A window in another space: go there first, then focus it.
        const space = openCandidates.find(c => c.window.instanceId === existingInstanceId)?.spaceId
        if (space && space !== currentSpaceId) {
          await switchSpace(space)
          renderSpacesBar()
        }
        focusInstance(existingInstanceId)
        instanceId = existingInstanceId
      } else if (auxiliary) {
        // Ephemeral floating window at the cursor, sized from the app's
        // `initial_size` metadata. Never persisted; closed on response below.
        auxWin = await launchAuxiliary(nappId)
        syncDOM(auxWin)
        auxWin.focus()
        instanceId = auxWin.getState().instanceId
      } else {
        const win = await launch(stage, nappId, {
          ...makeLaunchOpts(),
          petname: friendlyNameFor(nappId)
        })
        // Match the other launch paths: register DOM order and (in pack mode) fold the
        // new window into the grid. Without this an action-launched window stays at its
        // free-floating launch coordinates instead of being packed.
        syncDOM(win)
        maybeRepack()
        instanceId = win.getState().instanceId
      }
      // What opened, or what the user asked to see: out from under a
      // maximized window (the caller, usually).
      if (reveal) revealInstance(instanceId)
      // Kept: the picker's choice, a window chosen (this one) or a new one
      // each time; or the window that took a remembered one's place.
      if (remember) {
        const keepWindow = via === "remembered" || !!existingInstanceId
        routes.setRoute(callerNappId, name, {
          nappId,
          ...(keepWindow ? { instanceId } : {}),
          ...(auxiliary ? { auxiliary: true } : {})
        })
      }
      setStatus(
        `Action "${name}" ${friendlyNameFor(callerNappId)} → ${friendlyNameFor(nappId)}${via ? ` (${via})` : ""}\n${formatPayload(payload)}`
      )
    } catch (err) {
      console.warn(err)
      setStatus(String(err))
      return
    }
  }

  try {
    // actually call the instance (auxiliary windows are ephemeral and system
    // napps restore without a replay — nothing to record for either)
    if (!auxWin && !instanceId.startsWith("system:")) {
      persist.appendLoadedAction(instanceId, name, payload)
    }
    const result = await callIframe(instanceId, name, payload)

    if (result) {
      setStatus(`Action "${name}" result: ${JSON.stringify(result)}`)
    }

    return result
  } finally {
    // Auxiliary windows close as soon as the action answers (or fails).
    auxWin?.close()
  }
}

// Launch an ephemeral auxiliary window: cursor-anchored, sized from the
// app's `initial_size` metadata, and never written to localStorage (the
// transient flag skips persistence in host.launch, and
// these opts never call persist.updateOpen).
async function launchAuxiliary(nappId: string): Promise<NappWindow> {
  const size = persist.getInstalledApp(nappId)?.initialSize
  const width = Math.max(240, Math.min(800, Math.round(size?.width ?? 360)))
  const height = Math.max(200, Math.min(1200, Math.round(size?.height ?? 420)))
  const pointer = getPointer()
  const pad = 8
  const left = Math.max(pad, Math.min(pointer.x, window.innerWidth - width - pad))
  const top = Math.max(pad, Math.min(pointer.y, window.innerHeight - height - pad))
  const position = { left, top, width, height }

  if (nappId.startsWith("napplet~")) {
    const win = await launchInstalledNapplet(
      nappId,
      { petname: friendlyNameFor(nappId), position },
      makeEphemeralLaunchOpts()
    )
    if (!win) throw new Error(`napplet ${nappId} could not be launched — its manifest is gone`)
    return win
  }
  return launch(stage, nappId, {
    ...makeEphemeralLaunchOpts(),
    petname: friendlyNameFor(nappId),
    position,
    transient: true
  })
}

function makeEphemeralLaunchOpts() {
  return {
    onProgress: setStatus,
    // Transient (e.g. the handler picker): don't persist it, but still
    // re-pack on move/resize so pack mode keeps it constrained to the grid.
    onStateChange: () => maybeRepack(),
    onReorder: persistDomOrder,
    onClose: () => refreshSuggestions()
  }
}

// An action no app here takes, held for the first app tried or installed from
// the Apps window it opened (filtered to the napps that take it). The caller
// waits on it as it would on a picker: the handler's answer once one gets it,
// undefined if it's dropped (the filter lifted, Apps closed, a later action
// held in its place) — a cancelled picker's answer.
let pendingAction: {
  caller: string
  name: string
  payload: unknown
  resolve(result: unknown): void
  reject(err: unknown): void
} | null = null

async function showHandlersInApps(caller: string, name: string, payload: unknown) {
  dropPendingAction()
  const answer = new Promise<unknown>((resolve, reject) => {
    pendingAction = { caller, name, payload, resolve, reject }
  })
  try {
    const apps = await invokeSystemNapp("apps")
    await callIframe(apps.getState().instanceId, "handlers", {
      action: name,
      payload: formatPayload(payload)
    })
  } catch (err) {
    dropPendingAction()
    throw err
  }
  setStatus(`No app here handles "${name}": choose one in Apps to open it with`)
  return answer
}

function dropPendingAction() {
  const p = pendingAction
  pendingAction = null
  p?.resolve(undefined)
}

// The held action, to an app just tried or installed that takes it: its
// window here if it opened one, else wherever the dispatch puts it.
async function deliverPendingAction(nappId: string) {
  const p = pendingAction
  if (!p || !handlesAction(persist.getInstalledApp(nappId)?.actions ?? [], p.name)) return
  pendingAction = null
  const win = persist
    .readOpen()
    .filter(w => w.nappId === nappId)
    .at(-1)
  try {
    p.resolve(
      await runNappAction(
        p.caller,
        p.name,
        p.payload,
        win ? { instance: win.instanceId } : undefined
      )
    )
  } catch (err) {
    p.reject(err)
  }
}

// The picker: an action in flight (its payload shown, "remember" offered), or
// a route changed from settings (no payload, the choice is the route).
async function pickHandler(o: {
  callerNappId: string
  actionName: string
  payload?: unknown
  candidates: string[]
  openCandidates: handlers.OpenCandidate[]
  remember: boolean
  suggest?: HandlerBodyOpts["suggest"]
}): Promise<[nappId: string, instanceId: string | undefined, remember: boolean]> {
  const { callerNappId, actionName, candidates, openCandidates } = o
  let payload = o.payload
  if (isViewAction(actionName) && typeof payload === "string") {
    const event = await resolveViewPayload(payload)
    if (event) payload = event
    else if (actionName.startsWith("view:")) {
      throw new Error(`Stopped routing of ${actionName}->${payload}: couldn't find event`)
    }
    // Generic `view`: an unresolvable reference still goes to the picker as-is.
  }

  if (candidates.length === 0) {
    setStatus(`No handler for action "${actionName}" from ${friendlyNameFor(callerNappId)}`)
  }

  type Choice = [string, string | undefined, boolean] | null
  const build = (resolve: (choice: Choice) => void) =>
    buildHandlerBody({
      actionName,
      payload,
      candidates,
      openCandidates,
      currentSpaceId,
      remember: o.remember,
      suggest: o.suggest,
      apps: {
        list: () => persist.getInstalledApps(),
        get: (nappId: string) => persist.getInstalledApp(nappId),
        describe: describeApp
      },
      onSelect: (nappId, instanceId, remember) => {
        if (candidates.includes(nappId) || openCandidates.some(c => c.window.nappId === nappId))
          resolve([nappId, instanceId, remember])
      }
    })
  // A napp's action opens the picker where it was clicked. The launcher
  // input's and a link's have no click to open at: a dialog.
  const choice =
    callerNappId === "launcher" || callerNappId === "link"
      ? await openDialog<Choice>({
          title: "Choose a napp to open this",
          queue: { kind: "action", name: badge(actionName) },
          build,
          dismissValue: null // Esc / backdrop cancels
        })
      : await openPopover<Choice>({
          ...getPointer(),
          class: "handler-popover",
          build,
          dismissValue: null // click outside / Esc cancels
        })

  if (!choice) throw new Error("Action handler selection cancelled")
  return choice
}

// A remembered route changed from settings: the same picker, for the route's
// kind of call, its choice written in place of the route. Nothing is sent.
async function changeRoute(caller: string, action: string) {
  const auxiliary = !!routes.getRoute(caller, action)?.auxiliary
  const [candidates, openCandidates] = handlers.findHandlersForAction(action, { auxiliary })
  if (!candidates.length && !openCandidates.length) {
    setStatus(`No app here handles "${action}"`)
    return
  }
  const choice = await pickHandler({
    callerNappId: "settings",
    actionName: action,
    candidates,
    openCandidates,
    remember: false
  }).catch(() => null)
  if (!choice) return
  const [nappId, instanceId] = choice
  routes.setRoute(caller, action, {
    nappId,
    ...(instanceId ? { instanceId } : {}),
    ...(auxiliary ? { auxiliary: true } : {})
  })
}

// The app's name, never a window's: a window's name stays on that window.
function friendlyNameFor(nappId: string): string {
  return appName(nappId) || nappId
}

// ─── system napp ctx ────────────────────────────────────────────
const systemCtx: SystemCtx = {
  account,
  apps: {
    events() {
      return persist.getInstalledEvents()
    },
    get(nappId: string) {
      return persist.getInstalledApp(nappId)
    },
    list() {
      return persist.getInstalledApps()
    },
    subscribe(fn: () => void) {
      appSubs.add(fn)
      return () => appSubs.delete(fn)
    },
    setDefaultAction(nappId: string, action: DefaultAction | null) {
      persist.setDefaultAction(nappId, action)
      notifyAppsChanged()
    }
  },
  theme,
  logs,
  relayAuth: {
    getAuto: () => relayAuth.automaticallyAuthOn(),
    setAuto: (on: boolean) => relayAuth.setAutomaticallyAuth(on),
    decisions: () => relayAuth.listRelayDecisions(),
    forget: (url: string) => relayAuth.forgetRelayDecision(url),
    forgetAll: () => relayAuth.forgetAllRelayDecisions(),
    subscribe: (fn: () => void) => relayAuth.subscribe(fn)
  },
  disconnect,
  factoryReset,
  loadFolder,
  setStatus,
  installDevApp,
  installDevAppFromUrl,
  launchSystemNapp,
  launchNapp: async (nappId: string, petname?: string) => {
    const win = await launch(stage, nappId, {
      ...makeLaunchOpts(),
      petname: petname || friendlyNameFor(nappId)
    })
    syncDOM(win)
    win.focus()
    runDefaultAction(win)
  },
  // Use a thunk so the reference resolves to the function declared later.
  isInstalled: (nappId: string) => !!persist.getInstalledApp(nappId),
  wasInstalled: (nappId: string) => !!persist.getInstalledApp(nappId),
  install: async (raw: string, opts?: { launch?: boolean; version?: string }) => {
    const nappId = await install(raw, opts)
    void deliverPendingAction(nappId)
    return nappId
  },
  grantApps: (title, apps) => grantApps(title, apps),
  updateToVersion: (naddr, version) => updateToVersion(naddr, version),
  dropPendingAction,
  tryApp: async (raw: string) => {
    await tryAddress(raw)
    void deliverPendingAction(nappIdFor(resolveInput(raw)))
  },
  uninstall: (nappId: string) => uninstall(nappId),
  changeRoute,
  editPermissions: (nappId: string) => editPermissions(nappId),
  update: (target: { pubkey: string; dTag: string; relayHints: string[] }) => updateNapp(target)
}

// Re-open the permission screen for an already-installed napp, then write the
// new policy into its origin and reload its windows so the CSP takes effect.
async function editPermissions(nappId: string) {
  const app = persist.getInstalledApp(nappId)
  if (!app) return
  const declared = new Set<string>(requiresFromEvent(app.event))
  for (const d of app.requires ?? []) declared.add(d)

  const type = nappId.startsWith("napplet~")
    ? "napplet"
    : app.event
      ? manifestAppType(app.event)
      : persist.classifyInstalled(app)
  const policy = await promptNappPolicy({
    title: app.petname || app.title || nappId,
    icon: installedIconSrc(app),
    type,
    author: app.event?.pubkey,
    declaredDomains: [...declared],
    optionalDomains: optionalFromEvent(app.event),
    current: persist.getPolicy(nappId),
    mode: "edit"
  })
  if (!policy) return
  persist.setPolicy(nappId, policy)
  // Settings lists the grants.
  notifyAppsChanged()
  try {
    await applyNappPolicy(nappOriginFor(nappId), nappId)
    setStatus(`Updated permissions for ${app.petname || nappId}`)
  } catch (err: any) {
    setStatus(`Couldn't apply permissions: ${err?.message || String(err)}`)
  }
}

function makeSystemLaunchOpts(sysId: string) {
  return {
    onStateChange: (state: NappWindowState) => {
      if (isWindowInactive(state.instanceId)) return // background-space window
      commitWindowState({ ...state, system: true, systemId: sysId })
      maybeRepack()
    },
    onReorder: persistDomOrder,
    onClose: (instanceId: string) => {
      persist.removeOpen(instanceId)
      refreshSuggestions()
    }
  }
}

function launchSystemNapp(
  sysId: string,
  { params, persistent = true }: { params?: any; persistent?: boolean } = {}
) {
  const def = systemRegistry[sysId]
  if (!def) throw new Error(`Unknown system napp: ${sysId}`)
  // One window per system napp: reuse the live one, whichever space holds it.
  // Not a manifest property (that's gone) — launcher furniture opens once.
  if (persistent) {
    const live = findOpenSystemWindow(sysId)
    if (live) return live
  }
  console.debug("[launch] launchSystemNapp", { sysId, title: def.title, params })
  const launchOpts = persistent
    ? makeSystemLaunchOpts(sysId)
    : {
        // Transient (e.g. the handler picker): don't persist it, but still
        // re-pack on move/resize so pack mode keeps it constrained to the grid.
        onStateChange: () => maybeRepack(),
        onReorder: persistDomOrder,
        onClose: () => refreshSuggestions()
      }
  const win = launchSystem(stage, sysId, def, systemCtx, {
    ...launchOpts,
    params
  })!
  bringToTopOfStack(win.root)
  // Persist the entry now (with current zIndex/position) so it can be
  // restored on the next reload even if the user never interacts with it.
  const state = win.getState()

  if (persistent) {
    persist.updateOpen(state.instanceId, {
      ...state,
      system: true,
      systemId: sysId,
      params
    })
    persistDomOrder()
  }
  refreshSuggestions()
  // Fold the new system window into the grid when pack mode is on (fresh launches
  // don't fire onStateChange, so maybeRepack wouldn't run otherwise).
  maybeRepack()
  return win
}

// Top-level invocation (slash command, suggestion): if a space already holds
// the system napp, switch there and focus it; otherwise open it here.
async function invokeSystemNapp(sysId: string) {
  const owner = persist.findSpaceOfSystemNapp(sysId)
  if (owner && owner !== currentSpaceId) {
    await switchSpace(owner)
    renderSpacesBar()
  }
  const win = launchSystemNapp(sysId)
  win?.focus?.()
  return win
}

// ─── suggestions ────────────────────────────────────────────────
// The dropdown is a long-lived list changed in place: one row per item, built
// once and kept (rows), so a change touches only the rows it concerns — a
// window opening or closing, an app installed or updated, an author's name
// landing. Typing filters by toggling rows. Nothing here rebuilds the list.

// Four sections, each a container kept in the DOM, with a divider between
// consecutive non-empty ones (see applyFilter):
//   1. System items (slash commands and slash actions) — discoverability.
//   2. Open windows across ALL spaces (current space first), a global switcher.
//   3. Installed apps, alphabetical by friendly name.
//   4. Recent: links opened and spaces deleted, newest first, the latest few.
type Section = "system" | "open" | "apps" | "recent"
const SECTIONS = ["system", "open", "apps", "recent"] as const
const RECENT_MAX = 8 // recent rows shown at once
const suggSections: Record<Section, HTMLDivElement> = {
  system: document.createElement("div"),
  open: document.createElement("div"),
  apps: document.createElement("div"),
  recent: document.createElement("div")
}
const suggDividers = [0, 1, 2].map(() => document.createElement("div"))
for (const d of suggDividers) d.className = "sugg-divider"
// Nothing saved to suggest yet: the kit's empty line, after the sections.
const suggNone = empty("No saved entries yet", "sugg-none")
suggNone.hidden = true
suggestions.append(
  suggSections.system,
  suggDividers[0],
  suggSections.open,
  suggDividers[1],
  suggSections.apps,
  suggDividers[2],
  suggSections.recent,
  suggNone
)

type Row = {
  item: SuggestionItem
  el: HTMLDivElement
  sig: string // what the row was built from — a change means a rebuild
  base: string // the searchable text, minus the author's name
  search: string
}
const rows = new Map<string, Row>()

const itemKey = (item: SuggestionItem) =>
  item.systemId
    ? `sys:${item.systemId}`
    : item.actionId
      ? `act:${item.actionId}`
      : item.instanceId
        ? `sess:${item.instanceId}`
        : item.link
          ? `recent:${item.link}`
          : `napp:${item.nappId}`

const sectionOf = (item: SuggestionItem): Section =>
  item.source === "system" || item.source === "action"
    ? "system"
    : item.source === "open"
      ? "open"
      : item.source === "recent"
        ? "recent"
        : "apps"

// Everything a row is built from. spaceCurrent is left out: it's a class
// toggled in place (a space switch would otherwise rebuild every open row).
const itemSig = (item: SuggestionItem) =>
  [
    item.petname,
    item.slash,
    item.appType,
    item.author,
    item.authorLabel,
    item.iconKey,
    item.spaceId,
    item.spaceName,
    item.kind,
    item.when
  ].join(" ")

function buildSuggestionItems(): SuggestionItem[] {
  const seen = new Set()
  const out: SuggestionItem[] = []

  // System napps + slash actions first — discoverability for slash commands
  for (const def of systemList) {
    out.push({
      source: "system",
      systemId: def.id,
      slash: def.slash,
      petname: def.title
    })
  }
  for (const def of actionList) {
    out.push({
      source: "action",
      actionId: def.id,
      slash: def.slash,
      petname: def.title
    })
  }

  // Open windows across ALL spaces — a global switcher. Current space first so
  // its windows lead the list; others follow, each tagged with their space.
  const allWindows = persist.allOpenWindows()
  allWindows.sort(
    (a, b) => (a.spaceId === currentSpaceId ? 0 : 1) - (b.spaceId === currentSpaceId ? 0 : 1)
  )
  // One read of the installed set for the whole build: each record carries its
  // manifest, so a per-row lookup would re-parse all of them every time.
  const installed = persist.getInstalledApps()
  const byId = new Map(installed.map(a => [a.nappId, a]))

  for (const { spaceId, spaceName, window: s } of allWindows) {
    if (s.system) continue // shown via systemList row instead
    const key = `sess:${s.instanceId}`
    if (seen.has(key)) continue
    seen.add(key)
    const customPet = s.petname && s.petname !== s.nappId ? s.petname : null
    const app = byId.get(s.nappId)
    out.push({
      source: "open",
      nappId: s.nappId,
      instanceId: s.instanceId,
      petname: customPet || app?.petname || app?.title || null,
      ...describeApp(app),
      spaceId,
      spaceName,
      spaceCurrent: spaceId === currentSpaceId
    })
  }

  // Every installed app stays launchable, even while open — opening one doesn't
  // remove it from the list, so you can always open another instance. (An open
  // window also appears as its own "open" row above, for jumping to it.)
  for (const app of installed) {
    const key = `napp:${app.nappId}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      source: "napp",
      nappId: app.nappId,
      petname: appName(app.nappId, app),
      ...describeApp(app)
    })
  }

  // What was tried and is gone — links opened, spaces deleted — newest first.
  for (const h of persist.listHistory()) {
    out.push({ source: "recent", petname: h.name, link: h.link, kind: h.kind, when: ago(h.at) })
  }

  return out
}

// How long ago, the way a recent row says it.
function ago(at: number): string {
  const s = Math.max(0, (Date.now() - at) / 1000)
  if (s < 60) return "just now"
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`
  return new Date(at).toLocaleDateString()
}

// `app` spares the storage read when the caller already holds the record.
function appName(nappId: string, app?: InstalledApp): string | null {
  const a = app ?? persist.getInstalledApp(nappId)
  return a?.petname || a?.title || null
}

// What the Apps card shows under an app's title: its icon, and "<type> from
// <author>" — or "<type> · dev/temp/local" when there's no manifest, so no
// publisher.
function describeApp(
  app: InstalledApp | undefined
): Pick<SuggestionItem, "appType" | "icon" | "iconKey" | "author" | "authorLabel"> {
  if (!app) return {}
  const author = app.event?.pubkey || null
  const authorLabel = author
    ? null
    : app.nappId.startsWith("dev~")
      ? "dev"
      : app.nappId.startsWith("temp~") || app.temporary
        ? "temp"
        : "local"
  return {
    appType: persist.classifyInstalled(app),
    icon: iconSrcFor(app, true),
    iconKey: iconKey(app),
    author,
    authorLabel
  }
}

// What the list needs beyond its rows — icons and author names — is fetched
// ahead of it, in the background: at startup, and again when the installed set
// changes (prewarmSuggestions). Opening the list shows what is already in hand;
// the rest patches in as it lands.
//
// The fetching is paced through one queue: a couple of jobs at a time, each
// started only when the main thread is idle and dropped from its slot if it
// overruns, so the fan-out behind a name or an icon (relay connections, the
// signature checks on what comes back, image fetches) never crowds out the
// boot or the user's input. A job wanted for a row on screen moves to the
// front of the line.
type Job = { key: string; run: () => Promise<unknown> }
const queue: Job[] = []
let running = 0
const RUNNING_MAX = 2
const JOB_MAX_MS = 15_000
const idle = () =>
  new Promise<void>(r => {
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(() => r(), { timeout: 1000 })
    } else setTimeout(r, 50)
  })
function enqueue(key: string, run: () => Promise<unknown>, front = false) {
  if (front) queue.unshift({ key, run })
  else queue.push({ key, run })
  pump()
}
// Moves a job still waiting in line to the front (for a row now on screen).
function promote(key: string) {
  const at = queue.findIndex(j => j.key === key)
  if (at > 0) queue.unshift(...queue.splice(at, 1))
}
function pump() {
  while (running < RUNNING_MAX && queue.length) {
    running++
    const job = queue.shift()!
    idle()
      .then(() => Promise.race([job.run(), new Promise(r => setTimeout(r, JOB_MAX_MS))]))
      .catch(() => {})
      .then(() => {
        running--
        pump()
      })
  }
}

// Each installed app's icon, probed to the one URL that loads (null: none did);
// the row's <img> then sets a src the browser already holds. The probe images
// are kept so the decoded icons stay cached. Keyed on the manifest version, so
// an update probes afresh (and rebuilds the row, via itemSig).
const iconKey = (app: InstalledApp) => `${app.nappId}\n${app.event?.id || app.icon}`
const iconSrcs = new Map<string, Promise<string | null>>()
const iconProbes = new Map<string, HTMLImageElement>()
const PROBE_MAX_MS = 8_000
function iconSrcFor(app: InstalledApp, front = false): Promise<string | null> {
  const key = iconKey(app)
  let p = iconSrcs.get(key)
  if (p) {
    if (front) promote(`icon:${key}`)
    return p
  }
  p = new Promise<string | null>(resolve => {
    enqueue(
      `icon:${key}`,
      () =>
        installedIconSources(app)
          .then(
            srcs =>
              new Promise<string | null>(done => {
                const img = new Image()
                iconProbes.set(key, img)
                let i = 0
                let timer = 0
                const next = () => {
                  clearTimeout(timer)
                  if (i >= srcs.length) return done(null)
                  img.src = srcs[i++]
                  timer = window.setTimeout(next, PROBE_MAX_MS) // a server that hangs
                }
                img.onload = () => {
                  clearTimeout(timer)
                  done(img.src)
                }
                img.onerror = next
                next()
              })
          )
          .then(resolve, () => resolve(null)),
      front
    )
  })
  iconSrcs.set(key, p)
  return p
}

// Everything the list will need, queued for the background: names first (they
// need relays), then icons. Probes for apps no longer installed (or since
// updated) are dropped.
function prewarmSuggestions() {
  const apps = persist.getInstalledApps()
  const keep = new Set(apps.map(iconKey))
  for (const key of iconSrcs.keys()) {
    if (keep.has(key)) continue
    iconSrcs.delete(key)
    iconProbes.delete(key)
  }
  for (const app of apps) if (app.event?.pubkey) authorFor(app.event.pubkey)
  for (const app of apps) iconSrcFor(app)
}

// Authors by pubkey: the text a typed filter matches against. The name on the
// "from <author>" line is the kit's author, which fills itself in; the profile
// loaded here is handed to it, and authorLanded adds the name to the search.
type Author = { search: string }
const authors = new Map<string, Author | null>() // null: queued or in flight
function authorFor(pubkey: string, front = false): Author | null {
  const known = authors.get(pubkey)
  if (known !== undefined) {
    if (known === null && front) promote(`author:${pubkey}`)
    return known
  }
  authors.set(pubkey, null)
  enqueue(
    `author:${pubkey}`,
    () =>
      // The kit's loader: one gadgets cache entry, and the profile lands in
      // the search index too — the kit author element asks for the same thing
      // and gets the cached answer.
      loadNostrUserIndexed(pubkey)
        .then(u => {
          kitAuthors.set(pubkey, u)
          const author = {
            search: [u.metadata?.name, u.metadata?.display_name, u.metadata?.nip05, u.shortName]
              .filter(Boolean)
              .join(" ")
              .toLowerCase()
          }
          authors.set(pubkey, author)
          authorLanded(pubkey, author)
        })
        .catch(() => authors.delete(pubkey)),
    front
  )
  return null
}

// Puts the name into the search text of every row by that author, so a filter
// being typed can match it — no rebuild.
function authorLanded(pubkey: string, author: Author) {
  let any = false
  for (const row of rows.values()) {
    if (row.item.author !== pubkey) continue
    row.search = `${row.base} ${author.search}`
    any = true
  }
  if (any && !suggestions.hidden && input!.value.trim()) applyFilter()
}

function itemSearchText(item: SuggestionItem): string {
  return [
    item.nappId,
    item.instanceId,
    item.petname,
    item.author,
    item.raw,
    item.slash,
    item.systemId,
    item.actionId,
    item.appType,
    item.kind,
    item.link
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
}

function itemPreferredValue(item: SuggestionItem): string {
  return item.slash || item.petname || item.nappId || item.raw || ""
}

function itemSortLabel(item: SuggestionItem): string {
  return (item.petname || item.nappId || item.raw || "").toLowerCase()
}

// Brings the rows in line with the current windows and installed apps: a row
// is built for each new item, rebuilt where its item changed, dropped where
// its item is gone, and each section is put in order by moving only what is
// out of place. Then the filter is applied.
function syncSuggestions() {
  const order: Record<Section, Row[]> = { system: [], open: [], apps: [], recent: [] }
  const seen = new Set<string>()
  for (const item of buildSuggestionItems()) {
    const key = itemKey(item)
    seen.add(key)
    const sig = itemSig(item)
    let row = rows.get(key)
    if (!row) {
      row = buildRow(item, sig)
      rows.set(key, row)
    } else if (row.sig !== sig) {
      const fresh = buildRow(item, sig)
      if (row.el.classList.contains("active")) fresh.el.classList.add("active")
      row.el.replaceWith(fresh.el)
      row = fresh
      rows.set(key, row)
    } else {
      row.item = item
      row.el
        .querySelector(".sugg-space")
        ?.classList.toggle("sugg-space-current", !!item.spaceCurrent)
    }
    order[sectionOf(item)].push(row)
  }
  for (const [key, row] of rows) {
    if (seen.has(key)) continue
    row.el.remove()
    rows.delete(key)
  }
  order.apps.sort((a, b) => itemSortLabel(a.item).localeCompare(itemSortLabel(b.item)))
  for (const s of SECTIONS) {
    placeInOrder(
      suggSections[s],
      order[s].map(r => r.el)
    )
  }
  applyFilter()
}

// Puts `els` into `parent` in this order, touching only what's out of place.
function placeInOrder(parent: HTMLElement, els: HTMLElement[]) {
  let cursor = parent.firstElementChild
  for (const el of els) {
    if (el === cursor) cursor = cursor.nextElementSibling
    else parent.insertBefore(el, cursor)
  }
}

// Shows the rows matching what's typed (all of them when nothing is), hides
// the rest, and sets the dividers and the empty message to suit.
function applyFilter() {
  const filter = input!.value.trim().toLowerCase()
  const shown: Record<Section, boolean> = { system: false, open: false, apps: false, recent: false }
  for (const row of rows.values()) {
    const show = !filter || row.search.includes(filter)
    row.el.hidden = !show
    if (show) shown[sectionOf(row.item)] = true
  }
  // Of the recent rows that match, the latest few; the rest stay hidden.
  let left = RECENT_MAX
  for (const el of [...suggSections.recent.children] as HTMLElement[]) {
    if (!el.hidden && left-- <= 0) el.hidden = true
  }
  suggDividers[0].hidden = !(shown.system && shown.open)
  suggDividers[1].hidden = !((shown.system || shown.open) && shown.apps)
  suggDividers[2].hidden = !((shown.system || shown.open || shown.apps) && shown.recent)
  suggNone.hidden = SECTIONS.some(s => shown[s])
  suggestions.querySelector(".suggestion.active[hidden]")?.classList.remove("active")
}

// The row Tab has landed on, marked by its class: Enter opens it instead of
// what's typed.
const activeEl = () => suggestions.querySelector<HTMLElement>(".suggestion.active")

function setActive(el: HTMLElement | null) {
  activeEl()?.classList.remove("active")
  if (!el) return
  el.classList.add("active")
  el.scrollIntoView({ block: "nearest" })
}

// Moves to the next row shown (the previous for -1), around the ends. False
// when there is no row to land on.
function stepActive(dir: 1 | -1): boolean {
  const els = [...suggestions.querySelectorAll<HTMLElement>(".suggestion:not([hidden])")]
  if (!els.length) return false
  const cur = activeEl()
  const i = cur ? els.indexOf(cur) : -1
  const from = i === -1 && dir === -1 ? 0 : i
  setActive(els[(from + dir + els.length) % els.length])
  return true
}

function buildRow(item: SuggestionItem, sig: string): Row {
  const el = suggestionRow(item)
  const row: Row = { item, el, sig, base: itemSearchText(item), search: "" }
  const author = item.author ? authorFor(item.author, true) : null
  row.search = author ? `${row.base} ${author.search}` : row.base

  if (item.link) {
    // Forget: on mousedown like the row (a click would land after the input's
    // blur has hidden the list), stopped there so the row doesn't open it.
    const forget = button({ variant: "ghost", title: "Forget", class: "sugg-forget" })
    forget.appendChild(icon("close"))
    forget.addEventListener("mousedown", e => {
      e.preventDefault()
      e.stopPropagation()
      persist.forgetHistory(item.link!)
      rows.delete(itemKey(item))
      el.remove()
      applyFilter()
    })
    el.appendChild(forget)
  }

  el.addEventListener("mousedown", (e: MouseEvent) => {
    e.preventDefault()
    pickRow(row)
  })
  return row
}

// Opens what a row stands for: a click on it, or Enter with it selected.
async function pickRow(row: Row) {
  const item = row.item // the row is kept; its item is the current one
  const label = itemPreferredValue(item)
  hideSuggestions()
  try {
    if (item.systemId) {
      await invokeSystemNapp(item.systemId)
    } else if (item.actionId) {
      actionRegistry[item.actionId]?.run(systemCtx)
    } else if (item.instanceId) {
      // Window may live in another space — go there first, then focus it.
      if (item.spaceId && item.spaceId !== currentSpaceId) {
        await switchSpace(item.spaceId)
        renderSpacesBar()
      }
      await launchSession(item.instanceId)
    } else if (item.nappId) {
      const win = await launch(stage, item.nappId, {
        ...makeLaunchOpts(),
        petname: item.petname && item.petname !== item.nappId ? item.petname : item.nappId
      })
      syncDOM(win)
      win.focus()
      runDefaultAction(win)
    } else if (item.link) {
      await importShareLink(item.link)
    } else if (item.raw) {
      await install(item.raw) // opens where its screen said, if at all
    }
    setStatus(`Launched ${label}`)
    input!.value = ""
  } catch (err: any) {
    setStatus(`Error: ${err.message}`)
    console.error(err)
  }
}

async function launchSession(instanceId: string) {
  const session = persist.readOpen().find(s => s.instanceId === instanceId)
  if (!session) throw new Error("Session not found")
  console.debug("[launch] launchSession", {
    instanceId,
    nappId: session.nappId,
    petname: session.petname
  })
  if (focusInstance(instanceId)) return
  const win = await launch(stage, session.nappId, {
    ...makeLaunchOpts(),
    instanceId: session.instanceId,
    petname: session.petname,
    position: session.position,
    status: session.status,
    params: session.params
  })
  syncDOM(win)
  win.focus()
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
function showSuggestions() {
  syncSuggestions()
  suggestions.hidden = false
}

function hideSuggestions() {
  suggestions.hidden = true
  setActive(null)
}

input!.addEventListener("focus", showSuggestions)
input!.addEventListener("input", () => {
  setActive(null) // typing is for what's typed again
  if (suggestions.hidden) showSuggestions()
  else applyFilter()
})
input!.addEventListener("blur", () => {
  // Debug aid: `window.__pinSuggestions = true` in the console keeps the
  // dropdown open across blur so it can be inspected in DevTools (clicking the
  // Elements panel blurs the input, which would otherwise hide it).
  if ((window as any).__pinSuggestions) return
  setTimeout(hideSuggestions, 150)
})
input!.addEventListener("keydown", (e: KeyboardEvent) => {
  if (e.key === "Escape") hideSuggestions()
  // Tab walks the rows, Shift+Tab backwards. With the list closed or nothing
  // matching it is the browser's Tab, the way out of the input.
  else if (e.key === "Tab" && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (!suggestions.hidden && stepActive(e.shiftKey ? -1 : 1)) e.preventDefault()
  } else if (e.key === "Enter" && !e.isComposing) {
    const el = activeEl()
    const row = el && [...rows.values()].find(r => r.el === el)
    if (!row) return // nothing selected: the form submits what's typed
    e.preventDefault()
    pickRow(row)
  }
})

// Ctrl+K / Cmd+K toggles top input, standard launcher palette shortcut.
window.addEventListener("keydown", (e: KeyboardEvent) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.preventDefault()
    if (document.activeElement === input && !suggestions.hidden) {
      hideSuggestions()
      input!.blur()
    } else {
      input!.focus()
      input!.select()
      showSuggestions()
    }
  }
})

function refreshSuggestions() {
  prewarmSuggestions()
  if (!suggestions.hidden) syncSuggestions()
  notifyAppsChanged()
  scheduleSpacesBar()
}

function bringToTopOfStack(root: HTMLElement) {
  if (!root || !stage.contains(root)) return
  if (stage.firstElementChild === root) return
  stage.insertBefore(root, stage.firstElementChild)
}

function persistDomOrder() {
  const ordered = Array.from(stage.children)
    .filter(
      (el): el is HTMLElement => el instanceof HTMLElement && el.classList?.contains("napp-window")
    )
    .map(el => (el as HTMLElement).dataset.instanceId)
    .filter((id): id is string => typeof id === "string")
  if (ordered.length === 0) return
  const open2 = persist.readOpen()
  const byId = new Map<string, any>(open2.map((s: any) => [s.instanceId, s]))
  const nextOrder = []
  const used = new Set()
  for (const id of ordered) {
    const s = byId.get(id)
    if (s) {
      // system napps aren't in `open`, so they get filtered here automatically
      nextOrder.push(s)
      used.add(id)
    }
  }
  for (const s of open2) {
    if (!used.has(s.instanceId)) nextOrder.push(s)
  }
  persist.writeOpen(nextOrder)
  scheduleSpacesBar()
}

function makeLaunchOpts() {
  return {
    onProgress: setStatus,
    onStateChange: (state: NappWindowState) => {
      if (isWindowInactive(state.instanceId)) return // background-space window
      commitWindowState(state)
      maybeRepack()
    },
    onReorder: persistDomOrder,
    onClose: (instanceId: string) => {
      persist.removeOpen(instanceId)
      refreshSuggestions()
    },
    onDestroy: (instanceId: string) => {
      const entry = persist.readOpen().find(s => s.instanceId === instanceId)
      persist.removeOpen(instanceId)
      if (entry?.nappId) {
        const stillUsed = persist.readOpen().some(s => s.nappId === entry.nappId)
        if (!stillUsed && !uninstallingNapps.has(entry.nappId)) {
          // Wipe the napp's origin storage (IDB, localStorage, caches, SW)
          // so re-installing it later starts from a clean slate.
          finalizeNappRemoval(entry.nappId, "Wiping")
            .then(() => {})
            .catch(err => setStatus(`Wipe error: ${err.message}`))
        }
      }
      refreshSuggestions()
    }
  }
}

// Window commits come in bursts: a pack moves every window, one commit each,
// and each used to read and write the whole spaces document on its own. Saved
// together instead, as the burst's task ends (a microtask, so the next task
// already reads it). A window gone by then (closed in the same task) isn't
// brought back.
const pendingWindowStates = new Map<string, NappWindowState>()
function commitWindowState(state: NappWindowState) {
  if (!pendingWindowStates.size) queueMicrotask(flushWindowStates)
  pendingWindowStates.set(state.instanceId, state)
}
function flushWindowStates() {
  const states = [...pendingWindowStates.values()].filter(s => hasOpenWindow(s.instanceId))
  pendingWindowStates.clear()
  if (!states.length) return
  persist.updateOpenMany(states)
  refreshSuggestions()
}

// Resolves once a frame has painted — at once in a hidden tab, where none comes.
function nextPaint(): Promise<void> {
  return new Promise(resolve => {
    if (document.hidden) setTimeout(resolve, 0)
    else requestAnimationFrame(() => setTimeout(resolve, 0))
  })
}

async function restoreAll() {
  console.debug("[launch] restoreAll — restoring", {
    sessionCount: persist.readOpen().length
  })
  // The space first, then its windows: the bar paints before a heavy napplet
  // can hold the thread, and the input reads "loading…" until the last one is
  // in. Each lands its chip as it mounts (restoreAllInner).
  renderSpacesBar()
  const release = holdLoading()
  await nextPaint()
  // Stage bounds are in flux while windows mount (scrollbar appears once one
  // lands below the fold): no repacking until they settle. See host.ts.
  setStageSettling(true)
  try {
    await restoreAllInner()
  } finally {
    release()
    // Two frames: one for layout, one for the scrollbar/spacer to settle.
    requestAnimationFrame(() => requestAnimationFrame(() => setStageSettling(false)))
  }
}

async function restoreAllInner() {
  for (const state of persist.readOpen()) {
    // Skip windows already live (e.g. one moved into this space while it was
    // still unmaterialized) so materializing the space can't mount a duplicate.
    if (hasOpenWindow(state.instanceId)) continue
    try {
      if (state.system && state.systemId) {
        const def = systemRegistry[state.systemId]
        if (!def) continue
        const win = launchSystem(stage, state.systemId, def, systemCtx, {
          ...makeSystemLaunchOpts(state.systemId),
          instanceId: state.instanceId,
          params: state.params,
          position: state.position,
          status: state.status
        })!
        persist.updateOpen(state.instanceId, {
          ...win.getState(),
          system: true,
          systemId: state.systemId
        })
        continue
      }
      // Napplets aren't served from an origin — re-verify + srcdoc them from
      // the stored manifest, not the nsite launch path (which would point the
      // iframe at a non-existent SW origin and load the launcher instead).
      const win = state.nappId.startsWith("napplet~")
        ? await restoreNapplet(state)
        : await launch(stage, state.nappId, {
            ...makeLaunchOpts(),
            instanceId: state.instanceId,
            petname: state.petname,
            params: state.params,
            position: state.position,
            status: state.status
          })
      if (!win) continue
      const restoredState = win.getState()
      persist.updateOpen(state.instanceId, restoredState)
      void replayActions(restoredState.instanceId).catch((err: any) => {
        console.warn("[launch] replayActions failed", {
          instanceId: restoredState.instanceId,
          err
        })
      })
    } catch (err: any) {
      setStatus(`Failed to restore ${state.nappId}: ${err.message}`)
    } finally {
      renderSpacesBar() // its chip, as each window lands
    }
  }
}

// Bump the instance-id serial past every numeric id anywhere — live windows AND
// every space's persisted windows (even unvisited ones) — so a new window can't
// collide with one we'll restore when a not-yet-materialized space is opened.
function bumpInstanceSerial() {
  let maxId = 0
  const ids = [...persist.allOpenWindows().map(w => w.window.instanceId), ...allInstanceIds()]
  for (const iid of ids) {
    const n = parseInt(iid, 10)
    if (!isNaN(n) && n > maxId) maxId = n
  }
  setInstanceIdSerial(maxId + 1)
}

// Switch to another space. We do NOT tear windows down — each space's windows
// stay mounted (so their iframe state survives) and we just toggle visibility.
// A space's windows are mounted only the first time it's visited this session.
// No snapshot is needed: each space's `open` is mutated live in the document, so
// flipping the current pointer is enough to make readOpen() reflect the target.
async function switchSpace(targetId: string) {
  if (targetId === currentSpaceId) return
  persist.setCurrentSpaceId(targetId)
  currentSpaceId = targetId
  packModeOn = persist.getSpacePackMode(targetId)
  // Reveal the target's windows, hide every other space's.
  setActiveSpace(targetId)
  if (!materializedSpaces.has(targetId)) {
    // First visit this session: mount its windows from the saved layout.
    materializedSpaces.add(targetId)
    bumpInstanceSerial()
    await restoreAll()
  }
  applyPackMode()
  // The spacer was sized around the space we just left — re-measure against the
  // windows that are actually visible here.
  syncStageBottomSpacer(stage)
  refreshSuggestions()
}

// Create a new (empty) space and switch into it.
async function createSpaceAndSwitch(name?: string): Promise<string> {
  const id = persist.createSpace(name)
  await switchSpace(id)
  renderSpacesBar()
  return id
}

// ─── Window menu ────────────────────────────────────────────────
// A window's menu (napp-window.ts) asks for what the launcher owns as it
// opens: the app's default, from what the window shows, and the other spaces
// to move it to.
stage.addEventListener("napp-menu-request", e => {
  const d = (e as CustomEvent).detail as { instanceId: string; items: HTMLElement[] }
  const item = (label: string, run: () => void, cls = "") =>
    button({ label, variant: "ghost", class: `napp-menu-item ${cls}`.trim(), onClick: run })
  const dflt = defaultFromWindow(d.instanceId)
  if (dflt) {
    d.items.push(
      item("use as default", () => {
        systemCtx.apps.setDefaultAction(dflt.nappId, dflt.action)
        setStatus(`${friendlyNameFor(dflt.nappId)} opens with ${dflt.action.name}`)
      })
    )
  }
  d.items.push(overline("move to", "napp-menu-label"))
  for (const s of persist.listSpaces()) {
    if (s.id === currentSpaceId) continue
    d.items.push(item(s.name, () => void moveToSpace(d.instanceId, s.id)))
  }
  d.items.push(item("+ new space", () => void moveToSpace(d.instanceId, null), "napp-menu-new"))
})

// What the window shows, as its app's default: an installed napp's window
// whose current action can be one and isn't already.
function defaultFromWindow(instanceId: string): { nappId: string; action: DefaultAction } | null {
  const state = persist.readOpen().find(w => w.instanceId === instanceId)
  if (!state || state.system || state.nappId.startsWith("dev~")) return null
  const app = persist.getInstalledApp(state.nappId)
  if (!app || app.temporary) return null
  const cur = persist.currentActions(state).at(-1)
  const action = cur && defaultActionFrom(cur.name, cur.payload)
  if (!action || !handlesAction(app.actions, action.name)) return null
  const had = app.defaultAction
  if (had && had.name === action.name && had.payload === action.payload) return null
  return { nappId: state.nappId, action }
}

// Null: a new space.
async function moveToSpace(instanceId: string, spaceId: string | null) {
  const targetId = spaceId ?? persist.createSpace()
  // The window arrives carrying the position it held in the space it left,
  // which says nothing about what's already here — keep it and the window
  // lands on top of whatever occupies those pixels. A packed target treats it
  // as newly arrived and slots it into the leftover space (the flag has to be
  // set before switchSpace, which packs on entry); a freeform one gets it a
  // free spot of its own, leaving the rest of the layout alone.
  const targetPacks = persist.getSpacePackMode(targetId)
  if (targetPacks) markPackNew(instanceId)
  persist.moveOpenToSpace(instanceId, targetId)
  moveWindowToSpace(instanceId, targetId)
  maybeRepack() // tidy the source layout now the window has left
  await switchSpace(targetId) // follow the window into its new space
  // Placed here rather than left to switchSpace's own maybeRepack: that one is
  // rAF-coalesced and the maybeRepack above has already claimed the slot, so it
  // returns early. Landing the window is part of the move — do it now. A full
  // grid leaves it floating where it was instead.
  if (!targetPacks) placeInFreeSpot(stage, instanceId)
  else if (!floatNewWithoutRoom()) bestFitPack(stage)
  renderSpacesBar()
  const name = persist.listSpaces().find(s => s.id === targetId)?.name || "space"
  setStatus(`Moved to ${name}`)
}

// Commit the current windows as this space's saved layout. The button shows a
// check for a moment, lit, then dims: nothing left to save.
let saveFlash = 0
function saveCurrentSpace() {
  persist.commitSpaceSaved(currentSpaceId)
  setStatus("Space saved")
  spacesSaveBtn.replaceChildren(icon("check"))
  spacesSaveBtn.classList.add("just-saved")
  clearTimeout(saveFlash)
  saveFlash = window.setTimeout(() => {
    spacesSaveBtn.replaceChildren(icon("save"))
    spacesSaveBtn.classList.remove("just-saved")
  }, 1200)
  renderSpacesBar()
}

// Whether the space moved on from its saved layout: a window opened, closed,
// reordered, moved, resized, minimized, pinned or renamed, or the pack mode.
// Not a focus (the stacking) nor what a napp loaded inside its window. A rect
// counts as a share of the stage it was placed on, so a viewport resize alone
// isn't a change.
function spaceUnsaved(id: string): boolean {
  const sp = persist.getSpace(id)
  if (!sp) return false
  if (sp.packMode !== sp.savedPackMode || sp.open.length !== sp.saved.length) return true
  const { padL, padT } = getStageBounds(stage)
  const ident = (w: NappWindowState) =>
    JSON.stringify([
      w.nappId,
      w.petname,
      w.systemId,
      w.params,
      w.status?.minimized,
      w.status?.pinned
    ])
  // Pixels where the stage isn't known (mobile).
  const rect = (p?: Position) => {
    if (!p) return []
    const sw = p.stage?.width
    const sh = p.stage?.height
    if (!sw || !sh) return [p.left, p.top, p.width, p.height ?? -1]
    return [(p.left - padL) / sw, (p.top - padT) / sh, p.width / sw, (p.height ?? -sh) / sh]
  }
  return sp.open.some((w, i) => {
    const s = sp.saved[i]
    if (ident(w) !== ident(s)) return true
    const a = rect(w.position)
    const b = rect(s.position)
    return a.length !== b.length || a.some((v, j) => Math.abs(v - b[j]) > 0.002)
  })
}

// Revert this space's windows to its last saved layout (loses unsaved changes).
async function resetCurrentSpace() {
  const ok = window.confirm(
    "Reset this space to its saved layout?\n\n" +
      "Windows you've opened, moved, resized, or closed since the last save will be lost."
  )
  if (!ok) return
  // Reset genuinely discards the live windows, so close them and re-mount the
  // saved snapshot from scratch.
  const saved = persist.getSpaceSaved(currentSpaceId)
  teardownSpaceWindows(currentSpaceId)
  persist.writeOpen(saved.open) // becomes the current space's live open
  packModeOn = saved.packMode
  persist.setSpacePackMode(currentSpaceId, packModeOn)
  bumpInstanceSerial()
  await restoreAll()
  applyPackMode()
  refreshSuggestions()
  renderSpacesBar()
}

// Delete the current space and load whichever space becomes current. An
// ephemeral (shared-link) space is discarded: its temp apps are destroyed so
// their origins are wiped now rather than on the next boot.
async function destroyCurrentSpace() {
  const spaces = persist.listSpaces()
  const ephemeral = persist.isEphemeralSpace(currentSpaceId)
  if (!ephemeral && spaces.length <= 1) {
    setStatus("Can't delete the only space")
    return
  }
  const name = spaces.find(s => s.id === currentSpaceId)?.name || "this space"
  const ok = window.confirm(
    ephemeral
      ? `Discard shared space "${name}"?\n\n` +
          "Its apps were never installed; their windows close."
      : `Delete space "${name}"?\n\n` + "Its windows and saved layout will be permanently removed."
  )
  if (!ok) return
  // Gone, but for the history: the space as the link that brings it back
  // (none when nothing in it has an address).
  const link = spaceAsLink(name)
  if (link) persist.addHistory({ kind: "space", name, link })
  if (ephemeral) {
    for (const w of persist.readOpen()) {
      if (!sharedTemps.has(w.nappId)) continue
      destroyByNappId(w.nappId)
      sharedTemps.delete(w.nappId)
    }
  }
  // This space's windows are genuinely gone — close them.
  teardownSpaceWindows(currentSpaceId)
  materializedSpaces.delete(currentSpaceId)
  persist.deleteSpace(currentSpaceId)
  currentSpaceId = persist.getCurrentSpaceId() // deleteSpace re-points current
  packModeOn = persist.getSpacePackMode(currentSpaceId)
  // Reveal the new current space — reusing its windows if already mounted.
  setActiveSpace(currentSpaceId)
  if (!materializedSpaces.has(currentSpaceId)) {
    materializedSpaces.add(currentSpaceId)
    bumpInstanceSerial()
    await restoreAll()
  }
  applyPackMode()
  refreshSuggestions()
  renderSpacesBar()
}

// ── spaces bar ──────────────────────────────────────────────────
let spacesBarQueued = false
function scheduleSpacesBar() {
  if (spacesBarQueued) return
  spacesBarQueued = true
  requestAnimationFrame(() => {
    spacesBarQueued = false
    renderSpacesBar()
  })
}

function iconButton(name: string, title: string, onClick: () => void) {
  const b = button({ variant: "ghost", title, onClick })
  b.appendChild(icon(name))
  return b
}

// Persistent spaces-bar structure: built once, then renderSpacesBar() updates
// its contents in place. The space TABS in particular are reused across renders
// (keyed by data-space-id) so toggling .active animates — a freshly-created
// element has no prior state to transition from.
let spacesBarBuilt = false
let spacesNameEl: HTMLDivElement
let spacesWinListEl: HTMLDivElement
let spacesTabListEl: HTMLDivElement
// Controls that depend on the kind of the current space: save/reset for a real
// one, keep for an ephemeral one. renderSpacesBar toggles them.
let spacesSaveBtn: HTMLButtonElement
let spacesResetBtn: HTMLButtonElement
let spacesKeepBtn: HTMLButtonElement
let spacesTrashBtn: HTMLButtonElement

function buildSpacesBarSkeleton() {
  // Start: the current space's name. Double-click to rename it.
  spacesNameEl = document.createElement("div")
  spacesNameEl.className = "spaces-current-name"
  spacesNameEl.title = "Double-click to rename this space"
  spacesNameEl.addEventListener("dblclick", () => {
    const cur = persist.listSpaces().find(s => s.id === currentSpaceId)
    const n = window.prompt("Rename space", cur?.name || "")
    if (n != null) {
      persist.renameSpace(currentSpaceId, n)
      renderSpacesBar()
    }
  })

  // Controls for the CURRENT space (save / reset / keep / destroy / share) —
  // handlers read currentSpaceId at call time, so building them once is fine.
  const controls = document.createElement("div")
  controls.className = "spaces-controls"
  spacesSaveBtn = iconButton("save", "Save this space's layout", saveCurrentSpace)
  spacesResetBtn = iconButton("reset", "Reset to saved layout", resetCurrentSpace)
  spacesKeepBtn = iconButton("check", "Keep this space (installs its apps)", keepCurrentSpace)
  spacesTrashBtn = iconButton("trash", "Delete this space", destroyCurrentSpace)
  controls.append(
    spacesSaveBtn,
    spacesResetBtn,
    spacesKeepBtn,
    spacesTrashBtn,
    iconButton("link", "Share this space as a link", shareCurrentSpace)
  )

  // The current space's live windows (taskbar).
  spacesWinListEl = document.createElement("div")
  spacesWinListEl.className = "spaces-windows"

  // The list of spaces (drag to reorder) + new-space.
  spacesTabListEl = document.createElement("div")
  spacesTabListEl.className = "spaces-list"

  const right = document.createElement("div")
  right.className = "spaces-right"
  right.append(
    spacesTabListEl,
    iconButton("plus", "New space", () => createSpaceAndSwitch())
  )

  spacesBar.append(spacesNameEl, controls, spacesWinListEl, right)
  spacesBarBuilt = true
}

function renderSpacesBar() {
  if (!spacesBarBuilt) buildSpacesBarSkeleton()
  const spaces = persist.listSpaces()

  const cur = spaces.find(s => s.id === currentSpaceId)
  const ephemeral = !!cur?.ephemeral
  spacesNameEl.textContent = cur?.name || "space"
  spacesNameEl.classList.toggle("ephemeral", ephemeral)
  // Save lights up and reset shows while there's something to save or revert.
  const unsaved = !ephemeral && spaceUnsaved(currentSpaceId)
  spacesSaveBtn.hidden = ephemeral
  spacesSaveBtn.disabled = !unsaved
  spacesResetBtn.hidden = !unsaved
  spacesKeepBtn.hidden = !ephemeral
  spacesTrashBtn.title = ephemeral ? "Discard this shared space" : "Delete this space"

  // Window taskbar: chips kept by instanceId, changed in place. Click → focus;
  // drag → reorder (see reorderWindows). A touch in any window renders this bar,
  // and iOS drops the click of a tap during which new buttons appear.
  const chips = new Map(
    [...spacesWinListEl.children].map(c => [
      (c as HTMLElement).dataset.instanceId!,
      c as HTMLButtonElement
    ])
  )
  listOpenWindows().forEach((w, i) => {
    let c = chips.get(w.instanceId)
    if (c) chips.delete(w.instanceId)
    else c = buildWindowChip(w.instanceId)
    const label = c.querySelector(".btn-chip-label")!
    if (label.textContent !== w.petname) {
      label.textContent = w.petname
      c.title = `${w.petname} — drag to reorder`
    }
    c.classList.toggle("minimized", w.minimized)
    if (spacesWinListEl.children[i] !== c) {
      spacesWinListEl.insertBefore(c, spacesWinListEl.children[i] ?? null)
    }
  })
  for (const [, c] of chips) c.remove() // windows that closed

  // Space tabs — REUSE existing elements so .active toggles (and its padding
  // transition) animate on a live node instead of being born already-active.
  const existing = new Map(
    [...spacesTabListEl.children].map(c => [
      (c as HTMLElement).dataset.spaceId!,
      c as HTMLButtonElement
    ])
  )
  spaces.forEach((s, i) => {
    let tab = existing.get(s.id)
    if (tab) {
      tab.textContent = s.name // keep name in sync (rename)
      existing.delete(s.id)
    } else {
      tab = buildSpaceChip(s)
    }
    tab.classList.toggle("active", s.id === currentSpaceId)
    tab.classList.toggle("ephemeral", !!s.ephemeral) // cleared once the space is kept
    // Only move the node when its position is actually wrong — re-inserting a
    // node cancels its in-flight transition, which would defeat the .active
    // padding animation on a plain switch (where the order doesn't change).
    if (spacesTabListEl.children[i] !== tab) {
      spacesTabListEl.insertBefore(tab, spacesTabListEl.children[i] ?? null)
    }
  })
  for (const [, tab] of existing) tab.remove() // spaces that no longer exist
}

// FLIP: animate every sibling sliding to its new spot with ease-in-out. Handles
// being called mid-animation — measures current visual positions first, snaps
// any in-flight transforms to rest, then animates from there to the new layout.
function flipReorder(list: HTMLElement, exclude: HTMLElement, mutate: () => void) {
  const others = [...list.children].filter(c => c !== exclude) as HTMLElement[]
  // First: current visual left (includes any active transform).
  const before = new Map(others.map(el => [el, el.getBoundingClientRect().left]))
  // Snap to rest so the post-mutate measurement is the true layout position.
  for (const el of others) {
    el.style.transition = "none"
    el.style.transform = ""
  }
  mutate()
  for (const el of others) {
    const dx = (before.get(el) ?? 0) - el.getBoundingClientRect().left
    if (!dx) {
      el.style.transition = ""
      continue
    }
    el.style.transform = `translateX(${dx}px)`
    void el.offsetWidth // force reflow so the next change animates from here
    el.style.transition = "transform var(--duration-move) var(--ease)"
    el.style.transform = ""
    el.addEventListener("transitionend", () => (el.style.transition = ""), { once: true })
  }
}

// Generic drag-to-reorder for a horizontal chip row. Pointer-based (not native
// HTML5 DnD) so we own the cursor — `grabbing` throughout — with no floating
// ghost; a drag only starts past a small threshold, so a plain click still
// fires. While dragging, the chip slots into the gap under the cursor and the
// others slide aside (FLIP). On drop, commit() runs with the row's items in
// their new DOM order. Shared by the space tabs and the window taskbar.
function makeReorder(opts: { itemSelector: string; commit: (orderedEls: HTMLElement[]) => void }) {
  let drag: { el: HTMLElement; list: HTMLElement; startX: number; started: boolean } | null = null
  let suppressClick = false

  // Item to insert before (first whose midpoint is right of the cursor); null →
  // past the end. Skips the dragged item.
  function dragAfter(list: HTMLElement, x: number): HTMLElement | null {
    let closest: { offset: number; el: HTMLElement | null } = { offset: -Infinity, el: null }
    for (const child of list.querySelectorAll<HTMLElement>(`${opts.itemSelector}:not(.dragging)`)) {
      const box = child.getBoundingClientRect()
      const offset = x - (box.left + box.width / 2)
      if (offset < 0 && offset > closest.offset) closest = { offset, el: child }
    }
    return closest.el
  }

  function onMove(e: PointerEvent) {
    if (!drag) return
    const { el, list, startX } = drag
    if (!drag.started) {
      if (Math.abs(e.clientX - startX) < 4) return // below threshold: still a click
      drag.started = true
      el.classList.add("dragging") // "this one is moving" highlight
    }
    e.preventDefault()
    const after = dragAfter(list, e.clientX)
    if (after === el) return
    const settled = after ? el.nextElementSibling === after : el === list.lastElementChild
    if (settled) return
    flipReorder(list, el, () =>
      after == null ? list.appendChild(el) : list.insertBefore(el, after)
    )
  }

  function onUp() {
    window.removeEventListener("pointermove", onMove)
    window.removeEventListener("pointerup", onUp)
    window.removeEventListener("pointercancel", onUp)
    document.body.classList.remove("space-dragging") // grabbing cursor off
    if (drag?.started) {
      const { el, list } = drag
      el.classList.remove("dragging")
      opts.commit([...list.querySelectorAll<HTMLElement>(opts.itemSelector)])
      suppressClick = true // swallow the click that follows this pointerup
      setTimeout(() => (suppressClick = false), 0)
    }
    drag = null
  }

  return {
    // Wire an item's pointerdown to begin a potential drag.
    attach(el: HTMLElement) {
      el.addEventListener("pointerdown", e => {
        if (e.button !== 0 || !el.parentElement) return
        drag = { el, list: el.parentElement, startX: e.clientX, started: false }
        document.body.classList.add("space-dragging") // grabbing cursor on press
        window.addEventListener("pointermove", onMove)
        window.addEventListener("pointerup", onUp)
        window.addEventListener("pointercancel", onUp)
      })
    },
    // True briefly after a drag so the trailing click can be ignored.
    wasDragging: () => suppressClick
  }
}

// Two reorderable rows in the spaces bar: the space tabs (→ space order) and the
// window taskbar (→ the per-space window/stage order, which is the mobile stack).
const spaceReorder = makeReorder({
  itemSelector: ".spaces-tab",
  commit: els => persist.setSpacesOrder(els.map(e => e.dataset.spaceId!).filter(Boolean))
})
const windowReorder = makeReorder({
  itemSelector: ".spaces-window",
  commit: els => reorderWindows(els.map(e => e.dataset.instanceId!).filter(Boolean))
})

// Reorder the live windows in the stage to match the taskbar order, then sync
// the per-space `open` array from the new DOM order (persistDomOrder). In mobile
// (static flow) this reorders the visible vertical stack; on desktop the windows
// are absolutely positioned, so only the persisted order changes — which still
// drives the mobile layout and the restore order. Keeping the stage DOM in sync
// matters: persistDomOrder reads it, so a taskbar-only reorder would be reverted.
function reorderWindows(instanceIds: string[]) {
  const spacer = stage.querySelector(".stage-bottom-spacer")
  for (const id of instanceIds) {
    const win = stage.querySelector<HTMLElement>(`.napp-window[data-instance-id="${id}"]`)
    // moveBefore (not insertBefore) so the window's iframe keeps running.
    if (win) moveBefore(stage, win, spacer)
  }
  persistDomOrder()
}

function buildWindowChip(instanceId: string): HTMLButtonElement {
  const c = chip({
    label: "", // renderSpacesBar fills the label and title
    class: "spaces-window", // the drag handler selects on it
    onClick: () => {
      if (windowReorder.wasDragging()) return
      focusInstance(instanceId)
    }
  })
  c.dataset.instanceId = instanceId
  windowReorder.attach(c)
  return c
}

function buildSpaceChip(s: { id: string; name: string }): HTMLButtonElement {
  const el = tab({
    label: s.name,
    active: s.id === currentSpaceId,
    title: "Switch space — drag to reorder",
    class: "spaces-tab", // the drag handler selects on it
    onClick: () => {
      if (spaceReorder.wasDragging()) return // just finished a drag, not a real click
      if (s.id !== currentSpaceId) switchSpace(s.id).then(renderSpacesBar)
    }
  })
  el.dataset.spaceId = s.id
  spaceReorder.attach(el)
  return el
}

// Console hook (kept as a convenience alongside the bar).
;(window as any).__spaces = {
  list: () => persist.listSpaces(),
  current: () => currentSpaceId,
  // Debug: every open window across all spaces, grouped by space.
  windows: () =>
    persist.allOpenWindows().map(w => ({
      space: w.spaceName,
      napp: w.window.nappId,
      petname: w.window.petname,
      system: !!w.window.system,
      instanceId: w.window.instanceId
    })),
  doc: () => JSON.parse(localStorage.getItem("nostrapps:spaces") || "null"),
  switch: (id: string) => switchSpace(id).then(renderSpacesBar),
  create: (name?: string) => createSpaceAndSwitch(name),
  save: () => saveCurrentSpace(),
  reset: () => resetCurrentSpace(),
  destroy: () => destroyCurrentSpace(),
  keep: () => keepCurrentSpace(),
  share: () => shareCurrentSpace(),
  rename: (id: string, name: string) => (persist.renameSpace(id, name), renderSpacesBar()),
  remove: (id: string) => (persist.deleteSpace(id), renderSpacesBar())
}

const BOOTSTRAP_KEY = "nostrapps:bootstrapped"
function maybeBootstrap() {
  if (localStorage.getItem(BOOTSTRAP_KEY)) return
  // First ever load: open every system napp once. After this, the user's
  // open/closed state is the source of truth.
  for (const def of systemList) {
    try {
      launchSystemNapp(def.id)
    } catch (err: any) {
      console.warn(`bootstrap ${def.id}:`, err)
    }
  }
  localStorage.setItem(BOOTSTRAP_KEY, "1")
}

// A dev~/temp~ napp is meant to leave nothing behind: closing its window wipes
// its origin (see onDestroy). A reload skips that — the window goes, and with it
// every in-memory trace of the napp, while the origin's data and service worker
// stay. Clear whatever the last session left, before anything else mounts, so
// re-running /dev on the same app starts genuinely empty.
async function sweepEphemeralOrigins() {
  const stale = persist.listEphemeralOrigins()
  if (stale.length === 0) return
  setStatus(`Clearing ${stale.length} leftover dev napp${stale.length === 1 ? "" : "s"}…`)
  for (const nappId of stale) {
    try {
      // A napplet never had an origin; what it kept (the storage and config
      // domains, a napp's too) is with the launcher.
      if (!nappId.startsWith("napplet~")) await wipe(nappId)
      persist.clearNappletStorage(nappId)
      persist.clearNappletConfig(nappId)
      // The close path (finalizeNappRemoval) clears these too — a reload skips
      // it, and an ephemeral napp's "Allow always" must not outlive its data.
      clearDecisions(nappId)
      persist.clearPolicy(nappId) // a grant that outlives its app would skip the next first run
      persist.forgetEphemeralOrigin(nappId) // only on success, so a failure retries next boot
    } catch (err: any) {
      console.warn("[sandbox] sweep failed for", nappId, err)
    }
  }
}

// Asks the browser to keep the launcher's own storage through its evictions:
// the app records, nostrdb, what wasm napps and napplets keep. The browser
// decides by itself: Chrome says yes to an installed web app or one of the
// profile's ten most important sites (used often, or bookmarked), Brave says
// no to a bookmarked one, and neither says yes on localhost. Asked on every
// load until it holds. Not with nothing to keep yet, since a browser may put
// the question to the user. An app's origin can't be covered: a grant asked
// from its frame is recorded for the launcher, so its files are fetched again
// instead (restoreNappFiles in host.ts).
async function keepStorage() {
  if (!account.getPubkey() && persist.getInstalledApps().length === 0) return
  try {
    if (await navigator.storage.persisted()) return
    const kept = await navigator.storage.persist()
    console.debug("[storage] persist", { kept })
  } catch {
    // no storage manager here
  }
}

async function init() {
  void keepStorage()
  persist.resetInstalledPetnames()
  setStatus(
    "Ready — try /apps, /upload, /settings, /logs, /folder, or enter a pubkey/npub/nsite host"
  )
  handlers.setActionDispatcher(runNappAction)
  // Build the local profile search index in the background — searches just
  // see a smaller index until it's done.
  buildUserIndex().catch(err => console.warn("[search] user index build failed", err))
  await sweepEphemeralOrigins()
  // If the user is paired with a bunker, get the connection warm in the
  // background. First sign request will wait if it's still connecting.
  reconnectIfNeeded().catch(err => setStatus(`Bunker reconnect failed: ${err.message}`))
  await handlers.init()
  // System napps that take actions, under their windows' ids.
  for (const def of Object.values(systemRegistry)) {
    if (def.actions?.length) handlers.addApp(`__${def.id}__`, def.actions)
  }
  // The current space's windows are about to be mounted — make it the active
  // (visible) space so they're tagged to it and shown.
  setActiveSpace(currentSpaceId)
  materializedSpaces.add(currentSpaceId)
  // Bump instanceIdSerial past any existing numeric instanceIds so new
  // windows don't collide with persisted entries.
  bumpInstanceSerial()
  await restoreAll()
  maybeBootstrap()
  // Restore doesn't fire onStateChange — kick the packer manually so a
  // session that resumed in pack mode lands cleanly.
  if (packModeOn) maybeRepack()
  broadcastTheme()
  renderSpacesBar()
  // Queue the launcher input's icons and author names for the background —
  // paced behind the rest of the boot and the user's input, see the queue
  // by prewarmSuggestions.
  prewarmSuggestions()
  importShareLink(location.hash).catch(reportShareLinkError)
}
init()
// A link opened in an already-running launcher only changes the hash.
window.addEventListener("hashchange", () => {
  importShareLink(location.hash).catch(reportShareLinkError)
})

// nsite/napp/napplet, for the summary screen.
function manifestAppType(event: { kind: number; tags: string[][] } | null | undefined): string {
  if (!event) return "napp"
  if (event.kind === 5129 || event.kind === 15129 || event.kind === 35129) return "napplet"
  if (event.kind === NAPP_NAMED_KIND || event.kind === WASM_NAMED_KIND) return "napp"
  return "nsite"
}

// First-run-remembered permission gate, shared by every launch path (published,
// dev, folder, temp). Shows the summary + grant screen the first time an app is
// seen; later launches reuse the remembered grant (the app card's permissions
// button re-opens it). Returns the effective policy, or null if cancelled.
async function resolvePolicyForLaunch(
  nappId: string,
  opts: {
    title: string
    icon?: string
    iconBlob?: Blob
    type?: string
    author?: string | null
    declaredDomains: string[]
    optionalDomains?: string[]
  }
): Promise<NappPolicy | null> {
  if (persist.hasPolicy(nappId)) return persist.getPolicy(nappId)
  const granted = await promptNappPolicy(opts)
  if (!granted) return null
  persist.setPolicy(nappId, granted)
  return persist.getPolicy(nappId)
}

// What the permission screen shows for a fetched app: its manifest's icon (the
// file itself when it's one of the app's), type, author and domains.
function policyOptsFor({ files, manifest }: NsiteResult, title: string) {
  const icon = manifest?.tags.find(t => t[0] === "icon")?.[1]
  return {
    title,
    icon: directIconSrc(icon),
    iconBlob: iconBlobFrom(icon, files, manifest),
    type: manifestAppType(manifest),
    author: manifest?.pubkey,
    declaredDomains: requiresFromEvent(manifest),
    optionalDomains: optionalFromEvent(manifest)
  }
}

// The install gate: the first-run screen, asking where to open the app too
// (a space, a new one, or install only). A stored grant (a reinstall keeps
// it) skips the screen and opens where the user is. Null when cancelled.
async function resolvePlacementForInstall(
  nappId: string,
  opts: PolicyPromptOpts,
  launch: boolean
): Promise<{ openIn: string | null } | null> {
  if (persist.hasPolicy(nappId)) return { openIn: launch ? currentSpaceId : null }
  const granted = await promptNappPolicy({
    ...opts,
    ...(launch
      ? { placement: { spaces: persist.listSpaces(), current: currentSpaceId } }
      : { mode: "install" as const })
  })
  if (!granted) return null
  persist.setPolicy(nappId, granted)
  if (!launch) return { openIn: null }
  return { openIn: granted.spaceId === undefined ? currentSpaceId : granted.spaceId }
}

// Into a space other than the current one, the way a moved window is followed.
// NEW_SPACE makes one, only now that the install got this far. One gone
// meanwhile is skipped: the window opens here instead.
async function goToSpace(spaceId: string) {
  if (spaceId === NEW_SPACE) spaceId = persist.createSpace()
  if (spaceId === currentSpaceId) return
  if (!persist.listSpaces().some(s => s.id === spaceId)) return
  await switchSpace(spaceId)
  renderSpacesBar()
}

// A just-installed nsite's first window, in the space its screen picked.
async function openInstalled(nappId: string, petname: string, spaceId: string) {
  await goToSpace(spaceId)
  const win = await launch(stage, nappId, { ...makeLaunchOpts(), petname })
  syncDOM(win)
  win.focus()
}

// A version: that one when it's found, else the latest.
async function install(raw: string, opts: { launch?: boolean; version?: string } = {}): Promise<string> {
  // A temp app, not kept yet (the Apps card's keep): kept. Its card is up
  // from the moment its window is, before there is anything to keep.
  if (sharedTemps.has(raw)) return keepTempApp(raw)
  if (persist.getInstalledApp(raw)?.temporary) throw new Error("still opening")

  let resolved
  try {
    resolved = resolveInput(raw)
    console.debug("[install] input resolved", { raw, resolved })
  } catch {
    console.debug("[install] input could not be resolved", { raw })
    throw new Error(
      `Couldn't resolve "${raw}" — try a pubkey, npub, nprofile, naddr, or nsite hostname`
    )
  }
  // The address of a running temp app: kept, not booted a second time into
  // the same origin with the sweep still due on it.
  const tempId = nappIdFor(resolved)
  if (sharedTemps.has(tempId)) return keepTempApp(tempId)

  // NIP-5D napplet (its own kind) takes the srcdoc loader, not the nsite path.
  if (resolved.kind && isNappletKind(resolved.kind)) {
    return installNapplet({ ...resolved, kind: resolved.kind, version: opts.version }, opts)
  }

  const fetched = await fetchNsite({ ...resolved, version: opts.version }, setStatus)
  console.debug("[install] nsite fetched", {
    nappId: fetched.nappId,
    title: fetched.title,
    fileCount: fetched.files.length,
    hasManifest: !!fetched.manifest
  })
  return installFetched(fetched, raw, opts)
}

// The install proper, from fetched files: the first-run permission screen (a
// stored policy skips it), the boot into the napp's origin, the manifest
// record. Keep runs it on the files a shared space already fetched.
async function installFetched(
  fetched: NsiteResult,
  raw: string,
  { launch = true, installedAt }: { launch?: boolean; installedAt?: number } = {}
): Promise<string> {
  const { nappId, files, title, manifest } = fetched
  // Before the grant lookup and the boot: another author's app under this id
  // would get the installed one's grants and origin.
  if (manifest) persist.assertSameAuthor(nappId, manifest.pubkey)
  const dTag = manifest?.tags.find((t: any) => t[0] === "d")?.[1]
  const petname = title || dTag || raw
  console.debug("[install] installing napp with opts", { nappId, petname })

  const origin = nappOriginFor(nappId)
  const onProgress = setStatus
  const label = title || nappId

  // Summary + permission screen before anything is written; the granted policy
  // ships with the install so the napp's first load is already under the right
  // CSP, and where it opens, if at all. Cancelling aborts. First run only — a
  // reinstall keeps the prior grant and opens where the user is.
  const placed = await resolvePlacementForInstall(nappId, policyOptsFor(fetched, label), launch)
  if (!placed) throw new Error("Install cancelled")

  console.debug("[sandbox] install", { nappId, label, origin })
  onProgress(`Booting ${label}…`)
  await bootNapp(
    origin,
    files,
    onProgress,
    label,
    persist.getStoredPolicy(nappId, manifestAppType(manifest) === "nsite")
  )

  if (manifest) persist.storeInstalledEvent(manifest, petname, installedAt)
  handlers.addApp(nappId, capabilitiesFromEvent(manifest))

  setStatus(`Installed ${label}`)
  if (placed.openIn) await openInstalled(nappId, petname, placed.openIn)
  return nappId
}

// NIP-5D napplet install/launch — the srcdoc path, entirely separate from the
// nsite install above. Resolve + verify the manifest, gate on the permission
// screen (declaredDomains = its R and O tags), store it as an installed app so
// nappletDomainsFor sees the grant, then launch it into an opaque srcdoc window.
async function installNapplet(
  target: {
    pubkey: string
    dTag: string
    relayHints: string[]
    kind: number
    version?: string
  },
  { launch = true }: { launch?: boolean } = {}
): Promise<string> {
  setStatus("Resolving napplet…")
  const resolved = await resolveNappletVersion(target)
  const nappId = persist.computeNappId(resolved.manifest)
  persist.assertSameAuthor(nappId, resolved.manifest.pubkey)

  const placed = await resolvePlacementForInstall(
    nappId,
    {
      title: resolved.title || resolved.dTag,
      type: "napplet",
      author: resolved.manifest.pubkey,
      declaredDomains: resolved.domains,
      optionalDomains: optionalFromEvent(resolved.manifest)
    },
    launch
  )
  if (!placed) throw new Error("Install cancelled")
  persist.storeInstalledEvent(resolved.manifest, resolved.title || resolved.dTag)
  handlers.addApp(nappId, [])
  // Not opened: a restore (its spaces say what's open), or install only.
  if (!placed.openIn) {
    setStatus(`Installed napplet ${resolved.title || resolved.dTag}`)
    return nappId
  }

  await goToSpace(placed.openIn)
  const win = launchNapplet(stage, nappId, resolved.html, {
    ...makeLaunchOpts(),
    petname: resolved.title || resolved.dTag
  })
  syncDOM(win)
  win.focus()
  setStatus(`Launched napplet ${resolved.title || resolved.dTag}`)
  return nappId
}

// Unified launch entry point. Installed napplets have no service-worker origin,
// so the nsite launcher (`launchNsite`) would point their iframe at a URL that
// falls back to the launcher page itself. Route them to the srcdoc path instead.
// Every call site (input, apps, restore, direct paste) goes through here.
async function launch(
  stageEl: HTMLElement,
  nappId: string,
  opts: LaunchOpts = {}
): Promise<NappWindow> {
  if (nappId.startsWith("napplet~")) {
    const win = await launchInstalledNapplet(
      nappId,
      {
        instanceId: opts.instanceId,
        petname: opts.petname,
        position: opts.position,
        status: opts.status
      },
      opts.transient ? makeEphemeralLaunchOpts() : undefined
    )
    if (!win) throw new Error(`napplet ${nappId} could not be launched — its manifest is gone`)
    return win
  }
  return launchNsite(stageEl, nappId, opts)
}

// Materialize a napplet window from its stored manifest: re-verify + re-fetch
// its bytes and srcdoc them. Used for a fresh launch (via `launch` above) and
// for reload restore alike.
async function launchInstalledNapplet(
  nappId: string,
  opts: {
    instanceId?: string
    petname?: string | null
    position?: NappWindowState["position"]
    status?: NappWindowState["status"]
  } = {},
  baseOpts?: LaunchOpts
): Promise<NappWindow | null> {
  const app = persist.getInstalledApp(nappId)
  if (!app?.event && !app?.html) {
    setStatus(`Can't launch napplet ${nappId} — its manifest is gone`)
    return null
  }
  // A napplet with no stored policy launches with zero granted domains, which
  // presents as every required domain missing. Run the same first-run gate as
  // install (returns the stored policy when one exists, so no re-prompt).
  const policy = await resolvePolicyForLaunch(nappId, {
    title: app.petname || app.title || nappId,
    icon: installedIconSrc(app),
    type: "napplet",
    declaredDomains: app.event ? requiresFromEvent(app.event) : (app.requires ?? []),
    optionalDomains: optionalFromEvent(app.event)
  })
  if (!policy) return null
  // Published napplets re-fetch + re-verify from the manifest; local ones run
  // the stored folder bytes directly.
  const resolved = app.event ? await loadNappletFromManifest(app.event, setStatus) : null
  const html = resolved?.html ?? app.html!
  return launchNapplet(stage, nappId, html, {
    ...(baseOpts ?? makeLaunchOpts()),
    ...(opts.instanceId ? { instanceId: opts.instanceId } : {}),
    petname: opts.petname || resolved?.title || app.petname || nappId,
    ...(opts.position ? { position: opts.position } : {}),
    ...(opts.status ? { status: opts.status } : {})
  })
}

// Re-materialize a napplet window on reload from its saved window state.
async function restoreNapplet(state: NappWindowState): Promise<NappWindow | null> {
  return launchInstalledNapplet(state.nappId, {
    instanceId: state.instanceId,
    petname: state.petname,
    position: state.position,
    status: state.status
  })
}

async function installDevApp() {
  try {
    setStatus("Pick directory with metadata.json…")
    const dirHandle = await window.showDirectoryPicker!()
    setStatus("Reading metadata.json…")
    const metaFileHandle = await dirHandle.getFileHandle("metadata.json")
    const metaFile = await metaFileHandle.getFile()
    const metadata = JSON.parse(await metaFile.text())

    if (!metadata?.id) throw new Error("metadata.json must contain an .id field")

    // A dev folder is a wasm napp the same way a published one is: an
    // /app.wasm with no index.html beside it. The files stay in the folder
    // and serve on demand, so only the top level is listed here.
    const wasm = await isWasmDirHandle(dirHandle)

    const nappId = `dev~${slug(metadata.id)}`
    const origin = nappOriginFor(nappId)
    const onProgress = setStatus
    const label = metadata.title || nappId
    const petname = metadata.title || nappId

    // Summary + grant screen (first run only), before boot — same gate as a
    // published install, so dev apps are shown and configurable from the start.
    if (
      !(await resolvePolicyForLaunch(nappId, {
        title: label,
        iconBlob: await iconBlobFromDir(dirHandle, metadata.icon),
        type: "napp",
        declaredDomains: metadata.requires || []
      }))
    ) {
      setStatus("Cancelled")
      return
    }

    setStatus(`Booting dev ${label}…`)
    await bootDevApp(origin, nappId, onProgress, label)

    setDevHandle(nappId, dirHandle)

    persist.storeDevApp({
      nappId,
      title: metadata.title || null,
      icon: metadata.icon || null,
      petname,
      description: metadata.description || null,
      actions: metadata.actions || [],
      requires: metadata.requires || [],
      modes: metadata.modes,
      initialSize: persist.initialSizeFromMeta(metadata),
      kind: wasm ? WASM_NAMED_KIND : NAPP_NAMED_KIND
    })
    handlers.addApp(nappId, metadata.actions || [])

    const win = await launch(stage, nappId, {
      ...makeLaunchOpts(),
      petname
    })
    syncDOM(win)
    win.focus()
    setStatus(`Launched dev ${petname}`)
  } catch (err: any) {
    setStatus(`Error: ${err.message}`)
    console.error(err)
  }
}

async function installDevAppFromUrl(rawUrl: string) {
  try {
    const baseUrl = normalizeDevUrl(rawUrl)
    setStatus(`Fetching ${baseUrl}metadata.json…`)
    const metaRes = await fetch(new URL("metadata.json", baseUrl).toString())
    if (!metaRes.ok) throw new Error(`Fetch metadata.json failed: ${metaRes.status}`)
    const metadata = JSON.parse(await metaRes.text())
    if (!metadata?.id) throw new Error("metadata.json must contain an .id field")

    // A dev server cannot be listed, so the module's presence is checked
    // directly: /app.wasm answers, or this is a page. The file itself serves
    // on demand like every other dev file.
    const wasm = await isWasmDevUrl(baseUrl)

    const nappId = `dev~${slug(baseUrl)}-${slug(metadata.id)}`
    const origin = nappOriginFor(nappId)
    const onProgress = setStatus
    const label = metadata.title || nappId
    const petname = metadata.title || nappId

    if (
      !(await resolvePolicyForLaunch(nappId, {
        title: label,
        icon: metadata.icon
          ? new URL(String(metadata.icon).replace(/^\//, ""), baseUrl).toString()
          : undefined,
        type: "napp",
        declaredDomains: metadata.requires || []
      }))
    ) {
      setStatus("Cancelled")
      return
    }

    setStatus(`Booting dev ${label}…`)
    await bootDevApp(origin, nappId, onProgress, label)

    setDevUrl(nappId, baseUrl)

    persist.storeDevApp({
      nappId,
      title: metadata.title || null,
      icon: metadata.icon || null,
      petname,
      description: metadata.description || null,
      actions: metadata.actions || [],
      requires: metadata.requires || [],
      modes: metadata.modes,
      initialSize: persist.initialSizeFromMeta(metadata),
      kind: wasm ? WASM_NAMED_KIND : NAPP_NAMED_KIND
    })
    handlers.addApp(nappId, metadata.actions || [])

    const win = await launch(stage, nappId, {
      ...makeLaunchOpts(),
      petname
    })
    syncDOM(win)
    win.focus()
    setStatus(`Launched dev ${petname}`)
  } catch (err: any) {
    setStatus(`Error: ${err.message}`)
    console.error(err)
  }
}

function normalizeDevUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error("URL is required")
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `http${trimmed === "localhost" ? "" : "s"}://${trimmed}`
  const u = new URL(withScheme)
  if (!u.pathname.endsWith("/")) u.pathname += "/"
  return u.toString()
}

// Resolves true when the input was a share link: the import reports on itself.
async function launchFromInput(raw: string): Promise<boolean | void> {
  console.debug("[launch] launchFromInput", { raw })

  // Slash commands → system napps or one-shot actions
  if (raw.startsWith("/")) {
    const spaceIdx = raw.indexOf(" ")
    const cmd = spaceIdx === -1 ? raw : raw.slice(0, spaceIdx)
    const args = spaceIdx === -1 ? "" : raw.slice(spaceIdx + 1).trim()

    const sysId = slashCommands[cmd]
    if (sysId) {
      if (args) throw new Error(`${cmd} takes no arguments`)
      console.debug("[launch] slash command → system napp", { sysId })
      await invokeSystemNapp(sysId)
      return
    }
    const actionId = slashActions[cmd]
    if (actionId) {
      console.debug("[launch] slash command → action", { actionId, args })
      actionRegistry[actionId]?.run(systemCtx, args)
      return
    }
    console.debug("[launch] unknown slash command", { raw })
    throw new Error(`Unknown command: ${cmd}`)
  }

  const existing = persist.findSessionByPetname(raw)
  if (existing) {
    if (focusInstance(existing.instanceId)) {
      console.debug("[launch] session already open, focused", {
        raw,
        instanceId: existing.instanceId
      })
      setStatus(`${raw} is already open`)
      refreshSuggestions()
      return
    }
    console.debug("[launch] restoring session by petname", {
      raw,
      nappId: existing.nappId,
      instanceId: existing.instanceId,
      petname: existing.petname
    })

    const win = await launch(stage, existing.nappId, {
      ...makeLaunchOpts(),
      instanceId: existing.instanceId,
      petname: existing.petname,
      position: existing.position,
      status: existing.status,
      params: existing.params
    })
    syncDOM(win)
    win.focus()
    return
  }

  const petNappId = persist.getNappIdForPetname(raw)
  if (petNappId) {
    console.debug("[launch] petname maps to known nappId, restoring fresh", {
      raw,
      nappId: petNappId
    })
    const win = await launch(stage, petNappId, {
      ...makeLaunchOpts(),
      petname: raw
    })
    syncDOM(win)
    win.focus()
    runDefaultAction(win)
    return
  }

  const known = new Set(persist.getInstalledNappIds())
  if (known.has(raw)) {
    console.debug("[launch] raw matches known nappId, restoring fresh", { raw })
    const win = await launch(stage, raw, {
      ...makeLaunchOpts(),
      petname: raw
    })
    syncDOM(win)
    win.focus()
    runDefaultAction(win)
    return
  }

  // "<action> <payload>" — dispatch a napp action from the launcher, the path a
  // napp takes with napp.action(): a handler is picked (or one of its open
  // windows), the action lands and is recorded on the window, so it comes back
  // on restore and goes into a share link. Payloads read like a link's.
  const act = /^([a-z0-9:_-]+)\s+(\S.*)$/i.exec(raw)
  if (act && handlers.hasAction(act[1])) {
    console.debug("[launch] input → action", { name: act[1] })
    await runNappAction("launcher", act[1], decodePayload(act[1], act[2].trim()))
    return
  }

  // A share link, whole or just its `#…`: opens as the link would, in an
  // ephemeral space.
  const link = shareLinkIn(raw)
  if (link) {
    console.debug("[launch] input → share link")
    input.value = "" // taken: the space's tab and "loading…" show it's on its way
    await importShareLink(link)
    return true
  }

  // An address (naddr, nsite host): the app if it's here, else its card.
  return launchAddress(raw)
}

form.addEventListener("submit", async (e: SubmitEvent) => {
  e.preventDefault()
  hideSuggestions()
  const raw = input!.value.trim()
  if (!raw) return
  try {
    const quiet = await launchFromInput(raw)
    if (!quiet) setStatus(`Launched ${raw}`)
    input!.value = ""
  } catch (err: any) {
    setStatus(`Error: ${err.message}`)
    console.error(err)
  }
})

localFolderInput.addEventListener("change", async (e: Event) => {
  const inputFiles = (e.target as HTMLInputElement).files
  if (!inputFiles || inputFiles.length === 0) return
  console.debug("[launch] local folder selected", { fileCount: inputFiles.length })
  try {
    await installLocalApp(await collectLocalFolder(inputFiles!, setStatus))
  } catch (err: any) {
    setStatus(`Error: ${err.message}`)
    console.error(err)
  } finally {
    ;(e.target as HTMLInputElement).value = ""
  }
})

// Install a collected local app (a picked folder, or the files a dev napp
// handed over with napp.dev.installLocal) and open it. One already open is
// reloaded onto the new files instead of getting a second window. Resolves to
// the app's id, or null if the user cancelled its permission screen. `by` is
// the dev napp handing the files over; absent for a picked folder.
async function installLocalApp(
  collected: Awaited<ReturnType<typeof collectLocalFiles>>,
  by?: string
): Promise<string | null> {
  const { nappId, files, metadata, skipped, single } = collected
  console.debug("[launch] local folder collected", {
    nappId,
    fileCount: files.length,
    skipped,
    metadata
  })
  // A lone index.html: declaring `requires` (or a napplet meta) makes it a
  // napplet outright — only a file declaring nothing is ambiguous, and then
  // the permission screen asks. A previous load's choice is remembered
  // (napplet~ record with html, or a plain local~ one).
  if (single) {
    const nappletId = `napplet~${nappId}`
    const label = metadata.title || metadata.id
    const impliedNapplet = single.napplet || (metadata.requires?.length ?? 0) > 0
    let type: string
    if (persist.getInstalledApp(nappletId)?.html) type = "napplet"
    else if (persist.getInstalledApp(nappId)) type = "nsite"
    else if (impliedNapplet) {
      const granted = await resolvePolicyForLaunch(nappletId, {
        title: label,
        icon: directIconSrc(metadata.icon),
        iconBlob: iconBlobFrom(metadata.icon, files),
        type: "napplet",
        declaredDomains: metadata.requires || [],
        optionalDomains: metadata.optional || []
      })
      if (!granted) {
        setStatus("Cancelled")
        return null
      }
      type = "napplet"
    } else {
      const granted = await promptNappPolicy({
        title: label,
        icon: directIconSrc(metadata.icon),
        iconBlob: iconBlobFrom(metadata.icon, files),
        type: "nsite",
        chooseType: true,
        declaredDomains: []
      })
      if (!granted) {
        setStatus("Cancelled")
        return null
      }
      type = granted.type === "napplet" ? "napplet" : "nsite"
      persist.setPolicy(type === "napplet" ? nappletId : nappId, granted)
    }

    if (type === "napplet") {
      persist.storeInstalledLocalApp({
        nappId: nappletId,
        title: metadata.title || null,
        icon: metadata.icon || null,
        petname: label,
        description: metadata.description || null,
        requires: metadata.requires || [],
        html: single.html
      })
      handlers.addApp(nappletId, [])
      // Re-picking the folder while a window is open hot-swaps it onto the
      // new bytes instead of opening a second window.
      const reloaded = reloadNappletWindows(nappletId, single.html)
      if (!reloaded) {
        const win = launchNapplet(stage, nappletId, single.html, {
          ...makeLaunchOpts(),
          petname: label
        })
        syncDOM(win)
        win.focus()
      }
      setStatus(
        `Launched ${label}` +
          (reloaded ? ` — reloaded ${reloaded} window${reloaded === 1 ? "" : "s"}` : "")
      )
      return nappletId
    }
    // nsite: fall through to the normal local install (the policy stored
    // above makes resolvePolicyForLaunch a no-prompt pass-through).
  }

  // install(), but from local, not fetching an nsite. An /app.wasm with
  // no index.html beside it is a wasm napp here the same way it is
  // published.
  const wasm = isWasmListing(files)
  const origin = nappOriginFor(nappId)
  const onProgress = setStatus
  const label = metadata.title || nappId

  // A dev napp replacing an app it didn't install (a picked folder, another
  // dev napp's) asks first: the new files would run with that app's grants
  // and data. The rows are what the new metadata declares, ticked as granted.
  const old = persist.getInstalledApp(nappId)
  if (by && persist.hasPolicy(nappId) && old?.installedBy !== by) {
    const granted = await promptNappPolicy({
      title: old?.petname || label,
      icon: old ? installedIconSrc(old) : undefined,
      type: single ? "nsite" : "napp",
      declaredDomains: metadata?.requires || [],
      current: persist.getPolicy(nappId),
      replacedBy: by
    })
    if (!granted) {
      setStatus("Cancelled")
      return null
    }
    persist.setPolicy(nappId, granted)
  }

  const policy = await resolvePolicyForLaunch(nappId, {
    title: label,
    icon: directIconSrc(metadata?.icon),
    iconBlob: iconBlobFrom(metadata?.icon, files),
    type: single ? "nsite" : "napp",
    declaredDomains: metadata?.requires || []
  })
  if (!policy) {
    setStatus("Cancelled")
    return null
  }

  console.debug("[sandbox] install", { nappId, label, origin, wasm })
  setStatus(`Booting ${label}…`)
  await bootNapp(origin, files, onProgress, label, persist.getStoredPolicy(nappId, !!single))

  const petname = metadata?.title || nappId

  persist.storeInstalledLocalApp({
    nappId,
    title: metadata?.title || null,
    icon: metadata?.icon || null,
    petname,
    description: metadata?.description || null,
    actions: metadata?.actions || [],
    requires: metadata?.requires || [],
    modes: metadata?.modes,
    initialSize: persist.initialSizeFromMeta(metadata),
    // A lone index.html taken as an nsite; anything else came with a
    // metadata.json, so a napp.
    kind: wasm ? WASM_NAMED_KIND : single ? NSITE_NAMED_KIND : NAPP_NAMED_KIND,
    installedBy: by
  })
  handlers.addApp(nappId, metadata?.actions || [])

  if (findOpenWindowByNappId(nappId)) {
    const reloaded = reloadIframesByNappId(nappId)
    setStatus(
      `Installed ${petname}` +
        (reloaded ? ` — reloaded ${reloaded} window${reloaded === 1 ? "" : "s"}` : "")
    )
    return nappId
  }
  const win = await launch(stage, nappId, {
    ...makeLaunchOpts(),
    petname
  })
  syncDOM(win)
  win.focus()
  setStatus(`Launched ${petname}`)
  return nappId
}

function syncDOM(win: NappWindow) {
  bringToTopOfStack(win.root)
  persistDomOrder()
  refreshSuggestions()
  // Pack the new window into the grid (no-op when pack mode is off). Fresh-in-
  // pack windows are flagged in the host, so bestFitPack sizes them 1×2 and
  // appends them rather than disturbing the existing layout, or, with no room
  // left on screen, floats them in free mode (floatNewWithoutRoom).
  maybeRepack()
}

// ─── shared spaces (share links) ────────────────────────────────
// A link (see share-link.ts) opens its apps in an ephemeral space: apps the
// user has run as their installed copy, the rest as temp apps that leave
// nothing behind. Keep installs those for real and promotes the space; Discard
// or a reload drops everything. An address in the launcher input opens its app
// the same way, in the current space.

// The temp apps — a link's, or an address the input opened — by id: what each
// was fetched as (the manifest Keep persists, the files and icon Share may
// need) and the input.
const sharedTemps = new Map<string, { input: string; fetched: NsiteResult }>()
// Cap per link action: an app that never registers the handler would otherwise
// hang the import (callIframe waits for the registration).
const LINK_ACTION_MS = 15_000
// Windows opened into the grid keep the height they were given (user-sized
// holds off the default height cap).
const GRID_STATUS = {
  minimized: false,
  pinned: false,
  userSized: true,
  zIndex: 0
}

// The share link in a launcher input: `#…` as is, or the fragment of a url
// that resolves to nothing else. An nsite address carrying one is still that
// nsite. Null for anything the other paths take.
function shareLinkIn(raw: string): string | null {
  const i = raw.indexOf("#")
  if (i === -1) return null
  const hash = raw.slice(i)
  if (!parseShareLink(hash)) return null
  if (i === 0) return hash
  try {
    resolveInput(raw.slice(0, i))
    return null
  } catch {
    return hash
  }
}

function reportShareLinkError(err: any) {
  console.error("[share-link] error:", err)
  setStatus(`Share link error: ${err.message}`)
}

// The match handlers.findHandlersForAction makes: exact, or "view" for any view:<kind>.
function handlesAction(declared: string[], name: string): boolean {
  return declared.includes(name) || (name.startsWith("view:") && declared.includes("view"))
}

// A fresh window of an installed app gets the app's default action, sent the
// way a link's is, so the window records it. Not when a held action is about
// to land there instead.
function runDefaultAction(win: NappWindow) {
  const { nappId, instanceId } = win.getState()
  const app = persist.getInstalledApp(nappId)
  const d = app?.defaultAction
  if (!d || !handlesAction(app.actions, d.name)) return
  if (pendingAction && handlesAction(app.actions, pendingAction.name)) return
  withTimeout(
    runNappAction("launcher", d.name, decodePayload(d.name, d.payload), { instance: instanceId }),
    LINK_ACTION_MS,
    `${d.name} on ${friendlyNameFor(nappId)}`
  ).catch((err: any) => setStatus(`${d.name} failed: ${err.message}`))
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} timed out`)), ms)
    p.then(
      v => {
        clearTimeout(t)
        resolve(v)
      },
      err => {
        clearTimeout(t)
        reject(err)
      }
    )
  })
}

// An equal grid for n windows in reading order: ceil(√n) columns, the last row
// sharing its width between what's left. Same pixel convention as tileWindows.
function gridCells(n: number): Position[] {
  const b = getStageBounds(stage)
  const width = b.width > 0 ? b.width : 960
  const height = b.height > 0 ? b.height : 600
  const cols = Math.ceil(Math.sqrt(n))
  const rows = Math.ceil(n / cols)
  const cellH = height / rows
  const gap = 8
  const cells: Position[] = []
  for (let i = 0; i < n; i++) {
    const r = Math.floor(i / cols)
    const inRow = r === rows - 1 ? n - r * cols : cols
    const c = i - r * cols
    const cellW = width / inRow
    const x0 = Math.round(b.padL + c * cellW)
    const x1 = Math.round(b.padL + (c + 1) * cellW)
    const y0 = Math.round(b.padT + r * cellH)
    const y1 = Math.round(b.padT + (r + 1) * cellH)
    cells.push({
      left: x0 + gap / 2,
      top: y0 + gap / 2,
      width: Math.max(0, x1 - x0 - gap),
      height: Math.max(0, y1 - y0 - gap)
    })
  }
  return cells
}

type LinkEntry = {
  input: string
  actions: LinkAction[]
  title: string
  // The installed id, or the temp id the app will run under.
  nappId: string
  installed?: InstalledApp
  fetched?: NsiteResult
  // Actions the app handles (its manifest's action tags).
  declared: string[]
}

async function importShareLink(hash: string) {
  const link = parseShareLink(hash)
  if (!link) return
  const loose = link.actions ?? []
  // Out of the address bar right away: a reload lands on the user's own spaces,
  // and a cancelled import leaves nothing behind — but the link stays, in the
  // history (a recent row of the launcher input) and the log.
  history.replaceState(null, "", location.pathname + location.search)
  persist.addHistory({
    kind: "link",
    name: link.windows.length ? link.name : loose.map(a => a.name).join(", "),
    link: hash
  })
  // Apps: their space first. Just actions: no space, they go where they're run.
  if (link.windows.length && !(await importSharedSpace(link, hash))) return
  await runLinkActions(loose)
}

// The actions of no app in the link, as if typed in the input: each goes to
// the app picked for it (the one app or window that takes it, else a choice).
async function runLinkActions(actions: LinkAction[]) {
  for (const a of actions) {
    try {
      await runNappAction("link", a.name, decodePayload(a.name, a.payload))
    } catch (err: any) {
      setStatus(`${a.name} failed: ${err.message}`)
    }
  }
}

// A configuration's new apps on one permission screen: each manifest looked
// up, the screen shown, the grants stored. An app that can't be found is left
// to its install, which fails on its own.
async function grantApps(
  title: string,
  apps: Array<{ naddr: string; version?: string; current?: NappPolicy }>
): Promise<boolean> {
  const found: Array<{ nappId: string; manifest: NostrEvent; current?: NappPolicy }> = []
  for (const a of apps) {
    try {
      const target = resolveInput(a.naddr)
      const nappId = nappIdFor(target)
      if (persist.hasPolicy(nappId)) continue
      setStatus(`Looking up ${target.dTag}…`)
      const { manifest } = await fetchManifest({ ...target, version: a.version })
      if (manifest) found.push({ nappId, manifest, current: a.current })
    } catch {}
  }
  setStatus("")
  if (!found.length) return true
  const tag = (e: NostrEvent, name: string) => e.tags.find(t => t[0] === name)?.[1]
  const granted = await promptAppGrants({
    title,
    apps: found.map(({ nappId, manifest, current }) => ({
      key: nappId,
      title: tag(manifest, "title") || tag(manifest, "d") || nappId,
      icon: directIconSrc(tag(manifest, "icon")),
      type: manifestAppType(manifest),
      author: manifest.pubkey,
      declaredDomains: requiresFromEvent(manifest),
      optionalDomains: optionalFromEvent(manifest),
      current
    }))
  })
  if (!granted) return false
  for (const [nappId, policy] of granted) persist.setPolicy(nappId, policy)
  return true
}

// The link's apps in a new ephemeral space. False when it didn't open.
async function importSharedSpace(link: ShareLink, hash: string): Promise<boolean> {
  setStatus(`Opening shared space "${link.name}" — ${hash}`)
  // The space right away, empty: its tab and the input's "loading…" are the
  // progress while the apps are fetched. Not opened, it goes, and the user is
  // back where they were — unless they went elsewhere meanwhile.
  const from = currentSpaceId
  const spaceId = persist.createEphemeralSpace(link.name)
  const release = holdLoading()
  await switchSpace(spaceId)
  renderSpacesBar()
  let opened = false
  try {
    opened = await openSharedSpace(link, spaceId)
  } finally {
    release()
    if (!opened) {
      teardownSpaceWindows(spaceId)
      materializedSpaces.delete(spaceId)
      persist.deleteSpace(spaceId)
      if (currentSpaceId === spaceId) {
        const still = persist.listSpaces().some(s => s.id === from)
        await switchSpace(still ? from : persist.getCurrentSpaceId())
      }
      renderSpacesBar()
    }
  }
  return opened
}

// The link's apps into the space: fetched, granted on one screen, opened,
// their actions run. False when nothing opened (nothing fetched, cancelled).
async function openSharedSpace(link: ShareLink, spaceId: string): Promise<boolean> {
  // Resolve (and fetch) every app first, so the consent screen is one screen.
  const entries: LinkEntry[] = []
  for (const w of link.windows) {
    let target
    try {
      target = resolveInput(w.input)
    } catch (err: any) {
      setStatus(`Skipping ${w.input}: ${err.message}`)
      continue
    }
    const napplet = target.kind != null && isNappletKind(target.kind)
    const nappId = nappIdFor(target)
    const installed = persist.getInstalledApp(nappId)
    if (installed) {
      entries.push({
        input: w.input,
        actions: w.actions,
        title: installed.petname || installed.title || installed.nappId,
        nappId: installed.nappId,
        installed,
        declared: installed.actions
      })
      continue
    }
    try {
      // The same app twice in a link is fetched once.
      const fetched =
        entries.find(e => e.nappId === nappId)?.fetched ??
        (napplet
          ? nappletAsFetched(await resolveNapplet({ ...target, kind: target.kind! }, setStatus))
          : await fetchNsite(target, setStatus))
      entries.push({
        input: w.input,
        actions: w.actions,
        title: fetched.title || target.dTag,
        nappId,
        fetched,
        declared: capabilitiesFromEvent(fetched.manifest)
      })
    } catch (err: any) {
      setStatus(`Couldn't fetch ${w.input}: ${err.message}`)
    }
  }
  if (!entries.length) {
    setStatus("Nothing in that link could be opened")
    return false
  }

  const manifestOf = (e: LinkEntry) => (e.installed ? e.installed.event : e.fetched!.manifest)
  const others = persist.listSpaces().filter(s => s.id !== spaceId)
  const granted = await promptSharedSpace({
    name: link.name,
    taken: others.map(s => s.name),
    apps: entries.map(e => {
      const iconTag = e.fetched?.manifest?.tags.find(t => t[0] === "icon")?.[1]
      return {
        key: e.nappId,
        title: e.title,
        icon: e.installed ? installedIconSrc(e.installed) : directIconSrc(iconTag),
        iconBlob: e.fetched
          ? iconBlobFrom(iconTag, e.fetched.files, e.fetched.manifest)
          : undefined,
        type: e.installed
          ? persist.classifyInstalled(e.installed)
          : manifestAppType(e.fetched!.manifest),
        installed: !!e.installed,
        declaredDomains: requiresFromEvent(manifestOf(e)),
        optionalDomains: optionalFromEvent(manifestOf(e)),
        actions: e.actions.map(a => ({ ...a, supported: handlesAction(e.declared, a.name) }))
      }
    })
  })
  if (!granted) {
    setStatus("Shared space cancelled")
    return false
  }
  // Trashed while it loaded: nothing to open into.
  if (!persist.listSpaces().some(s => s.id === spaceId)) return false
  // Each temp app's grant from that screen is its policy — the first-run gate
  // install() runs, answered here.
  for (const e of entries) {
    const policy = e.fetched ? granted.policies.get(e.nappId) : undefined
    if (policy) persist.setPolicy(e.nappId, policy)
  }

  persist.renameSpace(spaceId, granted.name)
  await switchSpace(spaceId) // back here, if the wait was spent elsewhere
  renderSpacesBar()

  const cells = gridCells(entries.length)
  const opened: Array<{ instanceId: string; entry: LinkEntry }> = []
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]
    try {
      const win = e.fetched
        ? await launchSharedApp(e.nappId, e.input, e.fetched, e.title, cells[i])
        : await launch(stage, e.nappId, {
            ...makeLaunchOpts(),
            petname: e.title,
            position: cells[i],
            status: GRID_STATUS
          })
      syncDOM(win)
      const state = win.getState()
      // A launch alone doesn't persist a window (its first state change does);
      // the entry is needed now, for the actions to be recorded on it.
      persist.updateOpen(state.instanceId, state)
      opened.push({ instanceId: state.instanceId, entry: e })
    } catch (err: any) {
      setStatus(`Couldn't open ${e.title}: ${err.message}`)
    }
  }
  // Actions in link order, through the dispatcher so they're recorded on the
  // window (replayed when its iframe reloads, carried over by Keep).
  for (const { instanceId, entry } of opened) {
    for (const a of entry.actions) {
      if (!handlesAction(entry.declared, a.name)) continue
      try {
        await withTimeout(
          runNappAction("link", a.name, decodePayload(a.name, a.payload), { instance: instanceId }),
          LINK_ACTION_MS,
          `${a.name} on ${entry.title}`
        )
      } catch (err: any) {
        setStatus(`${a.name} failed for ${entry.title}: ${err.message}`)
      }
    }
  }
  setStatus(`Opened shared space "${link.name}" — keep it to install its apps`)
  return true
}

// The id an install would give an address: napplets have their own namespace.
function nappIdFor(target: { pubkey: string; dTag: string; kind?: number }): string {
  return persist.computeNappId({
    kind: target.kind ?? NAPP_NAMED_KIND,
    pubkey: target.pubkey,
    tags: [["d", target.dTag]]
  })
}

// A temp app: booted at its real origin with its files in that origin's store,
// exactly as an install would — only its record is memory-only and its origin
// is swept on the next boot, unless kept. Keeping then changes nothing the app
// can see. The grant is already stored. A napplet has no origin: it runs from
// its one file, and the sweep clears what the launcher kept for it. Once per
// id: a second window of the same temp is just a launch.
async function bootTempApp(nappId: string, input: string, fetched: NsiteResult, petname: string) {
  if (sharedTemps.has(nappId)) return
  const { files, title, manifest } = fetched
  setStatus(`Booting ${petname}…`)
  persist.rememberEphemeralOrigin(nappId)
  if (!(manifest && isNappletKind(manifest.kind))) {
    await bootNapp(
      nappOriginFor(nappId),
      files,
      setStatus,
      petname,
      persist.getStoredPolicy(nappId, manifestAppType(manifest) === "nsite")
    )
  }
  persist.storeDevApp({
    nappId,
    title: title || null,
    icon: manifest?.tags.find(t => t[0] === "icon")?.[1] || null,
    petname,
    actions: capabilitiesFromEvent(manifest),
    requires: requiresFromEvent(manifest),
    modes: persist.modesFromEventTags(manifest?.tags ?? []),
    initialSize: persist.initialSizeFromEventTags(manifest?.tags ?? []),
    temporary: true,
    event: manifest
  })
  handlers.addApp(nappId, capabilitiesFromEvent(manifest))
  sharedTemps.set(nappId, { input, fetched })
}

// A temp app booted and launched — into a grid cell when a link lays it out.
async function launchSharedApp(
  nappId: string,
  input: string,
  fetched: NsiteResult,
  petname: string,
  position?: Position
): Promise<NappWindow> {
  await bootTempApp(nappId, input, fetched, petname)
  const opts = {
    ...makeLaunchOpts(),
    petname,
    ...(position ? { position, status: GRID_STATUS } : {})
  }
  const { files, manifest } = fetched
  // The bytes were verified a moment ago: no second fetch, as on install.
  if (manifest && isNappletKind(manifest.kind)) {
    return launchNapplet(stage, nappId, await files[0].body.text(), opts)
  }
  return launch(stage, nappId, opts)
}

// An app that's here — installed, or a temp still running — by its id.
async function launchHere(nappId: string) {
  const win = await launch(stage, nappId, {
    ...makeLaunchOpts(),
    petname: friendlyNameFor(nappId)
  })
  syncDOM(win)
  win.focus()
  runDefaultAction(win)
}

// An address in the launcher input. An app that's here is its own launch. Any
// other shows its card in the Apps window first, to try or install. Resolves
// true when it set the status itself.
async function launchAddress(raw: string): Promise<boolean | void> {
  const target = resolveInput(raw)
  const nappId = nappIdFor(target)
  if (persist.getInstalledApp(nappId)) return launchHere(nappId)
  setStatus(`Looking up ${target.dTag}…`)
  const { manifest } = await fetchManifest(target)
  if (!manifest) throw new Error(`app "${target.dTag}" not found`)
  const apps = await invokeSystemNapp("apps")
  await callIframe(apps.getState().instanceId, "detail", manifest)
  const title = manifest.tags.find(t => t[0] === "title")?.[1] || target.dTag
  setStatus(`${title}: try or install it from its card`)
  return true
}

// Try an address: the app opens as a link's app would, a temp under its real
// id, in the current space, kept from its card (the Apps card's keep goes
// through install). The window is up while the fetch runs. An app that's here
// is its own launch.
async function tryAddress(raw: string) {
  const target = resolveInput(raw)
  const nappId = nappIdFor(target)
  if (persist.getInstalledApp(nappId)) return launchHere(nappId)
  // A wasm napp is a module, no page: nothing to show before its bytes are
  // in, and no placeholder iframe to show them in.
  if (target.kind === WASM_NAMED_KIND) {
    const fetched = await fetchNsite(target, setStatus)
    const petname = fetched.title || target.dTag
    if (!(await resolvePolicyForLaunch(nappId, policyOptsFor(fetched, petname)))) {
      persist.forgetDevApp(nappId)
      setStatus("Cancelled")
      return
    }
    const win = await launchSharedApp(nappId, raw, fetched, petname)
    syncDOM(win)
    win.focus()
    return
  }
  // A napplet is srcdoc, no origin: nothing to show before its bytes are in.
  if (target.kind != null && isNappletKind(target.kind)) {
    const fetched = nappletAsFetched(
      await resolveNapplet({ ...target, kind: target.kind }, setStatus)
    )
    const petname = fetched.title || target.dTag
    if (!(await resolvePolicyForLaunch(nappId, policyOptsFor(fetched, petname)))) {
      setStatus("Cancelled")
      return
    }
    const win = await launchSharedApp(nappId, raw, fetched, petname)
    syncDOM(win)
    win.focus()
    return
  }
  // The record first, provisional: it's what marks the id memory-only, and the
  // window writes its state the moment it's focused.
  persist.storeDevApp({ nappId, petname: target.dTag, temporary: true })
  const origin = nappOriginFor(nappId)
  const win = mountWithLoading(stage, nappId, origin, {
    petname: target.dTag,
    ...makeLaunchOpts()
  })
  syncDOM(win)
  win.focus()
  try {
    const fetched = await fetchNsite(target, setStatus)
    const petname = fetched.title || target.dTag
    win.titleEl.textContent = petname
    if (!(await resolvePolicyForLaunch(nappId, policyOptsFor(fetched, petname)))) {
      persist.forgetDevApp(nappId)
      win.close()
      setStatus("Cancelled")
      return
    }
    await bootTempApp(nappId, raw, fetched, petname)
    win.setIframe(`${origin}/`)
  } catch (err) {
    persist.forgetDevApp(nappId)
    win.destroy()
    throw err
  }
}

// A napplet is one file: in the fetched shape an nsite has, the consent
// screen, Keep and Share read both alike.
function nappletAsFetched(n: ResolvedNapplet): NsiteResult {
  return {
    nappId: persist.computeNappId(n.manifest),
    files: nappletFiles(n),
    title: n.title,
    manifest: n.manifest
  }
}
function nappletFiles(n: ResolvedNapplet): NsiteFile[] {
  return [{ path: "/index.html", body: n.body, mime: "text/html" }]
}

// Keep a temp app: its record persisted (the manifest; its first-open time as
// its install time) and the sweep called off. The origin, its files and
// whatever the app saved stay; its windows keep running. Throws for an id
// that isn't a temp app's.
async function keepTempApp(nappId: string): Promise<string> {
  const src = sharedTemps.get(nappId)
  if (!src?.fetched.manifest) throw new Error("not a temporary app")
  const dev = persist.getInstalledApp(nappId)
  const petname = dev?.petname || src.fetched.title || undefined
  persist.storeInstalledEvent(src.fetched.manifest, petname, dev?.installedAt)
  persist.forgetDevApp(nappId)
  persist.forgetEphemeralOrigin(nappId)
  sharedTemps.delete(nappId)
  setStatus(`Kept ${petname || nappId}`)
  notifyAppsChanged()
  return nappId
}

// Keep: every temp app of the space kept for real, then the space promoted.
async function keepCurrentSpace() {
  const spaceId = currentSpaceId
  if (!persist.isEphemeralSpace(spaceId)) return
  const name = persist.listSpaces().find(s => s.id === spaceId)?.name || "space"
  const temps = new Set(
    persist
      .readOpen()
      .filter(w => !w.system && sharedTemps.has(w.nappId))
      .map(w => w.nappId)
  )
  for (const tempId of temps) {
    try {
      await keepTempApp(tempId)
    } catch (err: any) {
      setStatus(`Couldn't keep ${friendlyNameFor(tempId)}: ${err.message}`)
      return
    }
  }
  persist.promoteSpace(spaceId)
  renderSpacesBar()
  setStatus(`Kept space "${name}"`)
}

// Share: the current space as a link. The share screen (share-dialog.ts, the
// consent screen's twin) lists every window in visual reading order — the
// receiver lays them out from link order alone — with the last payload it got
// per action, lets the user rename, untick and edit, runs one reachability
// check over every app (checkReachable), and shows the link. Windows with no
// address (system, dev, local) are listed as such and can't be included.
const SHARE_HINTS_MAX = 4

// The space's windows the way a link lays them out: reading order.
function windowsInReadingOrder(): NappWindowState[] {
  const row = (w: NappWindowState) => Math.round((w.position?.top ?? 0) / 60)
  return persist
    .readOpen()
    .filter(w => !w.system)
    .sort((a, b) => row(a) - row(b) || (a.position?.left ?? 0) - (b.position?.left ?? 0))
}

// The address a window's app opens from, plain (the share screen's check adds
// the relay hints). Null for an app with none (dev, local).
function addressFor(nappId: string): string | null {
  const app = shareableFor(nappId)
  if (!app) return null
  const { pubkey, kind } = app.manifest
  return naddrEncode({ pubkey, kind, identifier: app.dTag })
}

// The current space as a link, for the history: its windows with the last
// payload each got per action, up to where each window is. Null when nothing in it has an address.
function spaceAsLink(name: string): string | null {
  const windows: LinkWindow[] = []
  for (const w of windowsInReadingOrder()) {
    const input = addressFor(w.nappId)
    if (!input) continue
    const last = new Map<string, unknown>()
    for (const a of persist.currentActions(w)) last.set(a.name, a.payload)
    const actions: LinkAction[] = []
    for (const [n, p] of last) {
      const payload = encodePayload(n, p)
      if (payload !== null) actions.push({ name: n, payload })
    }
    windows.push({ input, actions })
  }
  return windows.length ? buildShareLink({ name, windows }, "") : null
}

async function shareCurrentSpace() {
  const name = persist.listSpaces().find(s => s.id === currentSpaceId)?.name || "space"
  const windows = windowsInReadingOrder()
  if (!windows.length) {
    setStatus("Nothing open in this space")
    return
  }
  // Icons the way the Apps card gets them — an installed app's probed (and
  // cached) blossom src, waited on briefly so the screen opens promptly; a
  // temp app's from the bytes it was fetched with.
  const shareWindows: ShareWindow[] = await Promise.all(
    windows.map(async (w): Promise<ShareWindow> => {
      const installed = persist.getInstalledApp(w.nappId)
      const temp = sharedTemps.get(w.nappId)?.fetched
      const iconTag = temp?.manifest?.tags.find(t => t[0] === "icon")?.[1]
      const icon = installed
        ? await withTimeout(iconSrcFor(installed, true), 1500, "icon").catch(() => null)
        : null
      const last = new Map<string, unknown>()
      for (const a of persist.currentActions(w)) last.set(a.name, a.payload)
      return {
        key: w.nappId,
        title: w.petname,
        icon: icon ?? undefined,
        iconBlob: temp ? iconBlobFrom(iconTag, temp.files, temp.manifest) : undefined,
        type: persist.classifyNappId(w.nappId),
        shareable: !!shareableFor(w.nappId),
        actions: [...last].map(([n, p]) => ({ name: n, payload: encodePayload(n, p) }))
      }
    })
  )
  await openShareDialog({
    name,
    windows: shareWindows,
    // The screen shows checking… / all good / error per app; the status line
    // narrates the steps.
    check: keys =>
      checkReachable(
        keys.flatMap(k => {
          const app = shareableFor(k)
          return app ? [[k, app] as const] : []
        }),
        (key, msg) => setStatus(`${shareWindows.find(w => w.key === key)?.title ?? key}: ${msg}`)
      ),
    buildLink: (n, ws) =>
      buildShareLink({ name: n, windows: ws }, `${location.origin}${location.pathname}`),
    encode: encodePayload
  })
}

type Shareable = { manifest: NostrEvent; dTag: string; files(): Promise<NsiteFile[]> }

// What a window's app can be shared as: its manifest, and its bytes for the
// healing — a temp app's fetched files, an installed napp's read back out of
// its origin, an installed napplet's (no origin) fetched again from its
// manifest. Null for apps with no address (dev, local, a napplet with no name).
function shareableFor(nappId: string): Shareable | null {
  const temp = sharedTemps.get(nappId)
  const manifest = temp ? temp.fetched.manifest : persist.getInstalledApp(nappId)?.event
  if (!manifest) return null
  if (
    ![NSITE_NAMED_KIND, NAPP_NAMED_KIND, WASM_NAMED_KIND, NAPPLET_NAMED_KIND].includes(
      manifest.kind
    )
  )
    return null
  const dTag = manifest.tags.find(t => t[0] === "d")?.[1]
  if (!dTag) return null
  const installed = isNappletKind(manifest.kind)
    ? async () => nappletFiles(await loadNappletFromManifest(manifest))
    : () => readNappFiles(nappId)
  return { manifest, dTag, files: temp ? async () => temp.fetched.files : installed }
}

// One check over every app the link carries: each manifest republished and
// its blobs probed, one upload auth for everything missing (one signing
// prompt), and per app the naddr with the relays holding its manifest as
// hints. Never fails the share: an app whose check errors out gets an naddr
// without hints, and says so.
async function checkReachable(
  apps: Array<readonly [string, Shareable]>,
  onProgress: (key: string, msg: string) => void
): Promise<Map<string, ShareCheck>> {
  const naddrFor = (app: Shareable, relays: string[]) =>
    naddrEncode({
      pubkey: app.manifest.pubkey,
      kind: app.manifest.kind,
      identifier: app.dTag,
      relays
    })
  const out = new Map<string, ShareCheck>()
  const failed = (key: string, app: Shareable, err: any) => {
    const error = `check failed: ${err?.message ?? String(err)}`
    onProgress(key, error)
    out.set(key, { input: naddrFor(app, []), uploaded: 0, missing: "", hints: 0, error })
  }

  // Every app's relays, servers and bytes, gathered at once.
  const ready: Array<{ key: string; app: Shareable; target: ReplicationTarget }> = []
  await Promise.all(
    apps.map(async ([key, app]) => {
      const { manifest } = app
      try {
        onProgress(key, "finding relays…")
        // Where it was seen this session, the author's write relays, the napp relays.
        const seen = Array.from(pool.seenOn.get(manifest.id) || []).map((r: any) => r.url as string)
        const relays = [...new Set([...seen, ...(await manifestRelays(manifest.pubkey))])]
        const servers = await blobServers(manifest, manifest.pubkey)
        let files: NsiteFile[] = []
        try {
          files = await app.files()
        } catch (err) {
          console.warn("[share] can't read the app's files", err) // probe-only, then
        }
        const byPath = new Map(manifestPaths(manifest).map(p => [p.path, p]))
        ready.push({
          key,
          app,
          target: {
            manifest,
            relays,
            servers,
            files: files.flatMap(f => {
              const p = byPath.get(f.path.startsWith("/") ? f.path : `/${f.path}`)
              return p ? [{ sha: p.sha, body: f.body, mime: f.mime || p.mime }] : []
            }),
            onProgress: msg => onProgress(key, msg)
          }
        })
      } catch (err) {
        failed(key, app, err)
      }
    })
  )
  // Keep the caller's order, so the one signing prompt lists apps as shown.
  ready.sort((a, b) => apps.findIndex(x => x[0] === a.key) - apps.findIndex(x => x[0] === b.key))

  try {
    const results = await ensureReplicatedAll(ready.map(r => r.target))
    ready.forEach((r, i) => {
      const res = results[i]
      const hints = res.relays.slice(0, SHARE_HINTS_MAX)
      const n = res.missing.length
      out.set(r.key, {
        input: naddrFor(r.app, hints),
        uploaded: res.uploaded,
        missing: n ? `${n} file${n === 1 ? "" : "s"}` : "",
        hints: hints.length
      })
    })
  } catch (err) {
    for (const r of ready) failed(r.key, r.app, err)
  }
  return out
}
