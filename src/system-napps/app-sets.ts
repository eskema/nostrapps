// The app sets on Discover's relays (kind 35133): a row of cards over the list
// that scrolls sideways, newest first. A card opens to what the set holds, with
// apply. The relays, the search and the overlay are apps.ts's.
import type { NostrEvent } from "@nostr/tools"

import { applyAsked } from "../apply-dialog.js"
import { parseConfiguration, type ConfigApp, type Configuration } from "../configuration.js"
import { findManifests, nappIdOf } from "../configuration-state.js"
import { dispatchAction } from "../handlers.js"
import { iconOf } from "../permissions.js"
import * as persist from "../persistence.js"
import type { SystemCtx } from "../types.js"
import { contentsOf, count, foundApp, setBanner } from "./config-contents.js"
import { appIcon, author, badge, button, el } from "./ui.js"

// Its icons, on the card.
const ICONS = 5

export interface AppSet {
  addr: string
  event: NostrEvent
  config: Configuration
}

// card: made on the first render after it, or a newer version, came. seen: the
// newest version each relay had.
interface Entry extends AppSet {
  card: HTMLElement | null
  icons: Icons | null
  seen: Map<string, number>
}

export interface AppSetsOpts {
  // An app's manifest, when the list has it.
  manifest: (addr: string) => NostrEvent | undefined
  // The relays to ask for the ones it doesn't.
  relays: () => string[]
  haystack: (set: AppSet) => string
  open: (set: AppSet) => void
}

export function appSets(o: AppSetsOpts) {
  const row = el("div", "apps-sets")
  row.hidden = true
  const all = new Map<string, Entry>()
  // Manifests of apps the list doesn't have, asked for once each.
  const found = new Map<string, NostrEvent>()
  const asked = new Set<string>()
  const stop = new AbortController()

  const manifestOf = (addr: string) => o.manifest(addr) ?? found.get(addr)

  function add(event: NostrEvent, url: string) {
    const config = parseConfiguration(event)
    if (!config) return
    const addr = `${event.kind}:${event.pubkey}:${config.d}`
    const had = all.get(addr)
    const seen = had?.seen ?? new Map<string, number>()
    seen.set(url, Math.max(seen.get(url) ?? 0, event.created_at))
    if (had) {
      const at = event.created_at - had.event.created_at
      if (at < 0 || (at === 0 && event.id >= had.event.id)) return
      had.card?.remove()
    }
    all.set(addr, { addr, event, config, card: null, icons: null, seen })
  }

  // The cards made and put in order, moving only what's out of place, and the
  // icons that have come since.
  function render() {
    const sorted = [...all.values()]
      .filter(s => s.config.apps.length)
      .sort((a, b) => b.event.created_at - a.event.created_at)
    sorted.forEach((s, i) => {
      if (!s.card) {
        s.icons = iconsOf(s.config)
        s.card = card(s, s.icons.el, () => o.open(s))
        s.card.dataset.search = o.haystack(s)
      }
      land(s)
      if (row.children[i] !== s.card) row.insertBefore(s.card, row.children[i] ?? null)
    })
  }

  function land(s: Entry) {
    for (const a of s.config.apps) {
      const manifest = manifestOf(a.addr)
      if (manifest) s.icons?.land(a.addr, manifest)
    }
  }

  return {
    el: row,
    add,
    render,
    manifestOf,
    // Once the relays have answered: the icons still missing, looked up on
    // those same relays. A set's own relay hints wait for it to be opened.
    find() {
      const missing = [...all.values()].flatMap(s => s.icons?.missing() ?? [])
      const apps = new Map(missing.filter(a => !asked.has(a.addr)).map(a => [a.addr, a]))
      if (!apps.size) return
      for (const addr of apps.keys()) asked.add(addr)
      const end = findManifests(
        [...apps.values()],
        (addr, manifest) => {
          found.set(addr, manifest)
          for (const s of all.values()) s.icons?.land(addr, manifest)
        },
        o.relays
      )
      stop.signal.addEventListener("abort", end, { once: true })
    },
    // needle: lowercased, or null for none of them. Whether any shows.
    filter(needle: string | null): boolean {
      const on = new Set(o.relays())
      let any = false
      for (const s of all.values()) {
        if (!s.card) continue
        const shown =
          needle !== null &&
          [...s.seen.keys()].some(url => on.has(url)) &&
          (s.card.dataset.search ?? "").includes(needle)
        s.card.hidden = !shown
        any ||= shown && s.config.apps.length > 0
      }
      row.hidden = !any
      return any
    },
    sightings: (addr: string) => all.get(addr)?.seen,
    forget(url: string) {
      for (const [addr, s] of all) {
        s.seen.delete(url)
        if (s.seen.size) continue
        s.card?.remove()
        all.delete(addr)
      }
    },
    clear() {
      for (const s of all.values()) s.card?.remove()
      all.clear()
      asked.clear()
    },
    stop: () => stop.abort()
  }
}

const openProfile = (pubkey: string) => {
  dispatchAction("apps", "profile", pubkey).catch(() => {})
}

// "app set from <author>", as an app's card says its type.
function byline(pubkey: string): HTMLElement {
  const line = el(
    "span",
    "apps-author",
    author(pubkey, {
      picture: "s",
      onClick: (_pubkey, e) => {
        e.stopPropagation()
        openProfile(pubkey)
      }
    })
  )
  line.dataset.type = "app set"
  return line
}

const nameOf = (c: Configuration) => c.title || c.d || "app set"

// What it carries, a word each: the apps, then its configuration.
function holdsOf(c: Configuration): string[] {
  const granted = c.apps.some(a => a.grants.length)
  const permissions =
    c.permissions.length || c.nappletPermissions.length || c.installDefaults.length
  return [
    count(c.apps.length, "app"),
    ...(c.bundles.length ? [count(c.bundles.length, "space")] : []),
    ...(c.handlers.length ? ["handlers"] : []),
    ...(c.theme ? ["theme"] : []),
    ...(granted || permissions ? ["permissions"] : []),
    ...(c.relayAuth.length ? ["relays"] : []),
    ...(c.storage.length ? ["napplet data"] : [])
  ]
}

// Laid out as an app's card, its banner for the icon, and its apps' icons under
// the description.
function card(set: AppSet, icons: HTMLElement, open: () => void): HTMLElement {
  const { description, image } = set.config
  const title = el("h3", "ui-heading apps-title", nameOf(set.config))
  title.title = nameOf(set.config)
  const box = el(
    "div",
    "apps-set",
    setBanner(image),
    title,
    ...(description ? [el("p", "apps-description", description)] : []),
    icons,
    el(
      "div",
      "apps-handlers",
      ...holdsOf(set.config).map(h => badge(h, { class: "apps-handler" }))
    ),
    byline(set.event.pubkey)
  )
  box.dataset.author = set.event.pubkey
  box.addEventListener("click", e => {
    if (!(e.target as Element).closest("a")) open()
  })
  return box
}

// Its first apps' icons, one over the next: a plate each until the app is known.
interface Icons {
  el: HTMLElement
  land: (addr: string, manifest: NostrEvent) => void
  missing: () => ConfigApp[]
}
function iconsOf(c: Configuration): Icons {
  const box = el("div", "apps-set-icons")
  const waiting = new Map<string, { app: ConfigApp; plate: HTMLElement }>()
  for (const app of c.apps.slice(0, ICONS)) {
    const here = persist.getInstalledApp(nappIdOf(app.addr))
    const plate = here ? iconOf(here, undefined, "m") : appIcon({ size: "m" })
    if (!here) waiting.set(app.addr, { app, plate })
    box.append(plate)
  }
  return {
    el: box,
    land(addr, manifest) {
      const w = waiting.get(addr)
      if (!w) return
      waiting.delete(addr)
      w.plate.replaceWith(foundApp(manifest, "m").icon)
    },
    missing: () => [...waiting.values()].map(w => w.app)
  }
}

// What a card opens to: its banner, the set as an app's detail shows an app,
// with apply, then everything it holds. An app that isn't installed is drawn by
// its manifest once there is one: known, or looked up where the set says it is.
// open: an app of its list, clicked, by the newest manifest at hand.
export function setDetail(
  ctx: SystemCtx,
  set: AppSet,
  known: (addr: string) => NostrEvent | undefined,
  open: (manifest: NostrEvent) => void,
  signal: AbortSignal
): HTMLElement[] {
  const c = set.config
  const by = set.event.pubkey
  const status = el("p", "apps-set-status")
  status.hidden = true
  status.setAttribute("role", "status")
  const apply = button({ label: "apply", variant: "primary" })
  apply.addEventListener("click", async () => {
    apply.disabled = true
    await applyAsked(ctx, c, {
      kind: "app set",
      author: by === ctx.account.getPubkey() ? undefined : by,
      say(text) {
        status.textContent = text
        status.hidden = false
        ctx.setStatus(`Apps: ${nameOf(c)}: ${text}`)
      }
    })
    apply.disabled = false
  })

  const head = el(
    "div",
    "apps-card apps-set-head",
    el("h3", "ui-heading-xxl apps-title", nameOf(c)),
    el("div", "apps-actions", apply),
    ...(c.description ? [el("p", "apps-description", c.description)] : []),
    byline(by)
  )

  const holds = contentsOf(c, {
    counts: false,
    titles: true,
    open(addr, manifest) {
      const listed = known(addr)
      open(listed && listed.created_at > manifest.created_at ? listed : manifest)
    },
    profile: openProfile
  })
  const unknown = holds.missing.filter(a => {
    const manifest = known(a.addr)
    if (manifest) holds.land(a.addr, manifest)
    return !manifest
  })
  if (unknown.length) {
    signal.addEventListener("abort", findManifests(unknown, holds.land), { once: true })
  }

  return [setBanner(c.image), head, status, el("div", "napp-perms backup-body", ...holds.parts)]
}
