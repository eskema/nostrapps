export const id = "apps"
export const title = "Apps"
export const slash = "/apps"
// Both lists grow after mount (installs, discovery streaming in), so measuring
// what's there at open would size the window to a moment that doesn't last.
export const height = START_HEIGHT

import { pool, purgatory } from "@nostr/gadgets/global"
import { loadBlossomServers } from "@nostr/gadgets/lists"
import { decode, naddrEncode, npubEncode } from "@nostr/tools/nip19"
import { normalizeURL } from "@nostr/tools/utils"
import { loadNostrUser } from "@nostr/gadgets/metadata"

import type { AppType, InstalledApp, SystemCtx } from "../types.js"
import { classifyEvent, classifyInstalled, getNappletConfig } from "../persistence.js"
import { unsupportedRequires } from "../napp-permissions.js"
import { openNappConfigSettings } from "../napp-config.js"
import { getDevHandle, readNappFiles } from "../sandbox/host.js"
import { START_HEIGHT } from "../sandbox/napp-window.js"
import { installedIconSources, nappletIconSrc, resolveCardIcon } from "../nsite/icon.js"
import { detailField, renderAppCard, type AppCardOpts } from "./card.js"
import { appFeedback } from "./app-feedback.js"
import { appSets, setDetail, type AppSet } from "./app-sets.js"
import { CONFIG_KIND } from "../configuration.js"
import { nappIdOf } from "../configuration-state.js"
import { dispatchAction } from "../handlers.js"
import { currentSigner } from "../signers/index.js"
import { SubCloser } from "@nostr/tools/abstract-pool"
import {
  NAPP_RELAYS,
  NSITE_NAMED_KIND,
  NAPP_NAMED_KIND,
  WASM_NAMED_KIND,
  addServer,
  addedServers,
  blobServers,
  fetchPointed
} from "../nsite/fetch.js"
import { resolveInput } from "../nsite/resolve.js"
import type { Filter } from "@nostr/tools/filter"
import {
  NAPPLET_NAMED_KIND,
  declaredDomains,
  isNappletKind,
  isOldNappletFormat,
  manifestDescription,
  requiredDomains
} from "../nsite/napplet.js"
import { NostrEvent } from "@nostr/tools"
import { BlossomClient } from "@nostr/tools/nipb7"
import { DEFAULT_BLOSSOM_SERVERS, normalizeServer, publishOutcomes } from "../utils.js"
import { onRelayAuth } from "../relay-auth.js"
import { isValidNamedNapplet } from "../nsite/napplet-manifest.js"
import { hasBytes } from "../nsite/heal.js"

// Addressable app kinds shown in Discover: nsites, napps, wasm napps, and
// named napplets.
const DISCOVER_KINDS = [NSITE_NAMED_KIND, NAPP_NAMED_KIND, WASM_NAMED_KIND, NAPPLET_NAMED_KIND]

// Kind 35129 is shared with unrelated applications, so the kind alone doesn't
// make an event a napplet.
function isDiscoverableManifest(event: NostrEvent): boolean {
  return (
    DISCOVER_KINDS.includes(event.kind) &&
    (event.kind !== NAPPLET_NAMED_KIND || isValidNamedNapplet(event))
  )
}
import {
  badge,
  button,
  type ButtonVariant,
  check,
  chip,
  code,
  details,
  el,
  empty,
  icon,
  input,
  list,
  overline,
  ring,
  sticky,
  tabs,
  authors
} from "./ui.js"
import type { AppIcon, List } from "./ui.js"

const DEFAULT_RELAYS = NAPP_RELAYS

// A blossom server can sit on a request for a blob it doesn't have instead of
// answering 404, and an <img> waiting on it never errors: past this long, a
// card icon asks the next server.
const ICON_WAIT_MS = 4000

export function mount(
  container: HTMLElement,
  ctx: SystemCtx,
  opts: { params?: any; onStateChange?: (state: any) => void } = {}
) {
  let currentTab = "installed"

  // ─── Installed tab state ───
  let installedFilter = ""
  let _installedListEl: HTMLElement | null = null
  // Signature of the installed app set; used to skip needless rebuilds (which
  // would collapse any open <details>) when the apps-changed signal fires for
  // unrelated reasons (e.g. a window moved).
  let _installedSig = ""
  // Signature of which installed apps currently have an update available, so the
  // streaming discovery subscription only re-renders the list when it changes.
  let _installedUpdatesSig = ""
  // The "<N> updates" row under the search: the chip filters the list down to
  // the apps with an update, the button updates them all.
  let updatesOnly = false
  let _updatesRowEl: HTMLElement | null = null
  let _updatesChipEl: HTMLButtonElement | null = null
  let _updateAllEl: HTMLButtonElement | null = null

  // Type filter shared across both tabs (all · nsites · napps · napplets).
  let typeFilter: "all" | AppType = "all"
  // A segmented control bound to typeFilter; re-applies both tabs' filters on
  // change. Each pane renders its own instance (kept in sync via typeFilter).
  function buildTypeSegments(): HTMLElement {
    return tabs<"all" | AppType>({
      class: "apps-typeseg",
      items: [
        { value: "all" },
        { value: "nsite", label: "nsites" },
        { value: "napp", label: "napps" },
        { value: "napplet", label: "napplets" }
      ],
      active: typeFilter,
      onChange: val => {
        typeFilter = val
        applyInstalledFilter()
        applyFilter()
      }
    })
  }

  // List or grid, for both tabs, kept with the window (params).
  let view: "list" | "grid" = opts.params?.view === "grid" ? "grid" : "list"
  // Turns the lists to the other view; its glyph is that view's. One per pane,
  // repainted in place when either is clicked.
  function buildViewToggle(): HTMLButtonElement {
    const b = button({
      variant: "ghost",
      class: "apps-view",
      onClick: () => setView(view === "grid" ? "list" : "grid")
    })
    paintViewToggle(b)
    return b
  }
  function paintViewToggle(b: HTMLButtonElement) {
    const other = view === "grid" ? "list" : "grid"
    b.replaceChildren(icon(other === "grid" ? "tile" : "list"))
    b.title = other
    b.setAttribute("aria-label", other)
  }
  function setView(v: "list" | "grid") {
    view = v
    appsContent.classList.toggle("apps-grid", v === "grid")
    for (const b of appsContent.querySelectorAll<HTMLButtonElement>(".apps-view")) paintViewToggle(b)
    emitParams()
  }

  // ─── Discover tab state ───
  let filter = ""
  // An action nothing installed takes (the launcher's `handlers` action): the
  // list is only what handles it, the exact ones first — `view:<kind>` before
  // a generic `view`, and a card's try and install are one choose. Cleared
  // from its bar, never kept with the window.
  let actionFilter: string | null = null
  // The action's payload as text, for the bar to show what's being opened.
  let actionPayload = ""
  let _actionBarEl: HTMLElement | null = null
  // Newest manifest per napp address (computeNappId). Relays replace
  // addressable events on write, but a stale version still arrives from any
  // relay the newer publish didn't reach — the collapse happens here.
  const manifests = new Map<string, any>()
  let pending: any[] = [] // events arrived since the last incremental flush
  // Restore a previously-saved custom relay list. emitParams persists it
  // under the session's `params`, which restore feeds back in via opts.params.
  // Empty / absent → fall back to the defaults. `disabled` is the subset the
  // user has toggled off — still listed in the editor, but not subscribed, and
  // napps seen only on disabled relays are hidden from the list.
  let relays = sanitizeRelays(opts.params?.relays)
  if (!relays.length) relays = [...DEFAULT_RELAYS]
  const disabled = new Set<string>(
    sanitizeRelays(opts.params?.disabled).filter(r => relays.includes(r))
  )
  // One subscription per relay so a single relay can be toggled or removed
  // without restarting the others. `relayEose` tracks which finished their
  // initial load; `nappRelays` maps napp address → relay → the newest
  // created_at that relay served for it. Drives the per-relay counts,
  // disabled-relay hiding, and staleness (relay timestamp < newest known =
  // that relay is missing the latest version).
  const subs = new Map<string, SubCloser>()
  const relayEose = new Set<string>()
  const nappRelays = new Map<string, Map<string, number>>()
  // A pointer pasted in the discover search (nevent, naddr, nsite host): the
  // card it names is all the list shows, and the event is looked up on relays
  // once per pointer — `lookups` holds how that went.
  let pointer: Pointer | null = null
  const lookups = new Map<string, "looking" | "missing" | "notapp" | NostrEvent>()

  // The relays' app sets, a row over the list.
  const sets = appSets({
    manifest: addr => {
      const evt = manifests.get(nappIdOf(addr))
      return evt && addr.startsWith(`${evt.kind}:`) ? evt : undefined
    },
    relays: () => enabledRelays(),
    haystack: ({ event, config }) =>
      buildHaystack({
        title: config.title,
        description: config.description,
        id: config.d,
        pubkey: event.pubkey,
        categories: ["app set", ...config.apps.flatMap(a => [a.name ?? "", a.d])],
        actions: []
      }),
    open: showSet
  })

  const sections = tabs<"installed" | "discover">({
    segmented: true,
    class: "apps-tabs",
    items: ["installed", "discover"],
    active: "installed",
    onChange: tab => switchTab(tab)
  })
  const installedPane = el("div", "apps-pane apps-pane-installed")
  const discoverPane = el("div", "apps-pane apps-pane-discover")
  discoverPane.hidden = true
  const detailOverlay = el("div", "apps-detail-overlay")
  detailOverlay.hidden = true
  const appsContent = el("div", "apps-content", installedPane, discoverPane)
  appsContent.classList.toggle("apps-grid", view === "grid")
  // The panel scrolls: tabs and list go by under the toolbar. The overlay is
  // beside it, so it covers the window whatever the scroll.
  const appsPanel = el("div", "apps-panel", sections, appsContent)
  container.replaceChildren(appsPanel, detailOverlay)

  // Clicking a card lays the app-info detail over the whole panel (absolute,
  // inset:0) instead of replacing the list — closing it just hides the overlay,
  // so the list underneath keeps its scroll position and built state. Structure:
  // images (if any) → the list-item card (rebuilt, non-clickable, actions live)
  // → remaining info → files <details> → reactions and comments.
  let detailAbort: AbortController | null = null
  // The set an app's detail was opened from, as it was left, its lookups still
  // going: back returns to it.
  let behind: { parts: ChildNode[]; scroll: number; abort: AbortController | null } | null = null
  function dropBehind() {
    behind?.abort?.abort()
    behind = null
  }
  function closeDetail() {
    dropBehind()
    detailAbort?.abort()
    detailOverlay.hidden = true
    detailOverlay.replaceChildren()
    appsPanel.classList.remove("has-overlay")
  }
  // The overlay emptied for another detail. The signal: it's closed, or gone
  // to the next.
  function newDetail(): AbortSignal {
    dropBehind()
    detailAbort?.abort()
    detailAbort = new AbortController()
    const back = button({
      label: "← back",
      variant: "ghost",
      class: "apps-detail-back",
      onClick: goBack
    })
    detailOverlay.replaceChildren(back)
    return detailAbort.signal
  }
  function goBack() {
    if (!behind) return closeDetail()
    const { parts, scroll, abort } = behind
    behind = null
    detailAbort?.abort()
    detailAbort = abort
    detailOverlay.replaceChildren(...parts)
    detailOverlay.scrollTop = scroll
  }
  function raiseDetail() {
    detailOverlay.hidden = false
    detailOverlay.scrollTop = 0
    appsPanel.classList.add("has-overlay")
  }
  function showSet(set: AppSet) {
    const signal = newDetail()
    detailOverlay.append(
      ...setDetail(ctx, set, sets.manifestOf, showFromSet, signal),
      detailInfo({ event: set.event }, sets.sightings(set.addr), ctx)
    )
    raiseDetail()
  }
  // An app of the set that's open.
  function showFromSet(event: NostrEvent) {
    const from = {
      parts: [...detailOverlay.childNodes],
      scroll: detailOverlay.scrollTop,
      abort: detailAbort
    }
    detailAbort = null
    showDetail({
      buildCard: () => renderCard(event, ctx, enabledRelays()),
      event,
      nappId: computeNappId(event)
    })
    behind = from
  }
  function showDetail(req: DetailReq) {
    const signal = newDetail()
    const imgs = detailImages(req.event)
    if (imgs) detailOverlay.appendChild(imgs)
    const card = req.buildCard()
    // The list card names unsupported requires in its badge; in detail the
    // requires chips below carry that (red), so the line would be redundant.
    card.querySelector(".apps-unsupported")?.remove()
    card.querySelector(".apps-title")?.classList.replace("ui-heading", "ui-heading-xxl")
    // Requires — lumped in with the action chips, detail view only (too noisy
    // in the list).
    const reqs = req.event ? declaredDomains(req.event) : []
    if (reqs.length) {
      const unsupported = new Set(unsupportedRequires(requiredDomains(req.event!)))
      let chips = card.querySelector<HTMLElement>(".apps-handlers")
      if (!chips) {
        chips = document.createElement("div")
        chips.className = "apps-handlers"
        card.appendChild(chips)
      }
      for (const r of reqs) {
        // Unsupported requirements are flagged red — the launcher can't provide
        // them, so those features won't work.
        chips.appendChild(
          unsupported.has(r)
            ? badge(r, { tone: "danger", class: "apps-handler is-unsupported" })
            : badge(r, { class: "apps-handler" })
        )
      }
    }
    detailOverlay.appendChild(card)
    detailOverlay.appendChild(detailInfo(req, nappRelays.get(req.nappId), ctx, updateRelayCounts))
    // feedback right under files, without the overlay's grid gap between them
    const folds = document.createElement("div")
    const files = detailFiles(req.event, ctx)
    if (files) folds.appendChild(files)
    const feedback =
      req.event && appFeedback(req.event, [...(nappRelays.get(req.nappId)?.keys() || [])], signal)
    if (feedback) folds.appendChild(feedback)
    if (folds.childElementCount) detailOverlay.appendChild(folds)
    // The card lives in the overlay (not the list), so load its icon here too.
    loadCardIcons(detailOverlay, [
      { nappId: req.nappId, evt: req.event, app: ctx.apps.get(req.nappId) }
    ])
    raiseDetail()
  }

  // Both panes are built once and kept in the DOM; switching tabs just toggles
  // visibility (no rebuild) so each list and its inputs persist. The
  // discover pane — and the relay subscription that feeds it — start lazily on
  // the first view of the discover tab, and stay connected thereafter.
  let installedBuilt = false
  let discoverBuilt = false
  let discoveryStarted = false

  function switchTab(tab: string) {
    currentTab = tab
    closeDetail() // leaving a tab dismisses any open detail overlay
    sections.select(tab as "installed" | "discover")
    if (tab === "installed") {
      if (!installedBuilt) {
        renderInstalled()
        installedBuilt = true
      }
      refreshInstalledUpdates() // catch up on updates discovery found while away
    } else if (!discoverBuilt) {
      renderDiscover()
      discoverBuilt = true
      // First view of discover opens the relay connection if the early path
      // didn't already. It stays connected as tabs switch — only unmount closes
      // it.
      ensureDiscovery()
    }
    installedPane.hidden = tab !== "installed"
    discoverPane.hidden = tab !== "discover"
  }

  // Clicking a section — the other one or the one already showing — starts it
  // at the top.
  const scrollTop = (behavior: ScrollBehavior = "auto") => appsPanel.scrollTo({ top: 0, behavior })
  sections.addEventListener("click", e => {
    if ((e.target as Element).closest(".ui-segment")) scrollTop()
  })

  // The type filter over the search and the view toggle, stuck to the top
  // while the rest scrolls. Focusing the search glides back to the top, where
  // the results start.
  function toolbar(searchEl: HTMLInputElement, ...below: HTMLElement[]): HTMLElement {
    searchEl.addEventListener("focus", () => scrollTop("smooth"))
    return sticky(
      el("div", "apps-toolbar", buildTypeSegments(), searchEl, buildViewToggle(), ...below)
    )
  }

  // What the user is here for: "choose a napp to open this", the action and
  // its payload under it, and an × that gives up (the filter lifted, the
  // action dropped).
  function paintActionBar() {
    if (!_actionBarEl) return
    _actionBarEl.hidden = !actionFilter
    if (!actionFilter) return _actionBarEl.replaceChildren()
    const payload = code(actionPayload.replace(/\s+/g, " "), "apps-actionbar-payload")
    payload.title = actionPayload.slice(0, 1000)
    _actionBarEl.replaceChildren(
      el("strong", "apps-actionbar-title", "Choose a napp to open this"),
      button({
        variant: "ghost",
        icon: "close",
        class: "apps-actionbar-clear",
        title: "cancel",
        onClick: () => {
          setActionFilter(null)
          ctx.dropPendingAction?.()
        }
      }),
      el("div", "apps-actionbar-request", badge(actionFilter), payload)
    )
  }

  function setActionFilter(name: string | null, payload = "") {
    actionFilter = name
    actionPayload = payload
    paintActionBar()
    renderList() // the order changes with the filter, not just what's shown
  }

  // How well a manifest handles the filter's action: 0 by name, 1 as the
  // generic `view` a `view:<kind>` falls back to, -1 not at all.
  function actionRank(evt: any): number {
    if (!actionFilter || !evt) return -1
    const declared = actionsOf(evt)
    if (declared.includes(actionFilter)) return 0
    if (actionFilter.startsWith("view:") && declared.includes("view")) return 1
    return -1
  }

  // ─── Installed tab ─────────────────────────────────────────────

  // The card's danger button: asks (when there's a warning to put), then
  // closes the app's windows and erases what the launcher keeps of it. `busy`
  // is the verb while it runs.
  function uninstallButton(app: any, label: string, busy: string, warning?: string): HTMLElement {
    const del = button({ label, variant: "danger" })
    del.addEventListener("click", async () => {
      if (warning) {
        ctx.setStatus?.(`Apps: ${label} requested for ${app.nappId}`)
        if (!window.confirm(warning)) {
          ctx.setStatus?.(`Apps: ${label} cancelled for ${app.nappId}`)
          return
        }
      }
      del.disabled = true
      del.textContent = `${busy}…`
      try {
        ctx.setStatus?.(`Apps: ${busy} ${app.nappId}…`)
        await ctx.uninstall(app.nappId)
        ctx.setStatus?.(`Apps: ${label} finished for ${app.nappId}`)
        // The app is gone, so its detail goes with it.
        if (detailOverlay.contains(del)) closeDetail()
      } catch (err: any) {
        ctx.setStatus?.(`Apps: ${label} failed for ${app.nappId}: ${err?.message || String(err)}`)
        del.disabled = false
        del.textContent = "error"
        del.title = err?.message || String(err)
        setTimeout(() => {
          del.textContent = label
          del.removeAttribute("title")
        }, 3000)
      }
    })
    return del
  }

  // The card's main action, and the rest for its ··· menu.
  function installedButtons(app: any): { buttons: HTMLElement[]; menu: HTMLElement[] } {
    if (app.nappId.startsWith("dev~")) {
      // Its files are the developer's, on disk or at a URL: removing it only
      // drops what the launcher made of them, and a reload drops that anyway —
      // so no asking.
      const menu = [
        button({
          label: "publish",
          variant: "outline",
          onClick: () =>
            ctx.launchSystemNapp("uploader", {
              params: getDevHandle(app.nappId),
              persistent: false
            })
        }),
        uninstallButton(app, "remove", "removing")
      ]
      return { buttons: [], menu }
    }
    if (app.nappId.startsWith("temp~") || app.temporary) {
      // A temporary app (a share link's, or one opened from the input): kept
      // by the launcher; this card becomes the installed app's.
      const keep = button({ label: "keep", variant: "primary" })
      keep.addEventListener("click", async () => {
        keep.disabled = true
        keep.textContent = "keeping…"
        const name = app.petname || app.title || app.nappId
        try {
          ctx.setStatus?.(`Apps: keeping ${name}…`)
          await ctx.install(app.nappId)
          ctx.setStatus?.(`Apps: kept ${name}`)
          renderInstalledList()
        } catch (err: any) {
          ctx.setStatus?.(`Apps: couldn't keep ${name}: ${err?.message || String(err)}`)
          keep.disabled = false
          keep.textContent = "error"
          keep.title = err?.message || String(err)
          setTimeout(() => {
            keep.textContent = "keep"
            keep.removeAttribute("title")
          }, 3000)
        }
      })
      return { buttons: [keep], menu: [] }
    }
    const perms = button({ label: "permissions", variant: "outline" })
    perms.addEventListener("click", () => {
      ctx.editPermissions?.(app.nappId)
    })
    // Present only once the app has registered a NAP-CONFIG schema.
    const cfg = getNappletConfig(app.nappId).schema
      ? button({
          label: "settings",
          variant: "outline",
          onClick: () =>
            void openNappConfigSettings(app.nappId, {
              title: app.petname || app.title || app.nappId
            })
        })
      : null
    const del = uninstallButton(
      app,
      "uninstall",
      "uninstalling",
      `Uninstall ${app.petname || app.title || app.nappId}?\n\nThis closes every open window of this app and erases all of its data — files, settings, permissions, and any storage it created. This cannot be undone.`
    )
    const launch = launchButton(ctx, app.nappId)
    // Local napplet (loaded via /folder): its index.html is stored in the
    // record. The flavor was the user's choice at load time, so tell the
    // uploader explicitly instead of having it re-guess from the html.
    if (app.html) {
      const pub = button({
        label: "publish",
        variant: "outline",
        onClick: () =>
          ctx.launchSystemNapp("uploader", {
            params: {
              napplet: true,
              id: app.nappId.replace(/^napplet~local~/, ""),
              files: [
                {
                  path: "index.html",
                  file: new File([app.html], "index.html", { type: "text/html" })
                }
              ]
            },
            persistent: false
          })
      })
      return { buttons: [launch], menu: cfg ? [pub, cfg, perms, del] : [pub, perms, del] }
    }
    // Local napp (a picked folder, or a dev napp's installLocal): its files
    // live only in its origin, so they're read back out of there to publish.
    if (app.nappId.startsWith("local~")) {
      const pub = button({ label: "publish", variant: "outline" })
      pub.addEventListener("click", async () => {
        pub.disabled = true
        try {
          const files = await readNappFiles(app.nappId)
          ctx.launchSystemNapp("uploader", {
            params: files.map(f => {
              const path = f.path.replace(/^\//, "")
              return {
                path,
                file: new File([f.body], path.split("/").pop()!, { type: f.mime || f.body.type })
              }
            }),
            persistent: false
          })
        } catch (err: any) {
          ctx.setStatus?.(`Apps: couldn't read ${app.nappId}: ${err?.message || String(err)}`)
        } finally {
          pub.disabled = false
        }
      })
      return { buttons: [launch], menu: cfg ? [pub, cfg, perms, del] : [pub, perms, del] }
    }
    // Can't launch; uninstall stays under ···.
    if (app.event && isOldNappletFormat(app.event))
      return { buttons: [oldFormatButton()], menu: cfg ? [cfg, perms, del] : [perms, del] }
    return { buttons: [launch], menu: cfg ? [cfg, perms, del] : [perms, del] }
  }

  // The newest discovered manifest strictly newer than the one we installed, or
  // null. Fed by the shared discovery subscription (started on first discover
  // view), so once discovery has run the installed tab gets update detection
  // for free — no per-app query.
  function latestUpdateFor(app: any): any | null {
    const base = app.event?.created_at
    if (!base) return null // local/dev/temp apps have no manifest → no updates
    const best = manifests.get(app.nappId)
    // The id holds 16 hex of the key: another author's can land on it.
    return best && best.pubkey === app.event.pubkey && best.created_at > base ? best : null
  }

  // Installs the newer manifest `evt` over the installed app.
  function applyUpdate(evt: any) {
    const dTag = evt.tags.find((t: any) => t[0] === "d")?.[1] || ""
    return ctx.update({
      pubkey: evt.pubkey,
      dTag,
      kind: evt.kind,
      relayHints: Array.from(pool.seenOn.get(evt.id) || []).map((r: any) => r.url)
    })
  }

  // An "update" button for an installed app, pointed at the newer manifest `evt`.
  function makeInstalledUpdateBtn(app: any, evt: any): HTMLElement {
    const b = button({ label: "update", variant: "warning" })
    b.addEventListener("click", async () => {
      b.disabled = true
      b.textContent = "updating…"
      try {
        await applyUpdate(evt)
        ctx.setStatus?.(`Apps: updated ${app.petname || app.title || app.nappId}`)
        renderInstalledList()
      } catch (err: any) {
        const m = err?.message || String(err)
        ctx.setStatus?.(`Apps: update failed for ${app.nappId}: ${m}`)
        b.disabled = false
        b.textContent = "error"
        b.title = m
        setTimeout(() => {
          b.textContent = "update"
          b.removeAttribute("title")
        }, 3000)
      }
    })
    return b
  }

  // Signature of the apps-with-updates set (over ALL installed apps, regardless
  // of the search filter) — used to know when the streaming discovery changed it.
  function installedUpdateSig(): string {
    return ctx.apps
      .list()
      .filter(a => latestUpdateFor(a))
      .map(a => a.nappId)
      .sort()
      .join(",")
  }

  // The row under the search: "<N> updates" (a chip, pressed → only those
  // apps show) and "update all". Hidden while nothing has an update.
  function buildUpdatesRow(): HTMLElement {
    _updatesChipEl = chip({
      label: "",
      active: updatesOnly,
      onClick: () => {
        updatesOnly = !updatesOnly
        paintUpdatesRow()
        applyInstalledFilter()
      }
    })
    _updateAllEl = button({ label: "update all", variant: "warning", onClick: updateAll })
    _updatesRowEl = el("div", "apps-updates", _updatesChipEl, _updateAllEl)
    paintUpdatesRow()
    return _updatesRowEl
  }

  function paintUpdatesRow() {
    if (!_updatesRowEl || !_updatesChipEl) return
    const n = installedApps().filter(a => latestUpdateFor(a)).length
    if (!n) updatesOnly = false // nothing left to filter down to
    _updatesRowEl.hidden = !n
    _updatesChipEl.querySelector(".btn-chip-label")!.textContent =
      `${n} ${n === 1 ? "update" : "updates"}`
    _updatesChipEl.classList.toggle("btn-primary", updatesOnly)
    _updatesChipEl.classList.toggle("btn-ghost", !updatesOnly)
  }

  // Updates every app with one, one after the other; a failure is reported
  // and the rest go on. The list repaints as each lands (apps-changed).
  async function updateAll() {
    const b = _updateAllEl
    if (!b) return
    const todo = installedApps()
      .map(a => ({ app: a, evt: latestUpdateFor(a) }))
      .filter(x => x.evt)
    b.disabled = true
    b.textContent = "updating…"
    let failed = 0
    for (const { app, evt } of todo) {
      try {
        await applyUpdate(evt)
      } catch (err: any) {
        failed++
        ctx.setStatus?.(`Apps: update failed for ${app.nappId}: ${err?.message || String(err)}`)
      }
    }
    if (!failed) ctx.setStatus?.(`Apps: updated ${todo.length} napps`)
    b.disabled = false
    b.textContent = "update all"
    renderInstalledList()
  }

  // Re-render the installed tab when discovery changes which apps have updates.
  function refreshInstalledUpdates() {
    if (currentTab !== "installed" || !_installedListEl) return
    if (installedUpdateSig() !== _installedUpdatesSig) renderInstalledList()
  }

  // Rebuilds only the card list, preserving the search input. Called on
  // keystroke and when the installed set changes.
  // Card options for one installed app — reused for both the list and the
  // (rebuilt, non-clickable) card shown at the top of the detail overlay.
  function installedOpts(app: InstalledApp): AppCardOpts {
    const title = app.petname || app.title || app.nappId
    const author = app.event?.pubkey || null
    // Apps without a manifest (no publisher): show a type label + install date
    // in place of author + publish date.
    const temporary = app.nappId.startsWith("temp~") || !!app.temporary
    const authorLabel = author
      ? null
      : app.nappId.startsWith("dev~")
        ? "dev"
        : temporary
          ? "temporary"
          : "local"
    const createdAt = app.event?.created_at || app.installedAt || null
    const search = buildHaystack({
      title: app.title,
      petname: app.petname,
      description: (app.event && manifestDescription(app.event)) || app.description,
      summary: app.event?.tags.find((t: any) => t[0] === "summary")?.[1],
      id: app.nappId,
      pubkey: author,
      categories: app.event?.tags.filter((t: any) => t[0] === "l" && t[1]).map((t: any) => t[1]),
      hashtags: app.event?.tags.filter((t: any) => t[0] === "t" && t[1]).map((t: any) => t[1]),
      actions: app.actions
    })
    const upd = latestUpdateFor(app)
    const { buttons, menu } = installedButtons(app)
    if (upd) buttons.unshift(makeInstalledUpdateBtn(app, upd))
    const description =
      (app.event && manifestDescription(app.event)) ||
      app.event?.tags.find((t: any) => t[0] === "summary")?.[1] ||
      app.description ||
      null
    return {
      nappId: app.nappId,
      title,
      type: classifyInstalled(app),
      temporary,
      description,
      // A manifest's icon that is a URL (a napplet's inline one). One behind a
      // blossom sha, and the icon of an app without a manifest, come from
      // loadCardIcons.
      iconUrl: (app.event && resolveCardIcon(app.event).url) || null,
      authorPubkey: author,
      authorLabel,
      createdAt,
      actions: app.actions,
      unsupported: unsupportedRequires(
        app.event ? requiredDomains(app.event) : (app.requires ?? [])
      ),
      search,
      buttons,
      menu,
      onAuthorClick: author
        ? () => dispatchAction("apps", "profile", author).catch(() => {})
        : undefined
    }
  }

  // List order: most recently installed or updated first, with dev apps pinned
  // above everything — those are the ones being worked on. installedAt is
  // stamped on the first install and updatedAt on each update, so an update
  // lifts the app and nothing else moves. Apps installed before either was
  // stamped fall back to their manifest date, which at least keeps them in a
  // meaningful order.
  function installedApps(): InstalledApp[] {
    const dev = (a: InstalledApp) => (a.nappId.startsWith("dev~") ? 1 : 0)
    const at = (a: InstalledApp) => a.updatedAt || a.installedAt || a.event?.created_at || 0
    return ctx.apps.list().sort((a, b) => dev(b) - dev(a) || at(b) - at(a))
  }

  // The cards are kept and reconciled, never rebuilt as a whole: a card is
  // built for an app new to the list, rebuilt only where the app's record
  // changed (its signature below), dropped when the app is gone, and the list
  // is put in order by moving only what's out of place. So an install, an
  // update landing, or a discovery pass finding one touches the cards it
  // concerns and nothing else — no icons re-fetched, no names re-resolved.
  // Filtering is a visibility toggle (applyInstalledFilter), as on Discover.
  const installedCards = new Map<string, { el: HTMLElement; sig: string }>()
  // The installed set as a whole — membership and versions — for spotting a
  // change worth a pass over the lists.
  // A temp kept is a change too: its card loses the temp look and its keep.
  const installedSetSig = () =>
    installedApps()
      .map(a => `${a.nappId}:${a.event?.id ?? ""}:${a.temporary ? "temp" : ""}`)
      .join(",")
  function installedCardSig(app: InstalledApp): string {
    return [
      app.petname,
      app.title,
      app.icon,
      app.event?.id,
      app.installedAt,
      app.temporary,
      app.actions?.join(","),
      app.requires?.join(","),
      latestUpdateFor(app)?.id
    ].join("\n")
  }

  function renderInstalledList() {
    const listEl = _installedListEl
    if (!listEl) return
    const apps = installedApps()
    _installedSig = installedSetSig()
    const seen = new Set<string>()
    const order: HTMLElement[] = []
    for (const app of apps) {
      seen.add(app.nappId)
      const sig = installedCardSig(app)
      let card = installedCards.get(app.nappId)
      if (!card || card.sig !== sig) {
        const opts = installedOpts(app)
        const el = renderAppCard({
          ...opts,
          onOpen: () =>
            showDetail({
              // Fresh opts so the detail card gets its OWN buttons — reusing
              // `opts` would move the list card's button elements into the
              // overlay (and lose them when it closes).
              buildCard: () => renderAppCard(installedOpts(app)),
              event: app.event || null,
              nappId: app.nappId
            })
        })
        el.dataset.update = latestUpdateFor(app) ? "1" : ""
        if (card) card.el.replaceWith(el)
        card = { el, sig }
        installedCards.set(app.nappId, card)
      }
      order.push(card.el)
    }
    for (const [nappId, card] of installedCards) {
      if (seen.has(nappId)) continue
      card.el.remove()
      installedCards.delete(nappId)
    }
    // In order, moving only what's out of place; the empty-state message, if
    // any, is left behind the cards.
    let cursor = listEl.firstElementChild
    for (const el of order) {
      if (el === cursor) cursor = cursor.nextElementSibling
      else listEl.insertBefore(el, cursor)
    }
    paintUpdatesRow()
    applyInstalledFilter()
    // A card that already has its icon is skipped.
    loadCardIcons(
      listEl,
      apps.map(a => ({ nappId: a.nappId, evt: a.event, app: a }))
    )
    loadAuthorNames(listEl, applyInstalledFilter)
    _installedUpdatesSig = installedUpdateSig()
  }

  // Show/hide installed cards against the current query (no rebuild), plus the
  // empty-state message — the Installed-tab counterpart of applyFilter().
  function applyInstalledFilter() {
    const listEl = _installedListEl
    if (!listEl) return
    const needle = installedFilter.trim().toLowerCase()
    const cards = listEl.querySelectorAll(".apps-card") as NodeListOf<HTMLElement>
    let shown = 0
    for (const card of cards) {
      const typeOk = typeFilter === "all" || card.dataset.type === typeFilter
      const updOk = !updatesOnly || card.dataset.update === "1"
      const match = typeOk && updOk && (!needle || (card.dataset.search || "").includes(needle))
      card.hidden = !match
      if (match) shown++
    }
    const existing = listEl.querySelector(".apps-empty") as HTMLElement | null
    const msg = cards.length === 0 ? "No apps installed yet." : shown === 0 ? "No matches." : null
    if (!msg) {
      existing?.remove()
    } else if (existing) {
      existing.textContent = msg
    } else {
      listEl.appendChild(empty(msg, "apps-empty"))
    }
  }

  // A stand-in temporary app's card for styling work — MOCK_CARD pins it above
  // the list: the temporary look (italic title, the ring) and every element a
  // card shows when its manifest has it — description, author, an unsupported
  // require, date, handlers, the own-app menu — and, opened, the detail's:
  // images, requires, categories, tags, source, files. Nothing behind it: the
  // event is made up (its images and icon inline, so nothing is fetched), the
  // buttons are inert.
  const MOCK_CARD = false
  function mockTemporaryCard(): HTMLElement {
    const nappId = "temp~mock"
    const description = "A temporary app's card, here for its styles — not a real app."
    const pubkey = ctx.account?.getPubkey() || null
    const svg = (body: string) =>
      `data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 9">${body}</svg>`
    const event: NostrEvent = {
      id: "0".repeat(64),
      pubkey: pubkey || "0".repeat(64),
      kind: 35130,
      created_at: Math.floor(Date.now() / 1000),
      content: "",
      sig: "",
      tags: [
        ["d", "mock"],
        ["title", "Mockup"],
        ["description", description],
        ["icon", svg('<circle cx="8" cy="4.5" r="4" fill="%23f97316"/>')],
        ["image", svg('<rect width="16" height="9" fill="%23888"/>')],
        ["image", svg('<rect width="16" height="9" fill="%23bbb"/>')],
        ["action", "note"],
        ["action", "profile"],
        ["requires", "identity"],
        ["requires", "storage"],
        ["requires", "teleport"],
        ["l", "napp.category:tools"],
        ["t", "mock"],
        ["t", "temporary"],
        ["source", "https://url.com/source"],
        ["path", "/index.html", "0".repeat(64), "text/html"],
        ["path", "/icon.svg", "1".repeat(64), "image/svg+xml"]
      ]
    }
    const opts = (): AppCardOpts => ({
      nappId,
      title: "Mockup",
      type: classifyEvent(event.kind),
      temporary: true,
      description,
      iconUrl: resolveCardIcon(event).url,
      authorPubkey: pubkey,
      authorLabel: "temporary", // signed out: the no-manifest label instead
      createdAt: event.created_at,
      actions: actionsOf(event),
      unsupported: unsupportedRequires(requiredDomains(event)),
      search: "",
      buttons: [button({ label: "keep", variant: "primary" })],
      menu: [button({ label: "request delete", variant: "danger" })]
    })
    return renderAppCard({
      ...opts(),
      onOpen: () => showDetail({ buildCard: () => renderAppCard(opts()), event, nappId })
    })
  }

  function renderInstalled() {
    const searchEl = input({ type: "search", class: "apps-search", placeholder: SEARCH_PLACEHOLDER })
    _installedListEl = el("div", "apps-list")
    installedPane.replaceChildren(toolbar(searchEl, buildUpdatesRow()))
    if (MOCK_CARD) installedPane.appendChild(mockTemporaryCard())
    installedPane.appendChild(_installedListEl)
    installedCards.clear() // a new list element — the old cards went with the old one
    searchEl.value = installedFilter
    searchEl.addEventListener("input", () => {
      installedFilter = searchEl.value
      applyInstalledFilter() // toggle visibility; no rebuild
    })
    renderInstalledList()
  }

  // ─── Discover tab ──────────────────────────────────────────────

  let _listEl: HTMLElement | null = null
  // The discover cards, by napp address — kept and reconciled, see renderList.
  const discoverCards = new Map<string, { el: HTMLElement; sig: string }>()
  let _relayListEl: List<string> | null = null
  // The relay panel's <summary> doubles as the status line: a title with the
  // enabled-relay count plus an overline badge with the event count / loading
  // state. Both are updated in place by updateStatus().
  let _relaysTitleEl: HTMLElement | null = null
  let _relaysStatusEl: HTMLElement | null = null

  // Refresh the count badge on every relay row in the editor.
  function updateRelayCounts() {
    if (!_relayListEl) return
    for (const row of _relayListEl.querySelectorAll(
      ".ui-item[data-relay]"
    ) as NodeListOf<HTMLElement>) {
      const count = row.querySelector(".apps-relay-count") as HTMLElement
      count.textContent = relayCountLabel(row.dataset.relay!)
    }
  }

  // "12" when the relay is current, "12 · 3 stale" when it's missing newer
  // versions of some napps.
  function relayCountLabel(url: string): string {
    const { total, stale } = relayCount(url)
    return stale ? `${total} · ${stale} stale` : String(total)
  }

  function emitParams() {
    // Persist under `params` so it round-trips: the host merges this into the
    // session entry, and restore passes session.params back into mount.
    opts.onStateChange?.({ params: { relays: [...relays], disabled: [...disabled], view } })
  }

  // Each author's blossom list, looked up once per mount: the servers a card
  // icon asks after the ones it already knows (loadCardIcons).
  const blossomCache = new Map<string, Promise<string[]>>()
  function authorBlossom(pubkey: string): Promise<string[]> {
    let p = blossomCache.get(pubkey)
    if (!p) {
      p = loadBlossomServers(pubkey)
        .then((r: any) => (r?.items ?? []) as string[])
        .catch(() => [])
      blossomCache.set(pubkey, p)
    }
    return p
  }

  // Load card icons for any list (discover or installed). Each item pairs a
  // card's nappId with its manifest event, for the icon sha and servers, or,
  // for an installed app without one, with the app.
  function loadCardIcons(
    listEl: HTMLElement | null,
    items: Array<{ nappId: string; evt: any; app?: InstalledApp }>
  ) {
    if (!listEl) return
    for (const { nappId, evt, app } of items) {
      // A manifest's icon that is a URL went in with the card. A napplet's is
      // only ever its checked bytes.
      const napplet = !!evt && isNappletKind(evt.kind)
      const sha = evt ? resolveCardIcon(evt).sha : null
      if (!napplet && (evt ? !sha : !app)) continue
      const plate = listEl.querySelector<AppIcon>(
        `.apps-card[data-napp-id="${CSS.escape(nappId)}"] .apps-card-icon`
      )
      if (!plate || plate.dataset.iconLoaded === "1") continue
      plate.dataset.iconLoaded = "1"
      if (napplet) {
        nappletIconSrc(evt).then(src => {
          if (src) plate.img.src = src
        })
        continue
      }
      if (!sha) {
        ownIcon(plate, app!)
        continue
      }
      // The blob can be on the servers the manifest names, the default, or the
      // author's blossom list. The first two are asked at once; the author's
      // list is a relay lookup, its servers queued behind them when it lands.
      const servers = [
        ...new Set(
          [
            ...evt.tags.filter((t: any) => t[0] === "server" && t[1]).map((t: any) => t[1]),
            ...DEFAULT_BLOSSOM_SERVERS
          ].map(normalizeServer)
        )
      ]
      // The picture goes in with the first server. On an error, or no answer
      // in time, the next one is asked; the last is waited on, and with all of
      // them failed the plate stands alone.
      const img = plate.img
      let i = 0
      let wait = 0
      let late = false // the server asked hasn't answered in ICON_WAIT_MS
      let failed = false // it answered with an error
      let listed = false // the author's servers are in the queue
      const ask = () => {
        window.clearTimeout(wait)
        if (i < servers.length) {
          late = failed = false
          img.src = `${servers[i++]}/${sha}`
          wait = window.setTimeout(() => {
            late = true
            if (i < servers.length) ask()
          }, ICON_WAIT_MS)
        } else if (failed && listed) img.remove()
      }
      img.onload = () => {
        window.clearTimeout(wait)
        late = false
      }
      img.onerror = () => {
        failed = true
        ask()
      }
      authorBlossom(evt.pubkey).then(more => {
        for (const s of more.map(normalizeServer)) if (!servers.includes(s)) servers.push(s)
        listed = true
        if (failed || late) ask()
      })
      ask()
    }
  }

  // An installed app without a manifest: a dev napp's icon comes off its
  // picked folder or its dev server. A local or temporary one's files are only
  // in its own origin, which the launcher page can't read, so it shows an icon
  // only when that is a URL.
  function ownIcon(plate: AppIcon, app: InstalledApp) {
    installedIconSources(app)
      .then(([src]) => {
        if (!src) return
        const img = plate.img
        // A folder's file comes as a blob URL made for this card: freed once read.
        const free = () => {
          if (src.startsWith("blob:")) URL.revokeObjectURL(src)
        }
        img.onload = free
        img.onerror = () => {
          free()
          img.remove()
        }
        img.src = src
      })
      .catch(() => {})
  }

  function loadIcons(evts: any[]) {
    loadCardIcons(
      _listEl,
      evts.map((e: any) => ({ nappId: computeNappId(e), evt: e }))
    )
  }

  // All manifests, sorted newest-first. Filtering is applied as card visibility
  // (see applyFilter), not by excluding events here — so every manifest gets a
  // card and the filter can show/hide them without rebuilding.
  function sortedManifests(evts: any[]) {
    return evts
      .filter(e => DISCOVER_KINDS.includes(e.kind))
      .sort((a, b) =>
        actionFilter
          ? actionRank(a) - actionRank(b) || b.created_at - a.created_at
          : b.created_at - a.created_at
      )
  }

  // Add / update / remove the placeholder based on whether there are any cards
  // and whether any are visible under the current filter. Uses :not([hidden])
  // so it short-circuits instead of counting every card.
  function refreshEmptyState(anySet: boolean) {
    if (!_listEl) return
    const hasAnyCard = !!_listEl.querySelector(".apps-card")
    const hasVisible = !!_listEl.querySelector(".apps-card:not([hidden])")
    const existing = _listEl.querySelector(".apps-empty") as HTMLElement | null
    const lookup = pointer && !hasVisible ? lookups.get(pointer.key) : null
    const msg =
      lookup === "looking"
        ? "Looking it up…"
        : lookup === "missing"
          ? "Not found on its relays."
          : lookup === "notapp"
            ? "That event isn't an app."
            : !hasAnyCard
              ? "No napps found."
              : hasVisible || anySet
                ? null
                : actionFilter && !filter.trim()
                  ? `No napp here handles ${actionFilter}.`
                  : "No matches."
    if (!msg) {
      existing?.remove()
      return
    }
    if (existing) {
      existing.textContent = msg
    } else {
      _listEl.appendChild(empty(msg, "apps-empty"))
    }
  }

  // Show/hide existing cards against the current filter AND the enabled-relay
  // set — no rebuild, no refetch. O(N) boolean toggles instead of recreating
  // the DOM per keystroke/toggle.
  function applyFilter() {
    if (!_listEl) return
    const needle = filter.trim().toLowerCase()
    const target = pointerAddr()
    const cards = _listEl.querySelectorAll(".apps-card") as NodeListOf<HTMLElement>
    for (const card of cards) {
      const typeOk = typeFilter === "all" || card.dataset.type === typeFilter
      const searchOk = pointer
        ? card.dataset.addr === target
        : !needle || (card.dataset.search || "").includes(needle)
      const actionOk = !actionFilter || actionRank(manifests.get(card.dataset.addr!)) >= 0
      card.hidden = !typeOk || !searchOk || !actionOk || !seenOnEnabled(card.dataset.addr)
    }
    // Sets are neither a type nor what handles an action.
    const setsOn = typeFilter === "all" && !pointer && !actionFilter
    refreshEmptyState(sets.filter(setsOn ? needle : null))
  }

  // The list is reconciled against `manifests`, never rebuilt: a card is
  // built for a napp new to the list, rebuilt only where what it shows changed
  // (a newer version, installed or not, an update available, ours or not — its
  // signature), dropped when the napp is gone, and the list is put in order,
  // newest first, by moving only what's out of place. Streaming arrivals,
  // installs, relay removals and the installed set changing all come through
  // here and touch only the cards they concern — no icons re-fetched, no names
  // re-resolved. Filtering is a visibility toggle (applyFilter).
  function renderList() {
    if (!_listEl || !_listEl.isConnected) return
    pending = [] // a pass covers everything buffered

    const all = sortedManifests([...manifests.values()])
    const installedEvents = ctx.apps.events?.() ?? []
    const installedById = new Map(installedEvents.map((e: any) => [computeNappId(e), e]))
    const me = ctx.account?.getPubkey()
    const seen = new Set<string>()
    const order: HTMLElement[] = []
    const fresh: any[] = []
    for (const evt of all) {
      const addr = computeNappId(evt)
      seen.add(addr)
      const installed = ctx.isInstalled?.(addr) ?? false
      const mine = installedById.get(addr)
      const sig = [
        evt.id,
        installed,
        !!ctx.apps.get(addr)?.temporary,
        installed && mine && mine.created_at < evt.created_at,
        me === evt.pubkey,
        !!actionFilter
      ].join(" ")
      let card = discoverCards.get(addr)
      if (!card || card.sig !== sig) {
        const el = renderCard(evt, ctx, enabledRelays(), renderList, showDetail, !!actionFilter)
        if (card) card.el.replaceWith(el)
        card = { el, sig }
        discoverCards.set(addr, card)
        fresh.push(evt)
      }
      order.push(card.el)
    }
    for (const [addr, card] of discoverCards) {
      if (seen.has(addr)) continue
      card.el.remove()
      discoverCards.delete(addr)
    }
    // In order, moving only what's out of place; the empty-state message, if
    // any, is left behind the cards (applyFilter sorts it out).
    let cursor = _listEl.firstElementChild
    for (const el of order) {
      if (el === cursor) cursor = cursor.nextElementSibling
      else _listEl.insertBefore(el, cursor)
    }
    loadIcons(fresh)
    loadAuthorNames(_listEl, applyFilter)
    // applyFilter is the one place that decides visibility (type + search +
    // relay). Same synchronous frame, so nothing flashes.
    applyFilter()
  }

  // Streaming arrivals are buffered and folded in once per frame.
  let flushScheduled = false
  function scheduleFlush() {
    if (flushScheduled) return
    flushScheduled = true
    requestAnimationFrame(() => {
      flushScheduled = false
      flushPending() // discover list DOM (no-op until the tab is opened)
      renderSets()
      applyFilter() // a new sighting on an enabled relay may unhide a card
      updateRelayCounts() // per-relay counts in the editor rows
      refreshInstalledUpdates() // installed tab's update badges
    })
  }

  function flushPending() {
    if (!_listEl || pending.length === 0) return
    renderList() // new arrivals get their cards, superseded versions their replacements
  }

  // Their icons come with the list's manifests; the ones that didn't are looked
  // up once every relay has answered.
  function renderSets() {
    if (!_listEl) return
    sets.render()
    loadAuthorNames(sets.el, applyFilter)
    if (enabledRelays().every(r => relayEose.has(r))) sets.find()
  }

  const enabledRelays = () => relays.filter(r => !disabled.has(r))

  // A napp stays visible only while at least one relay it was seen on is
  // enabled. Napps with no sighting record (shouldn't happen) stay visible.
  function seenOnEnabled(addr: string | undefined): boolean {
    if (!addr) return true
    const seen = nappRelays.get(addr)
    if (!seen) return true
    for (const r of seen.keys()) if (!disabled.has(r)) return true
    return false
  }

  // Napps seen on this relay — the count shown on its editor row — plus how
  // many of those the relay serves a stale version of. Derived from nappRelays
  // so re-subscribing after a toggle never double counts the re-sent events.
  function relayCount(url: string): { total: number; stale: number } {
    let total = 0
    let stale = 0
    for (const [addr, seen] of nappRelays) {
      const ts = seen.get(url)
      if (ts === undefined) continue
      total++
      if (ts < (manifests.get(addr)?.created_at || 0)) stale++
    }
    return { total, stale }
  }

  function updateStatus() {
    if (!_relaysTitleEl || !_relaysStatusEl) return
    const active = enabledRelays()
    // Title carries the enabled count ("relays (2/3)" when some are off).
    _relaysTitleEl.textContent =
      active.length < relays.length
        ? `relays (${active.length}/${relays.length})`
        : `relays (${relays.length})`
    if (!active.length) {
      _relaysStatusEl.textContent = relays.length ? "none enabled" : "none configured"
      return
    }
    const loading = active.some(r => subs.has(r) && !relayEose.has(r))
    // Count only napps visible under the enabled set — a disabled relay's
    // napps are hidden, so they shouldn't inflate the total.
    let total = 0
    for (const addr of manifests.keys()) if (seenOnEnabled(addr)) total++
    _relaysStatusEl.textContent = `${total} napp${total === 1 ? "" : "s"}${loading ? " — loading…" : ""}`
  }

  // A manifest seen on `urls`: the sightings recorded, and the event kept when
  // it's the newest version of its address (NIP-01 tie: lowest id). A
  // superseded version still buffered is dropped before its card is ever
  // built; one already rendered is replaced by flushPending.
  function addManifest(event: NostrEvent, urls: string[]) {
    if (!isDiscoverableManifest(event)) return
    const addr = computeNappId(event)
    let seen = nappRelays.get(addr)
    if (!seen) nappRelays.set(addr, (seen = new Map()))
    for (const url of urls) seen.set(url, Math.max(seen.get(url) || 0, event.created_at))
    const cur = manifests.get(addr)
    if (
      !cur ||
      event.created_at > cur.created_at ||
      (event.created_at === cur.created_at && event.id < cur.id)
    ) {
      if (cur) pending = pending.filter(e => e !== cur)
      manifests.set(addr, event)
      pending.push(event)
    }
    // Even for an already-known event the flush matters: the new sighting
    // may unhide its card (applyFilter) and bumps this relay's count.
    scheduleFlush()
    updateStatus()
  }

  // The search text read as a pointer, and its event looked up on relays — the
  // hints, then the author's outbox — unless it already was. What comes back
  // joins the list like any discovered manifest, so a newer version than the
  // discovery relays have replaces theirs.
  function setPointer(text: string) {
    const p = (pointer = parsePointer(text))
    if (!p || lookups.has(p.key)) return
    lookups.set(p.key, "looking")
    fetchPointed(p.filter, p.hints, p.author)
      .then(evt => {
        if (!evt || (p.id ? evt.id !== p.id : computeNappId(evt) !== p.addr)) {
          lookups.set(p.key, "missing")
        } else if (!isDiscoverableManifest(evt)) {
          lookups.set(p.key, "notapp")
        } else {
          lookups.set(p.key, evt)
          addManifest(
            evt,
            Array.from(pool.seenOn.get(evt.id) || []).map((r: any) => r.url)
          )
        }
      })
      .catch(() => lookups.set(p.key, "missing"))
      .finally(() => {
        if (pointer?.key === p.key) applyFilter()
      })
  }

  // The address of the card the pasted pointer names: an nevent's is known
  // once its event is.
  function pointerAddr(): string | null {
    if (!pointer) return null
    const got = lookups.get(pointer.key)
    return typeof got === "object" ? computeNappId(got) : pointer.addr
  }

  // Reopened, backing off, when it ends without closeRelaySub: a failed or
  // dropped connection, or a relay that sends auth-required before its AUTH
  // challenge, which nostr-tools gives up on. Purgatory is cleared first: after
  // one failed connect the pool would skip the relay for minutes, silently,
  // through reloads and rechecks.
  function openRelaySub(url: string, attempt = 0) {
    if (subs.has(url)) return
    relayEose.delete(url)
    delete purgatory.state[normalizeURL(url)]
    let closed = false
    let retry: ReturnType<typeof setTimeout> | undefined
    const sub = pool.subscribeMap(
      [
        { url: normalizeURL(url), filter: { kinds: DISCOVER_KINDS, limit: 400 } },
        { url: normalizeURL(url), filter: { kinds: [CONFIG_KIND], limit: 100 } }
      ],
      {
        label: "napps",
        onevent(event: any) {
          if (event.kind === CONFIG_KIND) {
            sets.add(event, url)
            scheduleFlush()
          } else addManifest(event, [url])
        },
        oneose() {
          relayEose.add(url)
          scheduleFlush()
          updateStatus()
        },
        onclose() {
          if (closed) return
          retry = setTimeout(
            () => {
              subs.delete(url)
              openRelaySub(url, attempt + 1)
            },
            Math.min(2 ** attempt, 300) * 1000
          )
        },
        // Through the policy, not the signer: a relay demanding auth for this
        // read gets the same toast and stored decision as any other challenge.
        onauth: onRelayAuth
      }
    )
    subs.set(url, {
      close() {
        closed = true
        clearTimeout(retry)
        sub.close()
      }
    })
  }

  function closeRelaySub(url: string) {
    try {
      subs.get(url)?.close?.()
    } catch {}
    subs.delete(url)
    relayEose.delete(url)
  }

  // Full restart — initial start and "reset to defaults". Drops the current set
  // and re-queries so the list reflects EXACTLY the enabled relays. Granular
  // changes (add/toggle/delete one relay) don't come through here; they only
  // touch that relay's own subscription.
  function startDiscoverSubscription() {
    for (const url of [...subs.keys()]) closeRelaySub(url)
    manifests.clear()
    nappRelays.clear()
    sets.clear()
    pending = []
    renderList()
    for (const url of enabledRelays()) openRelaySub(url)
    // A pasted pointer's event went with the rest: looked up again.
    lookups.clear()
    setPointer(filter)
    updateStatus()
  }

  // Open the relay subscription at most once. Both the early (installed apps
  // present) and lazy (first discover view) paths funnel through here.
  function ensureDiscovery() {
    if (discoveryStarted) return
    discoveryStarted = true
    startDiscoverSubscription()
  }

  // ── Relay editor (item list) ──
  // Each configured relay is a row: enable checkbox · url · event count ·
  // delete. Changes apply immediately, per relay — no save step, no restart of
  // the other relays' subscriptions.

  function toggleRelay(url: string, on: boolean) {
    if (on) {
      disabled.delete(url)
      if (discoveryStarted) openRelaySub(url)
    } else {
      disabled.add(url)
      closeRelaySub(url)
    }
    _relayListEl
      ?.querySelector(`.ui-item[data-relay="${CSS.escape(url)}"]`)
      ?.classList.toggle("disabled", !on)
    emitParams()
    // Events already collected keep their sighting record while the relay is
    // off — so hiding (and un-hiding on re-enable) is just a filter pass.
    applyFilter()
    updateStatus()
  }

  function removeRelay(url: string) {
    closeRelaySub(url)
    relays = relays.filter(r => r !== url)
    disabled.delete(url)
    // Drop its sightings; napps left with no source relay leave the list.
    for (const [addr, seen] of nappRelays) {
      seen.delete(url)
      if (seen.size === 0) {
        nappRelays.delete(addr)
        manifests.delete(addr)
      }
    }
    pending = pending.filter(e => manifests.get(computeNappId(e)) === e)
    sets.forget(url)
    renderRelayRows()
    emitParams()
    renderList()
    updateStatus()
  }

  // Returns an inline error message, or nothing on success (the addControl
  // contract: no error → the input clears and stays open).
  function addRelay(raw: string): string | void {
    let url = raw.trim()
    if (!url) return
    if (!/^wss?:\/\//.test(url)) url = `wss://${url}`
    if (relays.includes(url)) return "already in list"
    relays.push(url)
    renderRelayRows()
    emitParams()
    if (discoveryStarted) openRelaySub(url)
    updateStatus()
  }

  // The relay list: a row per relay, url · event count (overline) · enable
  // checkbox · remove, with the add control under it.
  function buildRelayList(): List<string> {
    return list<string>({
      class: "apps-relays-list",
      label: url => code(url.replace(/^wss?:\/\//, "")),
      title: url => url,
      controls: (url, row) => {
        const count = overline(relayCountLabel(url), "apps-relay-count")
        count.title = "napps seen on this relay (stale = missing the newest version)"
        row.dataset.relay = url
        row.classList.toggle("disabled", disabled.has(url))
        return [
          count,
          check({
            checked: !disabled.has(url),
            title: "search this relay",
            onChange: on => toggleRelay(url, on)
          }),
          button({ label: "remove", variant: "danger", onClick: () => removeRelay(url) })
        ]
      },
      add: { label: "add a relay", placeholder: "wss://relay.example.com", onAdd: addRelay }
    })
  }

  function renderRelayRows() {
    if (_relayListEl) _relayListEl.items = relays
  }

  function renderDiscover() {
    const searchEl = input({ type: "search", class: "apps-search", placeholder: SEARCH_PLACEHOLDER })
    _listEl = el("div", "apps-list")
    _actionBarEl = el("div", "apps-actionbar")
    paintActionBar()
    discoverPane.replaceChildren(toolbar(searchEl, _actionBarEl), sets.el, _listEl)
    discoverCards.clear()

    // System disclosure whose summary doubles as the status line (relays-napp
    // style): "relays (N)" + an overline badge with event count / loading.
    _relaysTitleEl = document.createElement("span")
    _relaysTitleEl.textContent = "relays"
    _relaysStatusEl = overline("", "apps-relays-status")
    const relaysPanel = details({
      summary: [_relaysTitleEl, _relaysStatusEl],
      class: "apps-relays"
    })
    discoverPane.insertBefore(relaysPanel, sets.el)

    _relayListEl = buildRelayList()
    renderRelayRows()

    const relaysActions = document.createElement("div")
    relaysActions.className = "apps-relays-actions"
    relaysActions.appendChild(
      button({
        label: "reset to defaults",
        variant: "ghost",
        onClick: () => {
          relays = [...DEFAULT_RELAYS]
          disabled.clear()
          renderRelayRows()
          emitParams()
          if (discoveryStarted) startDiscoverSubscription()
        }
      })
    )

    relaysPanel.append(_relayListEl, relaysActions)

    // Re-seed the search box from the persisted filter so switching away to the
    // Installed tab and back keeps the input in sync with the (still-filtered) list.
    searchEl.value = filter
    setPointer(filter)

    searchEl.addEventListener("input", () => {
      // Keep the raw text as typed (casing preserved for re-seeding the input);
      // applyFilter normalizes when comparing. Toggles card visibility instead
      // of rebuilding the list.
      filter = searchEl.value
      setPointer(filter)
      applyFilter()
    })

    // Paint whatever discovery has collected so far; streaming arrivals append
    // via flushPending. On the very first open the subscription starts right
    // after this (see switchTab), so there's nothing to paint yet.
    renderSets()
    renderList()
    updateStatus()
    emitParams()
  }

  // ─── Render ────────────────────────────────────────────────────

  // Build the default (installed) pane now; the discover pane is built on first
  // view. Both are kept thereafter — switchTab only toggles their visibility.
  renderInstalled()
  installedBuilt = true
  // Connect to relays up front only when there's already a relay-installed app
  // worth update-checking — then early update detection justifies the
  // connection. A first-time user with nothing installed (or only local/dev
  // apps) gets no relay connection — and no surprise auth prompt — until they
  // open the discover tab, which starts discovery lazily (see switchTab).
  if (ctx.apps.list().some(a => a.event?.created_at)) ensureDiscovery()
  const unsub = ctx.apps.subscribe(() => {
    // Only when the installed set actually changed (an install, a removal, an
    // update) — an unrelated apps-changed signal (fired on window moves) would
    // otherwise collapse any <details> the user just opened. Both lists are
    // reconciled, whichever tab is showing: the discover cards read the
    // installed / update-available state too.
    const sig = installedSetSig()
    if (sig === _installedSig) return
    if (installedBuilt) renderInstalledList()
    else _installedSig = sig
    renderList()
  })

  return {
    unmount() {
      unsub()
      if (actionFilter) ctx.dropPendingAction?.()
      dropBehind()
      detailAbort?.abort()
      sets.stop()
      for (const url of [...subs.keys()]) closeRelaySub(url)
    },
    // detail: a manifest event (a pasted address's), shown as its card's
    // detail view whichever tab is up. handlers: { action, payload } (the
    // payload as text), discover filtered down to the napps that take it.
    action(name: string, payload: unknown) {
      const req = payload as { action?: unknown; payload?: unknown } | null
      if (name === "handlers" && typeof req?.action === "string" && req.action) {
        switchTab("discover")
        setActionFilter(req.action, typeof req.payload === "string" ? req.payload : "")
        scrollTop()
        return
      }
      if (name !== "detail" || !payload || typeof payload !== "object") return
      const evt = payload as NostrEvent
      showDetail({
        buildCard: () => renderCard(evt, ctx, enabledRelays(), null, showDetail, !!actionFilter),
        event: evt,
        nappId: computeNappId(evt)
      })
    }
  }
}

// An installed app's window, opened as the launcher input would open it.
function launchButton(ctx: SystemCtx, nappId: string): HTMLButtonElement {
  const b = button({ label: "launch", variant: "primary" })
  b.addEventListener("click", async () => {
    const app = ctx.apps.get(nappId)
    b.disabled = true
    b.textContent = "launching…"
    try {
      await ctx.launchNapp(nappId, app?.petname || app?.title)
    } catch (err: any) {
      ctx.setStatus?.(
        `Apps: couldn't launch ${app?.petname || app?.title || nappId}: ${err?.message || String(err)}`
      )
    }
    b.disabled = false
    b.textContent = "launch"
  })
  return b
}

// In place of install/update/launch on a napplet published in the old format.
function oldFormatButton(): HTMLButtonElement {
  return button({
    label: "old format",
    variant: "outline",
    disabled: true,
    title: "Published in the old napplet format. Its author has to republish it."
  })
}

// ─── Discover card rendering ─────────────────────────────────────

function renderCard(
  evt: NostrEvent,
  ctx: SystemCtx,
  relays: string[],
  onChange: any = null,
  onOpenDetail?: (req: DetailReq) => void,
  // Picking a handler for a held action: try and install are one "choose"
  // (a try — the action lands in its window, keep is on the card after).
  choosing = false
) {
  const tag = (k: string) => evt.tags.find((t: any) => t[0] === k)?.[1] || ""
  const dTag = tag("d")
  const nappId = computeNappId(evt)
  const installed = ctx.isInstalled?.(nappId) ?? false
  const installedEvents = ctx.apps.events?.() ?? []
  const installedEvent = installedEvents.find((e: any) => computeNappId(e) === nappId)
  const updateAvailable =
    installed &&
    installedEvent &&
    installedEvent.pubkey === evt.pubkey &&
    installedEvent.created_at < evt.created_at
  // Tried and not kept: the temp look, and keep, as on the installed tab.
  const temporary = !!ctx.apps.get(nappId)?.temporary

  const title = tag("title")
  const { sha: iconSha, url: iconUrl } = resolveCardIcon(evt)

  // Assigned after renderAppCard() returns; menu/buttons close over it.
  let card: HTMLElement

  const currentUser = ctx.account?.getPubkey()
  const isOwn = currentUser && evt.pubkey === currentUser
  // Own app: request delete, under ···.
  const menu: HTMLElement[] = []
  if (isOwn) {
    const delBtn = button({ label: "request delete", variant: "danger" })
    delBtn.addEventListener("click", async () => {
      ctx.setStatus?.("Requesting deletion of app event…")
      try {
        const signer = currentSigner()
        if (!signer) throw new Error("No signer")
        const signed = await signer.signEvent({
          kind: 5,
          created_at: Math.floor(Date.now() / 1000),
          tags: [
            ["k", String(evt.kind)],
            ["e", evt.id]
          ],
          content: ""
        })
        const outcomes = await publishOutcomes(
          relays,
          pool.publish(relays, signed, { onauth: onRelayAuth })
        )
        const ok = outcomes.filter(o => o.ok).length
        const missing = outcomes.filter(o => !o.ok).map(o => o.relay.replace(/^wss?:\/\//, ""))
        ctx.setStatus?.(
          missing.length
            ? `Deletion event sent to ${ok}/${relays.length} relays — missing: ${missing.join(", ")}`
            : `Deletion event sent to all ${relays.length} relays`
        )
      } catch (err: any) {
        ctx.setStatus?.(`Deletion failed — ${err.message}`)
      }
    })
    menu.push(delBtn)
  }

  // The temp look from the moment try is clicked: the window and the
  // permission screen take a while. The card rendered once the try settles
  // shows how it went.
  const markTemp = (on: boolean) => {
    card.classList.toggle("temp", on)
    const r = card.querySelector(":scope > .ui-ring")
    if (on && !r) card.appendChild(ring("temporary"))
    if (!on) r?.remove()
  }

  const performAction = async (btn: HTMLButtonElement, action: string, label: string) => {
    btn.disabled = true
    btn.textContent =
      action === "update" ? "updating…" : action === "keep" ? "keeping…" : "launching…"
    if (action === "try") markTemp(true)
    try {
      // Relay hints: where the event was actually seen, falling back to the
      // enabled discover relays (subscribeMany doesn't always populate seenOn,
      // and the author's advertised relays may not hold the manifest).
      const seenRelays = Array.from(pool.seenOn.get(evt.id) || []).map(r => r.url)
      const relayHints = [...new Set([...seenRelays, ...relays])]
      if (action === "update") {
        await ctx.update({
          pubkey: evt.pubkey,
          dTag: dTag,
          kind: evt.kind,
          relayHints
        })
        // NOTE: an "uninstall" action used to live here, calling ctx.uninstall(nappId)
        // with no confirm. It was never wired to any button (makeActionBtn is only
        // ever called with "update"/"install"), so it's commented out to avoid an
        // unconfirmed wipe path. The confirmed Installed-tab `uninstall` button is the
        // sole entry point for wiping an app.
        // } else if (action === "uninstall") {
        //   await ctx.uninstall(nappId)
      } else if (action === "install" || action === "try") {
        const raw = naddrEncode({
          pubkey: evt.pubkey,
          kind: evt.kind, // 35130 napp → install(); 35129 napplet → installNapplet()
          identifier: dTag,
          relays: relayHints
        })
        // Install opens where its screen said — a space of the user's pick, or
        // not at all. Try opens a temp in the current space, as a pasted
        // address used to.
        if (action === "try") await ctx.tryApp!(raw)
        else await ctx.install(raw)
      } else if (action === "keep") {
        // a temp's id: install keeps it
        await ctx.install(nappId)
      }
      if (onChange) {
        onChange()
      } else {
        const replacement = renderCard(evt, ctx, relays, null, onOpenDetail, choosing)
        card.replaceWith(replacement)
      }
    } catch (err) {
      if (action === "try") markTemp(false)
      const message = (err as any)?.message || String(err)
      console.error(err)
      // Surface the failure in /logs, not just the console — an install that
      // can't fetch its files should leave a timestamped trail.
      ctx.setStatus?.(`${action} failed for ${title || dTag || nappId} — ${message}`)
      btn.title = message
      btn.textContent = "error"
      btn.disabled = false
      setTimeout(() => {
        btn.textContent = label
        btn.removeAttribute("title")
      }, 3000)
    }
  }

  const makeActionBtn = (action: string, variant: ButtonVariant, label = action) => {
    const b = button({ label, variant })
    b.addEventListener("click", () => performAction(b, action, label))
    return b
  }

  const buttons: HTMLElement[] = []
  if (isOldNappletFormat(evt)) buttons.push(oldFormatButton())
  else if (temporary) buttons.push(makeActionBtn("keep", "primary"))
  else {
    if (updateAvailable) buttons.push(makeActionBtn("update", "warning"))
    if (installed) buttons.push(launchButton(ctx, nappId))
    else if (choosing && ctx.tryApp) buttons.push(makeActionBtn("try", "primary", "choose"))
    else {
      // try: a temp run first, as a pasted address or a share link gives
      if (ctx.tryApp) buttons.push(makeActionBtn("try", "outline"))
      buttons.push(makeActionBtn("install", "primary"))
    }
  }

  card = renderAppCard({
    nappId,
    title: title || `(${dTag})`,
    type: classifyEvent(evt.kind),
    temporary,
    description: manifestDescription(evt) || tag("summary"),
    iconUrl: iconSha ? null : iconUrl,
    authorPubkey: evt.pubkey,
    createdAt: evt.created_at,
    actions: actionsOf(evt),
    unsupported: unsupportedRequires(requiredDomains(evt)),
    search: searchHaystack(evt),
    buttons,
    menu,
    onAuthorClick: () => {
      dispatchAction("apps", "profile", evt.pubkey).catch(() => {})
    },
    // Only clickable when a detail handler is supplied (the list). The card the
    // detail rebuilds for its own header passes none, so it isn't re-clickable.
    onOpen: onOpenDetail
      ? () =>
          onOpenDetail({
            buildCard: () => renderCard(evt, ctx, relays, null, undefined, choosing),
            event: evt,
            nappId
          })
      : undefined
  })

  // Ties the card back to its napp address so applyFilter can hide it when
  // every relay it was seen on is disabled, and so a newer version's card
  // replaces this one instead of stacking next to it.
  card.dataset.addr = nappId

  return card
}

// A pasted nevent, naddr or nsite hostname: what to ask relays for and where,
// and the card it names — by address, or for an nevent by id until its event
// says which address that is.
type Pointer = {
  key: string
  filter: Filter
  hints: string[]
  author?: string
  addr: string | null
  id?: string
}

function parsePointer(text: string): Pointer | null {
  const s = text.trim().replace(/^nostr:/i, "")
  if (/^nevent1/i.test(s)) {
    try {
      const d = decode(s.toLowerCase())
      if (d.type !== "nevent") return null
      const { id, relays = [], author, kind } = d.data
      if (kind !== undefined && !DISCOVER_KINDS.includes(kind)) return null
      return { key: id, filter: { ids: [id] }, hints: relays, author, addr: null, id }
    } catch {
      return null
    }
  }
  let t: ReturnType<typeof resolveInput>
  try {
    t = resolveInput(s)
  } catch {
    return null
  }
  const kind = t.kind ?? NSITE_NAMED_KIND
  return {
    key: `${kind}:${t.pubkey}:${t.dTag}`,
    filter: { kinds: [kind], authors: [t.pubkey], "#d": [t.dTag] },
    hints: t.relayHints,
    author: t.pubkey,
    addr: computeNappId({ pubkey: t.pubkey, kind, tags: [["d", t.dTag]] })
  }
}

function computeNappId(evt: any) {
  const dTag = evt.tags.find((t: any) => t[0] === "d")?.[1]
  const base = `${evt.pubkey.slice(0, 16)}~${dTag || ""}`
  // Match persistence.computeNappId: napplets (5129/15129/35129) get their own
  // namespace so a napplet and an nsite under the same d tag don't collide.
  if (evt.kind === 5129 || evt.kind === 15129 || evt.kind === 35129) return `napplet~${base}`
  return base
}

// ─── helpers ─────────────────────────────────────────────────────

function sanitizeRelays(relays: string[]): string[] {
  if (!Array.isArray(relays)) return []
  return [...new Set(relays.map(s => (typeof s === "string" ? s.trim() : "")).filter(Boolean))]
}

// The lowercased text a card is searched against. Stored on each card as
// data-search so filtering can be done by toggling visibility instead of
// rebuilding.
// One placeholder + one field set for both tabs so search behaves identically.
const SEARCH_PLACEHOLDER = "Search name, author, description, id…"

// Lowercased search text shared by both tabs. `pubkey` is folded in as hex AND
// npub; the author's display name is mixed in lazily (see loadAuthorNames) via
// authorNameCache so apps are findable by author, not just key.
const authorNameCache = new Map<string, string>()
// The ones being looked up, each with the lists it goes in and how they filter.
const authorNamesInFlight = new Map<string, Map<HTMLElement, () => void>>()

function buildHaystack(o: {
  id: string | null
  pubkey: string | null
  actions: string[]
  title?: string | null
  petname?: string | null
  description?: string | null
  summary?: string | null
  categories?: string[]
  hashtags?: string[]
}): string {
  let npub: string | null = null
  if (o.pubkey) {
    try {
      npub = npubEncode(o.pubkey)
    } catch {}
  }
  return [
    o.title,
    o.petname,
    o.description,
    o.summary,
    o.id,
    o.pubkey,
    npub,
    o.pubkey ? authorNameCache.get(o.pubkey) : null,
    ...(o.categories || []),
    ...(o.hashtags || []),
    ...(o.actions || [])
  ]
    .filter(Boolean)
    .join("\n")
    .toLowerCase()
}

function searchHaystack(evt: NostrEvent): string {
  const tag = (k: string) => evt.tags.find((t: any) => t[0] === k)?.[1] || null
  return buildHaystack({
    title: tag("title"),
    summary: tag("summary"),
    description: manifestDescription(evt),
    id: tag("d") || "",
    pubkey: evt.pubkey,
    categories: evt.tags.filter((t: any) => t[0] === "l" && t[1]).map((t: any) => t[1]),
    hashtags: evt.tags.filter((t: any) => t[0] === "t" && t[1]).map((t: any) => t[1]),
    actions: actionsOf(evt)
  })
}

// Action/handler names a manifest declares.
function actionsOf(evt: NostrEvent): string[] {
  return evt.tags.filter((t: any) => t[0] === "action" && t[1]).map((t: any) => t[1])
}

function appendSearch(card: HTMLElement, text: string) {
  const cur = card.dataset.search || ""
  if (!text || cur.includes(text)) return
  card.dataset.search = `${cur}\n${text}`
}

// Resolve author display names for the cards (or sets) in `listEl` and fold them into each
// card's data-search, then re-apply the active filter so a name typed before it
// loaded still matches. Cached across renders; fresh cards already carry the name
// via buildHaystack, so this only fills in cards built before the name arrived.
function loadAuthorNames(listEl: HTMLElement | null, refilter: () => void) {
  if (!listEl) return
  const pubkeys = new Set<string>()
  for (const card of listEl.querySelectorAll(
    ":scope > [data-author]"
  ) as NodeListOf<HTMLElement>) {
    pubkeys.add(card.dataset.author!)
  }
  const cardsFor = (pk: string, list = listEl) =>
    list.querySelectorAll(
      `:scope > [data-author="${CSS.escape(pk)}"]`
    ) as NodeListOf<HTMLElement>
  for (const pk of pubkeys) {
    const cached = authorNameCache.get(pk)
    if (cached) {
      for (const c of cardsFor(pk)) appendSearch(c, cached)
      continue
    }
    if (cached === "") continue // known-empty
    const loading = authorNamesInFlight.get(pk)
    if (loading) {
      loading.set(listEl, refilter)
      continue
    }
    const lists = new Map([[listEl, refilter]])
    authorNamesInFlight.set(pk, lists)
    loadNostrUser(pk)
      .then(u => {
        authorNamesInFlight.delete(pk)
        authors.set(pk, u) // the cards' authors show it at once
        const name = [u.metadata?.name, u.metadata?.display_name, u.metadata?.nip05, u.shortName]
          .filter(Boolean)
          .join(" ")
          .toLowerCase()
        authorNameCache.set(pk, name)
        if (!name) return
        for (const [list, again] of lists) {
          for (const c of cardsFor(pk, list)) appendSearch(c, name)
          again()
        }
      })
      .catch(() => authorNamesInFlight.delete(pk))
  }
}

// ─── app-info detail (shown in the overlay over the list) ──────────
// Built from the clicked app: a rebuilt list-item card (with live actions),
// preceded by any images and followed by the remaining info + a files <details>.

interface DetailReq {
  buildCard: () => HTMLElement
  event: any | null
  nappId: string
}

// Images section (manifest `image` tags); null when there are none.
function detailImages(event: any | null): HTMLElement | null {
  const images = (event?.tags || [])
    .filter((t: any) => t[0] === "image" && t[1])
    .map((t: any) => t[1])
  if (!images.length) return null
  const gallery = document.createElement("div")
  gallery.className = "apps-detail-images"
  for (const src of images) {
    const img = document.createElement("img")
    img.className = "apps-detail-image"
    img.alt = ""
    img.loading = "lazy"
    img.src = src
    img.addEventListener("error", () => img.remove()) // drop dead links silently
    gallery.appendChild(img)
  }
  return gallery
}

// Remaining info section: id, naddr, relays-seen-on, categories/hashtags, source.
// Everything here is derived from the manifest event (the same event whether the
// app was opened from Discover or Installed), so both tabs show identical info.
// `id` is the only field without an event; the rest only render when present. An
// app set's (app-sets.ts) has no id.
// `sightings` (relay → newest created_at discovery saw there) marks relays
// serving a stale version; without it the pool's record of this event is used.
// Own napps with stale relays get a re-publish button; `onRepublished` lets
// the relay editor refresh its stale badges afterwards.
function detailInfo(
  req: { event: any | null; nappId?: string },
  sightings?: Map<string, number>,
  ctx?: SystemCtx,
  onRepublished?: () => void
): HTMLElement {
  const section = document.createElement("div")
  section.className = "apps-detail-info"

  // released date + id as one block (no gap between them), value-only.
  const idBlock = document.createElement("div")
  idBlock.className = "apps-detail-idblock"
  if (req.event?.created_at) {
    idBlock.appendChild(
      detailField("released", code(new Date(req.event.created_at * 1000).toLocaleDateString()))
    )
  }
  if (req.nappId) idBlock.appendChild(detailField("id", code(req.nappId)))
  section.appendChild(idBlock)

  const dflt = req.nappId && ctx?.apps.get(req.nappId)?.defaultAction
  if (ctx && dflt) {
    const value = el("span", "", badge(dflt.name))
    if (dflt.payload) value.append(" ", code(dflt.payload))
    const field = detailField("opens-with", value, "opens with")
    field.appendChild(
      button({
        label: "clear",
        variant: "outline",
        onClick: () => {
          ctx.apps.setDefaultAction(req.nappId!, null)
          field.remove()
        }
      })
    )
    section.appendChild(field)
  }

  const event = req.event
  if (event) {
    // Relays the event was seen on (from the shared pool) — empty for a purely
    // local install that was never discovered. Also feeds the naddr relay hints.
    const seenOn = Array.from(pool.seenOn.get(event.id) || []).map((r: any) => r.url)

    // Action buttons (not raw values): copy the naddr, route the raw event to a
    // viewer through the action handler, and open the source.
    const btns = document.createElement("div")
    btns.className = "apps-detail-btns"

    const dTag = event.tags.find((t: any) => t[0] === "d")?.[1]
    if (dTag) {
      const naddr = naddrEncode({
        pubkey: event.pubkey,
        kind: event.kind,
        identifier: dTag,
        relays: seenOn
      })
      const copyBtn = button({
        label: "copy naddr",
        variant: "outline",
        class: "apps-detail-naddr"
      })
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(naddr)
          copyBtn.textContent = "copied!"
          setTimeout(() => (copyBtn.textContent = "copy naddr"), 1500)
        } catch {}
      })
      btns.appendChild(copyBtn)
      btns.appendChild(
        button({
          label: "view event",
          variant: "outline",
          class: "apps-detail-view-event",
          onClick: () => dispatchAction("apps", `view:${event.kind}`, event).catch(() => {})
        })
      )
    }

    // a web page only: the tag is the publisher's, whatever they wrote
    const source = event.tags.find((t: any) => t[0] === "source")?.[1]
    if (source && /^https?:\/\//i.test(source)) {
      btns.appendChild(
        button({
          label: "view source",
          variant: "outline",
          class: "apps-detail-view-source",
          onClick: () => window.open(source, "_blank", "noopener,noreferrer")
        })
      )
    }

    if (btns.childElementCount) section.appendChild(btns)

    // seen-on relays — a labelled <ul>, not chips. Stale = the relay's newest
    // sighting predates this manifest, so it's missing the latest version.
    const relayRows: { url: string; stale: boolean }[] = sightings?.size
      ? [...sightings].map(([url, ts]) => ({ url, stale: ts < event.created_at }))
      : seenOn.map((url: string) => ({ url, stale: false }))
    if (relayRows.length) {
      const row = document.createElement("div")
      row.className = "apps-detail-relays"
      const label = document.createElement("span")
      label.className = "apps-detail-label"
      label.textContent = "seen on:"
      const list = document.createElement("ul")
      const setLi = (li: HTMLElement, url: string, stale: boolean) => {
        li.textContent = url.replace(/^wss?:\/\//, "") + (stale ? " — stale" : "")
        li.title = stale ? `${url} — serving an older version` : url
        li.classList.toggle("is-stale", stale)
      }
      const lis = new Map<string, HTMLElement>()
      for (const r of relayRows) {
        const li = document.createElement("li")
        setLi(li, r.url, r.stale)
        lis.set(r.url, li)
        list.appendChild(li)
      }
      row.append(label, list)
      section.appendChild(row)

      // Re-publish the manifest to the relays that fell behind — own napps
      // only. The event is already signed, so this is a plain re-broadcast;
      // successful relays lose their stale marker and the shared sightings
      // map is corrected so the relay editor agrees.
      let staleRelays = relayRows.filter(r => r.stale).map(r => r.url)
      if (staleRelays.length && ctx?.account?.getPubkey() === event.pubkey) {
        const btnLabel = (n: number) => `re-publish to ${n} stale relay${n === 1 ? "" : "s"}`
        const b = button({
          label: btnLabel(staleRelays.length),
          variant: "warning",
          class: "apps-detail-republish"
        })
        b.addEventListener("click", async () => {
          b.disabled = true
          b.textContent = "publishing…"
          const outcomes = await publishOutcomes(
            staleRelays,
            pool.publish(staleRelays, event, { onauth: onRelayAuth })
          )
          for (const o of outcomes) {
            if (!o.ok) continue
            sightings?.set(o.relay, event.created_at)
            const li = lis.get(o.relay)
            if (li) setLi(li, o.relay, false)
          }
          onRepublished?.()
          staleRelays = outcomes.filter(o => !o.ok).map(o => o.relay)
          if (staleRelays.length) {
            ctx?.setStatus?.(
              `Re-published, still missing: ${staleRelays.map(r => r.replace(/^wss?:\/\//, "")).join(", ")}`
            )
            b.disabled = false
            b.textContent = btnLabel(staleRelays.length)
          } else {
            ctx?.setStatus?.(
              `Re-published to ${outcomes.length} relay${outcomes.length === 1 ? "" : "s"}`
            )
            b.remove()
          }
        })
        section.appendChild(b)
      }
    }

    const cats: string[] = event.tags.filter((t: any) => t[0] === "l" && t[1]).map((t: any) => t[1])
    if (cats.length) {
      section.appendChild(
        chipGroup(
          "categories",
          cats.map(c => badge(formatCategory(c), { title: c, class: "apps-chip" }))
        )
      )
    }

    const hashtags: string[] = event.tags
      .filter((t: any) => t[0] === "t" && t[1])
      .map((t: any) => t[1])
    if (hashtags.length) {
      section.appendChild(
        chipGroup(
          "tags",
          hashtags.map(t => detailChip("apps-chip-tag", `#${t}`))
        )
      )
    }
  }
  return section
}

// The files a manifest names: its path tags, or a napplet's one html (its x).
function manifestFiles(event: any | null): { path: string; sha: string }[] {
  if (!event) return []
  if (isNappletKind(event.kind)) {
    const sha = event.tags.find((t: any) => t[0] === "x" && t[1])?.[1]
    return sha ? [{ path: "/index.html", sha }] : []
  }
  return event.tags
    .filter((t: any) => t[0] === "path" && t[1] && t[2])
    .map((t: any) => ({ path: t[1], sha: t[2] }))
}

// Files <details> whose list is fetched (blossom round-trip) only on first
// expand; null when the manifest names no files.
function detailFiles(event: any | null, ctx?: SystemCtx): HTMLElement | null {
  const files = manifestFiles(event)
  if (!files.length) return null
  const block = details({ summary: `files (${files.length})` })
  const list = document.createElement("ul")
  list.className = "apps-detail-files"
  block.appendChild(list)
  let loaded = false
  block.addEventListener("toggle", () => {
    if (!block.open || loaded) return
    loaded = true
    renderFiles(event, files, list, ctx)
  })
  return block
}

async function renderFiles(
  evt: any,
  files: { path: string; sha: string }[],
  list: HTMLElement,
  ctx?: SystemCtx
) {
  // Where fetching looks: ours first, then the author's and the manifest's,
  // then the ones added here.
  const servers = (
    await blobServers(evt, evt.pubkey).catch(() => [...DEFAULT_BLOSSOM_SERVERS])
  ).map(normalizeServer)
  const added = new Set(addedServers(evt).map(normalizeServer))
  for (const s of added) if (!servers.includes(s)) servers.push(s)
  const host = (u: string) => {
    try {
      return new URL(u).host
    } catch {
      return u
    }
  }
  const link = (url: string, sha: string) => {
    const a = document.createElement("a")
    a.href = `${url}/${sha}`
    a.target = "_blank"
    a.rel = "noopener noreferrer"
    a.textContent = host(url)
    a.dataset.server = url
    return a
  }

  // What each server said about each blob: has it, or answered it hasn't. A
  // server that didn't answer is in neither.
  const lisBySha = new Map<string, HTMLElement[]>()
  const have = new Map<string, Set<string>>()
  const gone = new Map<string, Set<string>>()
  const asked = new Map<string, number>()
  const lost = (sha: string) => asked.get(sha) === servers.length && !have.get(sha)!.size
  // A server that says it hasn't got a file shows red in the file's links; a
  // file no server has handed over shows its path red, and a line on top
  // offers a custom server.
  const paint = (sha: string) => {
    for (const li of lisBySha.get(sha) || []) {
      li.classList.toggle("apps-file-lost", lost(sha))
      for (const a of li.querySelectorAll<HTMLAnchorElement>("a[data-server]"))
        a.classList.toggle("apps-file-gone", gone.get(sha)!.has(a.dataset.server!))
    }
    if (lost(sha) && !checkOn.isConnected) list.before(checkOn)
  }

  // "some files are missing, try a custom server", the server a toggle for an
  // input under the line. A server that has any of the lost files is kept for
  // this napp: fetching asks it after the others.
  const inp = input({
    placeholder: "https://blossom.example.com",
    class: "ui-add-input",
    spellcheck: false
  })
  inp.setAttribute("autocomplete", "off")
  inp.setAttribute("autocapitalize", "off")
  const go = button({ label: "check", variant: "outline", type: "submit" })
  const error = el("div", "ui-add-error")
  const form = el("form", "ui-add-form", inp, go)
  const add = el("div", "ui-add", form, error)
  const toggle = button({
    label: "a custom server",
    variant: "link",
    onClick: () => {
      if (add.isConnected) add.remove()
      else checkOn.append(add)
      toggle.setAttribute("aria-expanded", String(add.isConnected))
      if (add.isConnected) inp.focus()
    }
  })
  const checkOn = el(
    "div",
    "apps-detail-check",
    el("p", "apps-detail-check-line", "some files are missing, try ", toggle)
  )
  inp.addEventListener("input", () => (error.textContent = ""))
  form.addEventListener("submit", async e => {
    e.preventDefault()
    if (go.disabled) return
    go.disabled = true
    try {
      error.textContent = (await check(inp.value)) ?? ""
    } finally {
      go.disabled = false
    }
    if (!error.textContent) inp.value = ""
  })
  async function check(value: string): Promise<string | undefined> {
    let server: string
    try {
      server = new URL(normalizeServer(value.trim())).origin
    } catch {
      return "this url is not valid"
    }
    if (servers.includes(server)) return "server already checked"
    const shas = [...lisBySha.keys()]
    const answers = await Promise.all(shas.map(sha => hasBytes(server, sha)))
    if (answers.every(r => r === null)) return "server did not respond"
    if (!shas.some((sha, i) => answers[i] && lost(sha)))
      return "no missing files were found on this server"
    addServer(evt, server)
    added.add(server)
    servers.push(server)
    shas.forEach((sha, i) => {
      if (answers[i]) have.get(sha)!.add(server)
      asked.set(sha, asked.get(sha)! + 1)
      for (const li of lisBySha.get(sha) || [])
        li.querySelector(".apps-detail-files-links")?.append(link(server, sha))
      paint(sha)
    })
    if (!shas.some(lost)) checkOn.remove()
  }

  for (const { path, sha } of files) {
    const li = document.createElement("li")
    li.appendChild(code(path))

    // The per-file links are folded behind a "links" button: clicking it builds
    // the blossom links for this file and swaps itself out for them.
    const linksBtn = button({
      label: "links",
      variant: "link",
      class: "apps-detail-files-links-btn"
    })
    linksBtn.addEventListener("click", () => {
      const span = document.createElement("span")
      span.className = "apps-detail-files-links"
      for (const url of servers) span.appendChild(link(url, sha))
      linksBtn.replaceWith(span)
      paint(sha)
    })
    li.appendChild(linksBtn)
    list.appendChild(li)
    lisBySha.set(sha, [...(lisBySha.get(sha) || []), li])
    have.set(sha, new Set())
    gone.set(sha, new Set())
    asked.set(sha, 0)
  }

  if (!servers.length) return

  // Availability probe (heal's ranged GET) — a links list that doesn't say
  // who actually has the bytes is how blobs quietly rot. Painted as each answer
  // lands. A server that doesn't answer once isn't asked the rest: each would
  // only wait out the same timeout.
  const shas = [...lisBySha.keys()]
  await Promise.allSettled(
    servers.map(async server => {
      let answering = true
      for (const sha of shas) {
        const r = answering ? await hasBytes(server, sha) : null
        if (r) have.get(sha)!.add(server)
        else if (r === false) {
          // an added server isn't the napp's: not missing anything, not re-seeded
          if (!added.has(server)) gone.get(sha)!.add(server)
        } else answering = false
        asked.set(sha, asked.get(sha)! + 1)
        paint(sha)
      }
    })
  )

  // Blobs a server answered it hasn't got, while another has them: re-seedable.
  const seedable = () => {
    let n = 0
    for (const [sha, got] of have) if (got.size) n += gone.get(sha)!.size
    return n
  }

  // Re-seed: fetch each such blob from a server that has it (hash checked) and
  // upload it where it's gone. Own napps only. The user's signer auths the
  // uploads — this is an explicit click, unlike heal's background throwaway
  // key, and allowlisting servers should accept it.
  let toSeed = seedable()
  if (!toSeed || ctx?.account?.getPubkey() !== evt.pubkey) return
  const btnLabel = (n: number) => `re-seed ${n} missing blob${n === 1 ? "" : "s"}`
  const b = button({ label: btnLabel(toSeed), variant: "warning", class: "apps-detail-reseed" })
  b.addEventListener("click", async () => {
    const signer = currentSigner()
    if (!signer) {
      ctx?.setStatus?.("Re-seed needs a signer connected")
      return
    }
    b.disabled = true
    b.textContent = "re-seeding…"
    let failed = 0
    for (const [sha, got] of have) {
      const missingOn = [...gone.get(sha)!]
      if (!got.size || !missingOn.length) continue
      let blob: Blob
      const src = [...got][0]
      try {
        const res = await fetch(`${src}/${sha}`, { signal: AbortSignal.timeout(30000) })
        if (!res.ok) throw new Error(String(res.status))
        const buf = await res.arrayBuffer()
        const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))]
          .map(x => x.toString(16).padStart(2, "0"))
          .join("")
        if (digest !== sha) throw new Error("bytes don't match hash")
        blob = new Blob([buf], { type: res.headers.get("content-type") || "" })
      } catch {
        failed += missingOn.length
        continue
      }
      await Promise.allSettled(
        missingOn.map(async server => {
          try {
            await new BlossomClient(server, signer as any).uploadBlob(blob, blob.type || undefined)
            got.add(server)
            gone.get(sha)!.delete(server)
          } catch {
            failed++
          }
        })
      )
      paint(sha)
    }
    toSeed = seedable()
    if (failed) {
      ctx?.setStatus?.(`Re-seed: ${failed} upload${failed === 1 ? "" : "s"} refused`)
      b.disabled = false
      b.textContent = btnLabel(toSeed)
    } else {
      ctx?.setStatus?.("Re-seeded all missing blobs")
      b.remove()
    }
  })
  list.after(b)
}

// A row of chips, addressable via .apps-detail-<key> (keeps .apps-chips for the
// shared chip layout).
function chipGroup(key: string, chips: HTMLElement[]): HTMLElement {
  const group = document.createElement("div")
  group.className = `apps-detail-${key} apps-chips`
  for (const c of chips) group.appendChild(c)
  return group
}

function detailChip(variant: string, text: string, title?: string): HTMLElement {
  const el = document.createElement("span")
  el.className = `apps-chip ${variant}`
  el.textContent = text
  if (title) el.title = title
  return el
}

function formatCategory(label: string) {
  const m = /^napp\.([^:]+):(.+)$/.exec(label)
  if (!m) return label
  return `${m[2]} · ${m[1]}`
}
