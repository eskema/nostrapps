// Settings' configurations section, in the backups section's parts: "new
// configuration" first, a title with save beside it and the apps and spaces
// that can go in, ticked one by one. Then the account's own configurations on
// relays, a line each (title and date) that opens to where it stands and what
// it holds. Save publishes; a title already used replaces that one.
import type { NostrEvent } from "@nostr/tools/core"
import type { SystemCtx } from "../types.js"
import * as persist from "../persistence.js"
import { dispatchAction } from "../handlers.js"
import { nappIdOf } from "../backup.js"
import { CONFIG_KIND, parseConfiguration, type ConfigAction } from "../configuration.js"
import {
  buildConfiguration,
  configurableApps,
  defaultActionOf,
  windowActions,
  fetchOwnConfigurations,
  publishConfiguration
} from "../configuration-state.js"
import { encodePayload } from "../share-link.js"
import { nameEl, nappNameEl, nappNameText } from "../napp-name.js"
import { requireAccount } from "../login.js"
import { sectionHead } from "../napp-permissions.js"
import { pool } from "@nostr/gadgets/global"
import { button, check, details, empty, input, row as openRow, rowList } from "./ui.js"

// detail: the app's action, or the space's windows with theirs. touched: the
// user ticked or unticked it, so it's no longer set for them.
type Row = {
  row: HTMLElement
  tick: HTMLInputElement
  name: HTMLElement
  note: HTMLElement
  detail: HTMLElement
  touched: boolean
}
type Part = { el: HTMLElement; tick: HTMLInputElement; list: HTMLElement; rows: Map<string, Row> }
type Line = { el: HTMLDetailsElement; status: HTMLElement; event: NostrEvent }

export function configsSection(ctx: SystemCtx): { el: HTMLDetailsElement; unmount(): void } {
  const el = details({ summary: "configurations", sticky: true, class: "settings-configs" })
  const wrap = document.createElement("div")
  wrap.className = "napp-perms"
  el.appendChild(wrap)

  const configs = rowList()
  const create = openRow(configs, "new configuration")
  const createBody = document.createElement("div")
  createBody.className = "napp-perms backup-body"
  create.appendChild(createBody)
  const none = empty("no configurations found")
  configs.append(create, none)
  wrap.appendChild(configs)
  // By d: a newer one of the same d takes its line.
  const lines = new Map<string, Line>()

  const titleRow = document.createElement("div")
  titleRow.className = "share-title-row backup-new config-new"
  const title = input({ placeholder: "title", spellcheck: false })
  title.setAttribute("aria-label", "configuration title")
  const save = button({ label: "save", variant: "primary", onClick: () => void saveNew() })
  save.disabled = true
  title.addEventListener("input", () => (save.disabled = !title.value.trim()))
  const cancel = button({ label: "cancel", variant: "outline", onClick: () => reset(true) })
  titleRow.append(title, cancel, save)
  const status = document.createElement("span")
  status.className = "backup-version-status"
  createBody.append(titleRow, status)

  const apps = part("apps")
  const spaces = part("spaces")

  // Back to how it starts: no title, every app and space ticked but the empty
  // spaces.
  function reset(close: boolean) {
    title.value = ""
    save.disabled = true
    status.textContent = ""
    for (const p of [apps, spaces]) {
      for (const r of p.rows.values()) {
        r.touched = false
        r.tick.checked = true
      }
    }
    syncApps()
    syncSpaces()
    if (close) create.open = false
  }

  async function saveNew() {
    const text = title.value.trim()
    if (!text) return
    const pubkey = await requireAccount({ nappId: "__settings__", what: "publish a configuration" })
    if (!pubkey) {
      status.textContent = "not published: no key to sign with"
      return
    }
    syncApps()
    syncSpaces()
    const c = buildConfiguration({ title: text, apps: picked(apps), spaces: picked(spaces) })
    save.disabled = true
    try {
      const { event, outcomes } = await publishConfiguration(
        c,
        pubkey,
        s => (status.textContent = s)
      )
      const took = outcomes.filter(o => o.ok)
      if (!took.length) {
        status.textContent = `not published: ${outcomes[0]?.reason || "no relay took it"}`
        return
      }
      reset(false)
      put(event)
      const line = lines.get(dOf(event))
      if (line) line.el.open = true
      const missing = outcomes.filter(o => !o.ok)
      ctx.setStatus(
        missing.length
          ? `Configuration "${text}" published to ${took.length}/${outcomes.length} relays, missing: ${missing.map(o => `${o.relay} (${o.reason || "failed"})`).join(", ")}`
          : `Configuration "${text}" published to all ${outcomes.length} relays`
      )
    } catch (err: any) {
      status.textContent = `not published: ${err?.message || err}`
    } finally {
      save.disabled = !title.value.trim()
    }
  }

  // A line (title, date) that opens to where it stands and what it holds.
  function line(event: NostrEvent): Line {
    const label = document.createElement("span")
    label.className = "ui-item-label"
    const when = document.createElement("span")
    when.className = "backup-version-date"
    const el = openRow(configs, label, when)
    el.classList.add("backup-version")
    const body = document.createElement("div")
    body.className = "napp-perms backup-body"
    const head = document.createElement("div")
    head.className = "backup-version-head"
    const status = document.createElement("span")
    status.className = "backup-version-status"
    const controls = document.createElement("div")
    controls.className = "backup-version-actions"
    const l: Line = { el, status, event }
    controls.append(button({ label: "view", variant: "outline", onClick: () => view(l.event) }))
    head.append(status, controls)
    body.appendChild(head)
    el.appendChild(body)
    fill(l, event)
    return l
  }

  function fill(l: Line, event: NostrEvent) {
    l.event = event
    const c = parseConfiguration(event)
    const [label, when] = l.el.querySelector("summary")!.children
    label.textContent = c?.title || dOf(event)
    when.textContent = stamp(event.created_at)
    const n = (pool.seenOn.get(event.id) || new Set()).size
    l.status.textContent = n ? `published to ${n} relay${n === 1 ? "" : "s"}` : "published"
    const body = l.el.querySelector(".backup-body")!
    body.replaceChildren(body.firstElementChild!)
    if (!c) return
    if (c.description) {
      const p = document.createElement("p")
      p.textContent = c.description
      body.appendChild(p)
    }
    if (c.apps.length) {
      body.appendChild(
        savedPart(
          "apps",
          c.apps.map(a => ({
            name: appNameOf(a.addr, a.name),
            detail: actionBox(a.action ? [a.action] : [])
          }))
        )
      )
    }
    if (c.bundles.length) {
      body.appendChild(
        savedPart(
          "spaces",
          c.bundles.map(b => {
            const detail = windowBox()
            setWindows(
              detail,
              b.windows.map((w, i) => ({
                key: String(i),
                nameText: w.addr,
                name: () => appNameOf(w.addr, c.apps.find(a => a.addr === w.addr)?.name),
                actions: w.actions
              }))
            )
            return { name: b.name, note: count(b.windows.length, "window"), detail }
          })
        )
      )
    }
  }

  function put(event: NostrEvent) {
    const d = dOf(event)
    const l = lines.get(d)
    if (l) {
      if (event.created_at >= l.event.created_at) fill(l, event)
    } else lines.set(d, line(event))
    order()
  }

  // Newest first, after "new configuration".
  function order() {
    const sorted = [...lines.values()].sort((a, b) => b.event.created_at - a.event.created_at)
    sorted.forEach((l, i) => {
      const at = configs.children[i + 1]
      if (at !== l.el) configs.insertBefore(l.el, at ?? null)
    })
    none.hidden = sorted.length > 0
  }

  let loads = 0
  async function load() {
    const pubkey = ctx.account.getPubkey()
    const n = ++loads
    for (const l of lines.values()) l.el.remove()
    lines.clear()
    order()
    if (!pubkey) return
    try {
      const events = await fetchOwnConfigurations(pubkey)
      if (n !== loads) return
      for (const e of events) put(e)
    } catch (err: any) {
      ctx.setStatus(`Couldn't look for configurations: ${err?.message || err}`)
    }
  }

  function appNameOf(addr: string, petname?: string): HTMLElement {
    const nappId = nappIdOf(addr)
    if (ctx.isInstalled(nappId)) return nappNameEl(nappId)
    const [, pubkey, ...d] = addr.split(":")
    return nameEl(petname || d.join(":"), pubkey)
  }

  function view(event: NostrEvent) {
    dispatchAction("settings", `view:${CONFIG_KIND}`, event).catch(() => {})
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

  function part(label: string): Part {
    const el = document.createElement("div")
    el.className = "napp-perms-app share-app"
    const head = document.createElement("label")
    head.className = "share-head"
    const tick = check({ checked: true })
    head.append(tick, sectionHead({ title: label }))
    const list = document.createElement("div")
    list.className = "share-actions"
    el.append(head, list)
    createBody.appendChild(el)
    const p: Part = { el, tick, list, rows: new Map() }
    // Selects or deselects every row.
    tick.addEventListener("change", () => {
      for (const r of p.rows.values()) {
        r.tick.checked = tick.checked
        r.touched = true
      }
    })
    return p
  }

  function row(p: Part, key: string): Row {
    const row = document.createElement("div")
    row.className = "share-action"
    const head = document.createElement("label")
    head.className = "share-action-head"
    const tick = check({ checked: true })
    const name = document.createElement("span")
    name.className = "share-action-name"
    const note = document.createElement("span")
    note.className = "share-action-note"
    head.append(tick, name, note)
    const detail = document.createElement("div")
    detail.className = "config-detail"
    row.append(head, detail)
    const r: Row = { row, tick, name, note, detail, touched: false }
    tick.addEventListener("change", () => {
      r.touched = true
      syncHead(p)
    })
    p.rows.set(key, r)
    return r
  }

  // Ticked when every row is.
  function syncHead(p: Part) {
    p.tick.checked = p.rows.size > 0 && [...p.rows.values()].every(r => r.tick.checked)
  }

  function picked(p: Part): Set<string> {
    const out = new Set<string>()
    for (const [key, r] of p.rows) if (r.tick.checked) out.add(key)
    return out
  }

  // Keyed and in place.
  function place(p: Part, keys: string[]) {
    const keep = new Set(keys)
    for (const [key, r] of p.rows) {
      if (keep.has(key)) continue
      r.row.remove()
      p.rows.delete(key)
    }
    keys.forEach((key, i) => {
      const r = p.rows.get(key) ?? row(p, key)
      if (p.list.children[i] !== r.row) p.list.insertBefore(r.row, p.list.children[i] ?? null)
    })
  }

  const appNames = new Map<string, string>()
  function syncApps() {
    const list = configurableApps()
    place(
      apps,
      list.map(a => a.nappId)
    )
    for (const app of list) {
      const r = apps.rows.get(app.nappId)!
      const text = nappNameText(app.nappId)
      if (appNames.get(app.nappId) !== text) {
        appNames.set(app.nappId, text)
        r.name.replaceChildren(nappNameEl(app.nappId))
      }
      const action = defaultActionOf(app)
      setActions(r.detail, action ? [action] : [])
    }
    syncHead(apps)
  }

  function syncSpaces() {
    const ids = new Set(configurableApps().map(a => a.nappId))
    const list = persist.listSpaces().filter(s => !s.ephemeral)
    place(
      spaces,
      list.map(s => s.id)
    )
    for (const s of list) {
      const r = spaces.rows.get(s.id)!
      if (r.name.textContent !== s.name) r.name.textContent = s.name
      const windows = persist.getSpaceOpen(s.id).filter(w => !w.system && ids.has(w.nappId))
      r.note.textContent = count(windows.length, "window")
      // An empty space starts unticked.
      if (!r.touched) r.tick.checked = windows.length > 0
      r.detail.classList.add("config-windows")
      setWindows(
        r.detail,
        windows.map(w => ({
          key: w.instanceId,
          nameText: nappNameText(w.nappId),
          name: () => nappNameEl(w.nappId),
          actions: windowActions(w)
        }))
      )
    }
    syncHead(spaces)
  }

  syncApps()
  syncSpaces()
  order()
  el.addEventListener("toggle", () => {
    if (!el.open) return
    syncApps()
    syncSpaces()
  })
  const unsubApps = ctx.apps.subscribe(syncApps)
  // Windows open, close and move on while the form is up.
  const unsubSpaces = persist.subscribeSpaces(syncSpaces)
  void load()
  const unsubAccount = ctx.account.subscribe(() => void load())

  return {
    el,
    unmount() {
      unsubApps()
      unsubSpaces()
      unsubAccount()
    }
  }
}

type WindowItem = { key: string; nameText: string; name: () => Node; actions: ConfigAction[] }
type WindowLine = { el: HTMLElement; name: HTMLElement; nameText: string; actions: HTMLElement }
const windowLines = new WeakMap<HTMLElement, Map<string, WindowLine>>()

function windowBox(): HTMLElement {
  const box = document.createElement("div")
  box.className = "config-detail config-windows"
  return box
}

function actionBox(actions: ConfigAction[]): HTMLElement {
  const box = document.createElement("div")
  box.className = "config-detail"
  setActions(box, actions)
  return box
}

// A window per line, its actions below it. Keyed and in place.
function setWindows(box: HTMLElement, items: WindowItem[]) {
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
    setActions(l.actions, item.actions)
    if (box.children[i] !== l.el) box.insertBefore(l.el, box.children[i] ?? null)
  })
}

// An action per line. In place.
function setActions(box: HTMLElement, actions: ConfigAction[]) {
  const texts = actions.map(actionText)
  while (box.children.length > texts.length) box.lastElementChild!.remove()
  texts.forEach((text, i) => {
    let line = box.children[i] as HTMLElement | undefined
    if (!line) {
      line = document.createElement("div")
      line.className = "config-action"
      box.appendChild(line)
    }
    if (line.textContent !== text) line.textContent = text
  })
}

function actionText(a: ConfigAction): string {
  if (a.payload == null) return a.name
  return `${a.name} ${encodePayload(a.name, a.payload) ?? JSON.stringify(a.payload)}`
}

function dOf(e: NostrEvent): string {
  return e.tags.find(t => t[0] === "d")?.[1] ?? ""
}

// "2026-09-17 09:13", local time.
function stamp(seconds: number): string {
  const d = new Date(seconds * 1000)
  const two = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`
}

function count(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`
}
