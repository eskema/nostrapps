// What a configuration holds, drawn: Settings' configurations section shows its
// own with it, and Apps an app set. The section's form makes its lines the
// same way.
import type { NostrEvent } from "@nostr/tools"
import {
  actionsOf,
  type ConfigAction,
  type ConfigApp,
  type Configuration,
  type Decision
} from "../configuration.js"
import { nappIdOf } from "../configuration-state.js"
import { capabilityRows, sectionHead } from "../napp-permissions.js"
import { directIconSrc } from "../nsite/icon.js"
import { nameEl, nappByline, nappName, nappNameEl, type NappName } from "../napp-name.js"
import { ASKABLE, iconOf, nappIcon } from "../permissions.js"
import * as persist from "../persistence.js"
import { encodePayload } from "../share-link.js"
import {
  appIcon,
  author,
  badge,
  button,
  code,
  codeBlock,
  details,
  el,
  type AppIcon,
  type AppIconSize
} from "./ui.js"

// The permissions part's lines: napps' defaults are nsites' too.
export type PermSet = "napp" | "napplet"
export const PERM_SETS: Array<{ set: PermSet; label: string }> = [
  { set: "napp", label: "napps" },
  { set: "napplet", label: "napplets" }
]
// What a configuration holds, a part each: the apps with their actions, the
// spaces with their windows, and the rest a line each. counts: a space says how
// many windows it has. titles: an app that isn't installed goes by its
// manifest's title once it's here, not the name it has in there. open: the apps
// listed are links, given the manifest; one with none here isn't. profile:
// their authors are.
export type Contents = {
  parts: HTMLElement[]
  // Its apps that aren't installed, a plate each until land has the manifest.
  missing: ConfigApp[]
  land: (addr: string, manifest: NostrEvent) => void
}
export type ContentsOpts = {
  counts?: boolean
  titles?: boolean
  open?: (addr: string, manifest: NostrEvent) => void
  profile?: (pubkey: string) => void
}
export function contentsOf(
  c: Configuration,
  { counts = true, titles = false, open, profile }: ContentsOpts = {}
): Contents {
  const out: HTMLElement[] = []
  const installed = (addr: string) => !!persist.getInstalledApp(nappIdOf(addr))
  // Where each app that isn't installed is named.
  const lines = new Map<string, HTMLElement[]>()
  const keep = (addr: string, line: HTMLElement) => {
    if (!installed(addr)) lines.set(addr, [...(lines.get(addr) ?? []), line])
    return line
  }
  const apps = c.apps
  const bundles = c.bundles
  const named = (addr: string) => c.apps.find(a => a.addr === addr)?.name
  const nameOf = (addr: string) => keep(addr, appNameOf(addr, named(addr)))
  const headOf = (addr: string) => keep(addr, appHeadOf(addr, named(addr)))
  // The apps listed, and the manifest each one's link opens.
  const heads = new Map<string, HTMLElement>()
  const manifests = new Map<string, NostrEvent>()
  const link = (addr: string, manifest?: NostrEvent | null) => {
    const head = heads.get(addr)
    if (!open || !head || !manifest) return
    const linked = manifests.has(addr)
    manifests.set(addr, manifest)
    if (linked) return
    const b = button({
      variant: "link",
      class: "config-app-open",
      onClick: () => open(addr, manifests.get(addr)!)
    })
    b.append(...head.querySelectorAll(":scope > .ui-app-icon, :scope > strong"))
    head.prepend(b)
  }
  if (apps.length) {
    out.push(
      savedPart(
        "apps",
        apps.map(a => {
          const detail = el("div", "config-detail")
          setLines(detail, [
            ...(a.action ? [actionItem(a.action)] : []),
            ...a.handlers.map(h => handlerItem(h.action, h.addr, () => nameOf(h.addr)))
          ])
          const head = keep(a.addr, appHeadOf(a.addr, a.name, profile))
          heads.set(a.addr, head)
          return { name: head, detail }
        })
      )
    )
    for (const a of apps) link(a.addr, persist.getInstalledApp(nappIdOf(a.addr))?.event)
  }
  if (bundles.length) {
    out.push(
      savedPart(
        "spaces",
        bundles.map(b => {
          const detail = windowBox()
          setWindows(
            detail,
            b.windows.map((w, i) => ({
              key: String(i),
              nameText: w.addr,
              name: () => headOf(w.addr),
              actions: w.actions
            }))
          )
          return { name: b.name, note: counts ? count(b.windows.length, "window") : "", detail }
        })
      )
    )
  }
  const handlers = c.handlers
  if (handlers.length) {
    out.push(
      savedPart(
        "handlers",
        handlers.map(h => ({
          name: handlerLabel(h.action, nameOf(h.addr)),
          note: h.mode === "forced" ? "" : h.mode
        }))
      )
    )
  }
  const settings: Array<{ name: string; note?: string }> = []
  if (c.theme) settings.push({ name: "theme", note: c.theme.value })
  const defaults = c.installDefaults
  const granted = apps.filter(a => a.grants.length).length
  if (defaults.length || granted) {
    settings.push({
      name: "grants",
      note: [defaults.length ? "install defaults" : "", granted ? count(granted, "app grant") : ""]
        .filter(Boolean)
        .join(" · ")
    })
  }
  if (settings.length) out.push(savedPart("settings", settings))
  const permRows = PERM_SETS.flatMap(({ set, label }) => {
    const list = set === "napplet" ? c.nappletPermissions : c.permissions
    return list.length ? [{ name: label, note: notAllowed(set, list) }] : []
  })
  if (permRows.length) out.push(savedPart("permissions", permRows))
  const auth = c.relayAuth
  const relayRows: Array<{ name: string; note?: string }> = []
  const global = auth.find(r => !r.relay)
  if (global) {
    relayRows.push({
      name: "always authenticate",
      note: global.decision === "allow" ? "on" : "off"
    })
  }
  const decided = new Set(auth.filter(r => r.relay).map(r => r.relay)).size
  if (decided) relayRows.push({ name: "per-relay decisions", note: String(decided) })
  if (relayRows.length) out.push(savedPart("relays", relayRows))
  const stored = new Map<string, number>()
  for (const s of c.storage) {
    stored.set(s.addr, (stored.get(s.addr) ?? 0) + Object.keys(s.data).length)
  }
  if (stored.size) {
    out.push(
      savedPart(
        "napplet data",
        [...stored].map(([addr, n]) => ({ name: headOf(addr), note: count(n, "key") }))
      )
    )
  }
  const declared = new Map<string, ConfigAction>()
  for (const a of actionsOf({ apps, bundles })) {
    if (a.ref && !declared.has(a.ref)) declared.set(a.ref, a)
  }
  if (declared.size) {
    out.push(
      savedPart(
        "payloads",
        [...declared].map(([ref, a]) => ({
          name: code(ref),
          detail: el("div", "config-detail", payloadLine(a.payload, a.name))
        }))
      )
    )
  }
  return {
    parts: out,
    missing: apps.filter(a => !installed(a.addr)),
    land(addr, manifest) {
      for (const line of lines.get(addr) ?? []) {
        const { title, icon } = foundApp(manifest)
        if (titles) line.querySelector("strong")!.textContent = title
        line.querySelector(".ui-app-icon")?.replaceWith(icon)
      }
      link(addr, manifest)
    }
  }
}

function savedPart(
  label: string,
  items: Array<{ name: string | Node; note?: string; detail?: HTMLElement }>
) {
  const el = document.createElement("div")
  el.className = "napp-perms-app share-app backup-saved"
  const head = document.createElement("div")
  head.className = "share-head"
  head.append(sectionHead({ title: label }))
  const list = document.createElement("div")
  list.className = "share-actions"
  for (const item of items) {
    const row = document.createElement("div")
    row.className = "share-action"
    const line = document.createElement("div")
    line.className = "share-action-head"
    const name = document.createElement("span")
    name.className = "share-action-name"
    name.append(item.name)
    const note = document.createElement("span")
    note.className = "share-action-note"
    note.textContent = item.note ?? ""
    line.append(name, note)
    row.appendChild(line)
    if (item.detail) row.appendChild(item.detail)
    list.appendChild(row)
  }
  el.append(head, list)
  return el
}

// The icon, then the name with "<type> from <author>" under it. An app not
// installed here has an empty plate.
function appHeadOf(
  addr: string,
  petname?: string,
  onAuthor?: (pubkey: string) => void
): HTMLElement {
  const nappId = nappIdOf(addr)
  if (persist.getInstalledApp(nappId)) return appHead(nappId, onAuthor)
  const [kind, pubkey, ...d] = addr.split(":")
  const napp = {
    title: petname || d.join(":"),
    author: pubkey,
    authorLabel: null,
    type: persist.classifyEvent(Number(kind))
  }
  return headLine(appIcon({ size: "s" }), napp, onAuthor)
}

function appNameOf(addr: string, petname?: string): HTMLElement {
  const nappId = nappIdOf(addr)
  if (persist.getInstalledApp(nappId)) return nappNameEl(nappId)
  const [, pubkey, ...d] = addr.split(":")
  return nameEl(petname || d.join(":"), pubkey)
}

// What an app that isn't installed goes by, once its manifest is here.
export function foundApp(
  manifest: NostrEvent,
  size?: AppIconSize
): { title: string; icon: AppIcon } {
  const tag = (key: string) => manifest.tags.find(t => t[0] === key)?.[1] ?? ""
  const nappId = persist.computeNappId(manifest)
  return {
    title: tag("title") || tag("d"),
    icon: iconOf({ nappId, icon: tag("icon"), event: manifest }, undefined, size)
  }
}

// An app set's image, wide: grey without one or when it doesn't load.
export function setBanner(image?: string): HTMLElement {
  const banner = el("div", "set-banner")
  const src = directIconSrc(image)
  if (src) {
    const img = document.createElement("img")
    img.alt = ""
    img.loading = "lazy"
    img.addEventListener("load", () => img.classList.add("loaded"))
    img.addEventListener("error", () => img.remove())
    img.src = src
    banner.append(img)
  }
  return banner
}

// A capability's install default for new napps or napplets.
export function defaultOf(set: PermSet, capability: string): Decision {
  return decisionIn(persist.getInstallDefaults(set === "napplet"), capability)
}

// Unticked is deny, ticked asks where its ask box is ticked, else allow.
export function decisionIn(d: persist.InstallDefaults, capability: string): Decision {
  if (d.off.includes(capability)) return "deny"
  return ASKABLE.has(capability) && d.ask.includes(capability) ? "ask" : "allow"
}

// "decrypt deny, write ask": where a line's decisions aren't allow, the
// install defaults' when none are given.
export function notAllowed(
  set: PermSet,
  list?: Array<{ capability: string; decision: Decision }>
): string {
  const rows = capabilityRows(set === "napplet")
  const title = (cap: string) => rows.find(r => r.name === cap)?.title ?? cap
  return (list ?? rows.map(r => ({ capability: r.name, decision: defaultOf(set, r.name) })))
    .filter(p => p.decision !== "allow")
    .map(p => `${title(p.capability)} ${p.decision}`)
    .join(", ")
}

export function appHead(nappId: string, onAuthor?: (pubkey: string) => void): HTMLElement {
  return headLine(nappIcon(nappId), nappName(nappId), onAuthor)
}

export function headLine(
  icon: HTMLElement | undefined,
  napp: Pick<NappName, "title" | "author" | "authorLabel" | "type">,
  onAuthor?: (pubkey: string) => void
): HTMLElement {
  return el(
    "span",
    "config-app",
    ...(icon ? [icon] : []),
    el("strong", "", napp.title),
    " ",
    nappByline(napp, onAuthor)
  )
}

type WindowItem = { key: string; nameText: string; name: () => Node; actions: ConfigAction[] }
type WindowLine = { el: HTMLElement; name: HTMLElement; nameText: string; actions: HTMLElement }
const windowLines = new WeakMap<HTMLElement, Map<string, WindowLine>>()

export function windowBox(): HTMLElement {
  const box = document.createElement("div")
  box.className = "config-detail config-windows"
  return box
}

// A window per line, its actions below it. Keyed and in place.
export function setWindows(box: HTMLElement, items: WindowItem[]) {
  let lines = windowLines.get(box)
  if (!lines) windowLines.set(box, (lines = new Map()))
  const keep = new Set(items.map(i => i.key))
  for (const [key, l] of lines) {
    if (keep.has(key)) continue
    l.el.remove()
    lines.delete(key)
  }
  items.forEach((item, i) => {
    let l = lines.get(item.key)
    if (!l) {
      const el = document.createElement("div")
      el.className = "config-window"
      const name = document.createElement("span")
      const actions = document.createElement("div")
      actions.className = "config-detail"
      el.append(name, actions)
      l = { el, name, nameText: "", actions }
      lines.set(item.key, l)
    }
    if (l.nameText !== item.nameText) {
      l.nameText = item.nameText
      l.name.replaceChildren(item.name())
    }
    setLines(l.actions, item.actions.map(actionItem))
    if (box.children[i] !== l.el) box.insertBefore(l.el, box.children[i] ?? null)
  })
}

// A line each, made again only when its key changes.
export type LineItem = { key: string; make: () => HTMLElement }
const lineKeys = new WeakMap<Element, string>()
export function setLines(box: HTMLElement, items: LineItem[]) {
  while (box.children.length > items.length) box.lastElementChild!.remove()
  items.forEach((item, i) => {
    const at = box.children[i]
    if (at && lineKeys.get(at) === item.key) return
    const line = item.make()
    lineKeys.set(line, item.key)
    if (at) at.replaceWith(line)
    else box.appendChild(line)
  })
}

export function actionItem(a: ConfigAction): LineItem {
  return {
    key: `action\n${a.name}\n${a.ref ?? ""}\n${JSON.stringify(a.payload)}`,
    make: () => actionLine(a)
  }
}

// Where an action the app sends goes. nameText tells one target's name from
// the next.
export function handlerItem(action: string, nameText: string, name: () => Node): LineItem {
  return {
    key: `handler\n${action}\n${nameText}`,
    make: () => el("div", "config-action", handlerLabel(action, name()))
  }
}

// "<action> → <napp>"
export function handlerLabel(action: string, name: Node): HTMLElement {
  return el("span", "", badge(action), " → ", name)
}

// Its name, then its payload: by the payload's name when it has one, else
// summed up.
function actionLine(a: ConfigAction): HTMLElement {
  if (a.payload == null) return el("div", "config-action", badge(a.name))
  if (a.ref) return el("div", "config-action", badge(a.name), " ", code(a.ref))
  return payloadLine(a.payload, a.name, [badge(a.name), " "])
}

const HEX64 = /^[0-9a-f]{64}$/
const EVENT_POINTER = /^(nevent1|note1|naddr1)/
const SHORT = 40

// A payload summed up in a line: a list of pubkeys by their count, opening to
// who they are; a profile's pubkey as its author; an event pointer as one;
// short text as it is. Anything else cut short, opening to all of it.
export function payloadLine(
  payload: unknown,
  action: string,
  lead: Array<Node | string> = []
): HTMLElement {
  if (
    Array.isArray(payload) &&
    payload.length &&
    payload.every(p => typeof p === "string" && HEX64.test(p))
  ) {
    return fold(lead, count(payload.length, "pubkey"), () =>
      el("div", "config-pubkeys", ...payload.map(pk => author(pk, { picture: true })))
    )
  }
  if (action === "profile" && typeof payload === "string" && HEX64.test(payload)) {
    return el("div", "config-action", ...lead, author(payload, { picture: true }))
  }
  const text =
    encodePayload(action, payload) ??
    (typeof payload === "string" ? payload : JSON.stringify(payload))
  const whole = () =>
    codeBlock(typeof payload === "string" ? payload : JSON.stringify(payload, null, 2))
  if (typeof payload === "string" && EVENT_POINTER.test(payload))
    return fold(lead, "an event", whole)
  if (text.length <= SHORT) return el("div", "config-action", ...lead, text)
  if (Array.isArray(payload)) return fold(lead, count(payload.length, "item"), whole)
  return fold(lead, `${text.slice(0, SHORT)}…`, whole)
}

// The kit's fold as an action line; what it opens to is made on first open.
function fold(lead: Array<Node | string>, summary: string, whole: () => Node): HTMLElement {
  const d = details({
    fold: true,
    summary: el("span", "", ...lead, summary),
    class: "config-payload"
  })
  d.addEventListener("toggle", () => {
    if (d.open && d.childElementCount === 1) d.append(whole())
  })
  return d
}

export function count(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`
}
