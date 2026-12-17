// Settings' configurations section: "new configuration" first, tabs for what
// it is, public (an app set) or private (a backup), a title with save beside
// it, the app types kept, then the apps, spaces, handlers, settings,
// permissions for every app and, for a backup, relay choices and napplet data,
// ticked one by one. Then the
// account's own, saved here or found on relays, a line each (title, what it
// is, date) that opens to what it holds, a backup decrypted on open. Save
// keeps it here; publishing is in the line. An app set's title already used
// replaces that one; each backup is one more. The action defaults go in as
// handlers, and an app's remembered picks with it. A payload more than one
// action carries goes under payloads, named, and the actions show the name;
// any other is summed up on its line, opening to all of it.
import type { NostrEvent } from "@nostr/tools/core"
import type { AppType, NappWindowState, SystemCtx } from "../types.js"
import * as persist from "../persistence.js"
import * as routes from "../action-routes.js"
import { dispatchAction } from "../handlers.js"
import {
  BACKUP_KIND,
  CONFIG_KIND,
  actionsOf,
  type ConfigAction,
  type Configuration,
  type Decision
} from "../configuration.js"
import {
  appsWithData,
  applyConfiguration,
  configurationOf,
  deleteSaved,
  nappIdOf,
  openBackup,
  appsToGrant,
  addrFor,
  bundleId,
  forgetSaved,
  nothingToKeep,
  saveCurrent,
  buildConfiguration,
  configurableApps,
  configurableDefaults,
  defaultActionOf,
  rememberedPicks,
  repeatedPayloads,
  windowActions,
  fetchOwnConfigurations,
  keepFetched,
  listSaved,
  publishRelays,
  sendSaved,
  saveLocal,
  type SavedConfig,
  type HalfName,
  type Selection
} from "../configuration-state.js"
import { encodePayload } from "../share-link.js"
import { openDialog } from "../dialog.js"
import {
  nameEl,
  nappByline,
  nappName,
  nappNameEl,
  nappNameText,
  type NappName
} from "../napp-name.js"
import { ASKABLE, nappIcon } from "../permissions.js"
import { requireAccount } from "../login.js"
import { capabilityRows, defaultsRows, sectionHead } from "../napp-permissions.js"
import {
  author,
  badge,
  button,
  check,
  code,
  codeBlock,
  details,
  el,
  empty,
  input,
  publishFlow,
  overline,
  row as openRow,
  rowList,
  tabs,
  type PublishAnswer
} from "./ui.js"

type PartName = "apps" | "spaces" | "handlers" | "settings" | "permissions" | "relays" | "data"
const PART_LABELS: Record<PartName, string> = {
  apps: "apps",
  spaces: "spaces",
  handlers: "handlers",
  settings: "settings",
  permissions: "permissions",
  relays: "relays",
  data: "napplet data"
}
// The permissions part's lines: napps' defaults are nsites' too.
type PermSet = "napp" | "napplet"
const PERM_SETS: Array<{ set: PermSet; label: string }> = [
  { set: "napp", label: "napps" },
  { set: "napplet", label: "napplets" }
]
// A permissions line's own parts, made once: change or back to the current
// defaults, where the defaults aren't allow, and the install defaults' rows
// change opens, made again from what they show when that's replaced.
type PermLine = {
  how: HTMLButtonElement
  note: HTMLElement
  rows: HTMLElement
  shows?: persist.InstallDefaults
}
const TYPES: Array<{ type: AppType; label: string }> = [
  { type: "nsite", label: "nsites" },
  { type: "napp", label: "napps" },
  { type: "napplet", label: "napplets" }
]

// A row as one block shows it. detail: the app's action, or the space's
// windows with theirs.
type Row = {
  row: HTMLElement
  tick: HTMLInputElement
  name: HTMLElement
  nameText: string
  note: HTMLElement
  detail: HTMLElement
}
type Part = {
  name: PartName
  el: HTMLElement
  tick: HTMLInputElement
  list: HTMLElement
  rows: Map<string, Row>
}
// Whether an item goes in. touched: the user ticked or unticked it, so it's
// no longer set for them.
type Choice = { on: boolean; touched: boolean }
// What a row shows.
type RowModel = {
  id: string
  nameText: string
  name: () => Node
  note: string
  hidden: boolean
  fill?: (detail: HTMLElement) => void
}
type Line = {
  el: HTMLDetailsElement
  label: HTMLElement
  when: HTMLElement
  status: HTMLElement
  controls: HTMLElement
  // Under the head, folded: published (n) or not, view, and the
  // publishing flow, made once per version.
  relays: HTMLDetailsElement
  viewSlot: HTMLElement
  flowKey?: string
  saved: SavedConfig
}
// A payload of the form's that more than one action carries: its name field.
type Named = { row: HTMLElement; input: HTMLInputElement; action: string }

export function configsSection(ctx: SystemCtx): { el: HTMLDetailsElement; unmount(): void } {
  const section = details({ summary: "configurations", sticky: true, class: "settings-configs" })
  const wrap = document.createElement("div")
  wrap.className = "napp-perms"
  section.appendChild(wrap)

  const configs = rowList()
  const createLabel = document.createElement("span")
  createLabel.textContent = "new configuration"
  const create = openRow(configs, createLabel)
  // The line the form is editing, if any: saving goes over it.
  let editing: Line | null = null
  const createBody = document.createElement("div")
  createBody.className = "napp-perms backup-body config-form"
  create.appendChild(createBody)
  const none = empty("no configurations found")
  configs.append(create, none)
  wrap.appendChild(configs)
  // By key: a newer app set of the same d takes its line.
  const lines = new Map<string, Line>()

  const titleRow = document.createElement("div")
  titleRow.className = "share-title-row backup-new config-new"
  const title = input({ placeholder: "title", spellcheck: false })
  title.setAttribute("aria-label", "configuration title")
  const save = button({ label: "save", variant: "primary", onClick: () => void saveNew() })
  // A backup has no title: it goes by its date.
  const ready = () => {
    title.hidden = mode === "private"
    save.disabled = mode === "public" && !title.value.trim()
  }
  title.addEventListener("input", ready)
  const cancel = button({ label: "cancel", variant: "outline", onClick: () => reset(true) })
  titleRow.append(title, cancel, save)
  const status = document.createElement("span")
  status.className = "backup-version-status"

  // The app types kept: unticking one leaves its apps out, and their windows.
  const types = new Set<AppType>(TYPES.map(t => t.type))
  // Actions, on the apps' head line: unticked, none go in, windows' included. Each app's own and its
  // remembered picks can be left out one by one, by key.
  let actionsOn = true
  const actionsOff = new Set<string>()
  const actionsBox = check({
    label: "actions",
    checked: true,
    onChange: on => {
      actionsOn = on
      createBody.classList.toggle("no-actions", !on)
      sync()
    }
  })
  const typeRow = el(
    "div",
    "config-types",
    ...TYPES.map(t =>
      check({
        label: t.label,
        checked: true,
        onChange: on => {
          if (on) types.add(t.type)
          else types.delete(t.type)
          sync()
        }
      })
    )
  )

  let mode: HalfName = "private"
  const modeTabs = tabs<HalfName>({
    class: "config-modes",
    items: ["private", "public"],
    active: mode,
    onChange: m => {
      mode = m
      ready()
      sync()
    }
  })
  ready()

  const picks = new Map<string, Choice>()
  const pickOf = (part: PartName, id: string) => picks.get(`${part}\n${id}`)!
  // The permission lines changed, and what to, kept as install defaults are:
  // off is deny.
  const changing = new Set<PermSet>()
  const chosen = new Map<PermSet, persist.InstallDefaults>()
  const permLines = new Map<PermSet, PermLine>()
  const parts = {} as Record<PartName, Part>
  for (const name of Object.keys(PART_LABELS) as PartName[]) parts[name] = part(name)
  // The actions tick on the apps' head line, beside it, not in it.
  const appsHead = parts.apps.el.querySelector(".share-head")!
  const appsLine = el("div", "config-part-head")
  appsHead.before(appsLine)
  appsLine.append(appsHead, actionsBox)
  createBody.append(modeTabs, titleRow, status, typeRow, ...Object.values(parts).map(p => p.el))

  // In the body only while some payload is carried more than once. Lines by
  // payload JSON; refs, the name each goes by.
  const named = new Map<string, Named>()
  let refs = new Map<string, string>()
  const namedList = el("div", "share-actions")
  const namedPart = el(
    "div",
    "napp-perms-app share-app backup-saved",
    el("div", "share-head", sectionHead({ title: "payloads" })),
    namedList
  )

  // Back to how it starts: private, no title, every type kept, everything in
  // but the empty spaces, payloads named after their actions.
  function reset(close: boolean) {
    editing = null
    createLabel.textContent = "new configuration"
    title.value = ""
    status.textContent = ""
    picks.clear()
    changing.clear()
    chosen.clear()
    types.clear()
    for (const t of TYPES) types.add(t.type)
    actionsOn = true
    actionsOff.clear()
    createBody.classList.remove("no-actions")
    for (const box of typeRow.querySelectorAll("input")) box.checked = true
    actionsBox.querySelector("input")!.checked = true
    mode = "private"
    modeTabs.select(mode)
    ready()
    for (const n of named.values()) n.row.remove()
    named.clear()
    sync()
    if (close) create.open = false
  }

  // The ticked items, all public or all private.
  function selection(text: string): Selection {
    const of = (part: PartName) => {
      const out = new Map<string, HalfName>()
      for (const [id, r] of parts[part].rows) {
        if (!r.row.hidden && pickOf(part, id).on) out.set(id, mode)
      }
      return out
    }
    const settings = of("settings")
    const theme = settings.get("theme")
    const perms = of("permissions")
    const permsOf = (set: PermSet) =>
      perms.has(set)
        ? capabilityRows(set === "napplet").map(r => ({
            capability: r.name,
            decision: decisionOf(set, r.name)
          }))
        : []
    return {
      title: text,
      types: new Set(types),
      apps: of("apps"),
      spaces: of("spaces"),
      handlers: of("handlers"),
      data: of("data"),
      ...(theme ? { theme: { half: theme, value: ctx.theme.get() } } : {}),
      auth: of("relays").get("auth"),
      relayDecisions: of("relays").get("decisions"),
      grants: settings.get("grants"),
      ...(perms.size
        ? { permissions: { half: mode, napp: permsOf("napp"), napplet: permsOf("napplet") } }
        : {}),
      noActions: !actionsOn,
      actionsOff: new Set(actionsOff)
    }
  }

  // A line with a tick: unticked, what it says stays out.
  function pickItem(key: string, item: LineItem): LineItem {
    const on = !actionsOff.has(key)
    return {
      key: `${key}\n${on}\n${item.key}`,
      make: () =>
        el(
          "label",
          "config-action-pick",
          check({
            checked: on,
            onChange: v => {
              if (v) actionsOff.delete(key)
              else actionsOff.add(key)
              sync()
            }
          }),
          item.make()
        )
    }
  }

  // Over the line being edited when it's the same kind: an app set keeps its
  // d, a backup never published is replaced, a published one stays.
  function saveNew() {
    const text = mode === "public" ? title.value.trim() : ""
    if (mode === "public" && !text) return
    sync()
    const c = buildConfiguration({ ...selection(text), names: refs })
    if (mode === "private") c.d = ""
    const kind = mode === "public" ? CONFIG_KIND : BACKUP_KIND
    const was = editing
    if (was && was.saved.kind === kind) {
      if (kind === CONFIG_KIND) c.d = was.saved.d
      else if (!was.saved.event) {
        forgetSaved(was.saved.key)
        drop(was)
      }
    }
    reset(false)
    const saved = saveLocal(c, kind, ctx.account.getPubkey() ?? undefined)
    put(saved)
    const line = lines.get(saved.key)
    if (line) line.el.open = true
  }

  // A line (title, what it is, date) that opens to where it stands and what
  // it holds. A backup is decrypted the first time it opens.
  function line(saved: SavedConfig): Line {
    const label = document.createElement("span")
    label.className = "ui-item-label"
    const when = document.createElement("span")
    when.className = "backup-version-date"
    const what = badge(saved.kind === BACKUP_KIND ? "backup" : "app set")
    // One cell for the title and what it is: the row's line has three.
    const title = document.createElement("span")
    title.className = "config-line-title"
    title.append(label, " ", when)
    const el = openRow(configs, title, what)
    el.classList.add("backup-version")
    const body = document.createElement("div")
    body.className = "napp-perms backup-body"
    const head = document.createElement("div")
    head.className = "backup-version-head"
    const status = document.createElement("span")
    status.className = "backup-version-status"
    const controls = document.createElement("div")
    controls.className = "backup-version-actions"
    const l: Line = {
      el,
      label,
      when,
      status,
      controls,
      relays: details({ summary: "not published", fold: true, class: "config-published" }),
      viewSlot: document.createElement("span"),
      saved
    }
    head.append(status, controls)
    body.append(head, l.relays)
    el.appendChild(body)
    el.addEventListener("toggle", () => void decrypt(l))
    fill(l)
    return l
  }

  async function decrypt(l: Line) {
    const pubkey = ctx.account.getPubkey()
    const s = l.saved
    if (!l.el.open || s.tags || s.event?.pubkey !== pubkey) return
    try {
      const opened = await openBackup(s, pubkey)
      if (l.saved !== s) return
      l.saved = opened
      fill(l)
    } catch (err: any) {
      l.status.textContent = `couldn't decrypt it: ${err?.message || err}`
    }
  }

  function fill(l: Line) {
    const s = l.saved
    const c = configurationOf(s)
    l.label.textContent = c?.title || (s.kind === BACKUP_KIND ? "backup" : s.d)
    l.when.textContent = stamp(s.created_at)
    void where(l)
    const body = l.el.querySelector(".backup-body")!
    body.replaceChildren(body.children[0], l.relays)
    if (!c) {
      body.append(el("p", "backup-version-status", "decrypting…"))
      return
    }
    if (c.description) {
      const p = document.createElement("p")
      p.textContent = c.description
      body.appendChild(p)
    }
    body.append(...partsOf(c))
  }

  // What it holds, in the form's parts minus the ticks.
  function partsOf(c: Configuration): HTMLElement[] {
    const out: HTMLElement[] = []
    const apps = c.apps
    const bundles = c.bundles
    const nameOf = (addr: string) => appNameOf(addr, c.apps.find(a => a.addr === addr)?.name)
    const headOf = (addr: string) => appHeadOf(addr, c.apps.find(a => a.addr === addr)?.name)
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
            return { name: appHeadOf(a.addr, a.name), detail }
          })
        )
      )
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
            return { name: b.name, note: count(b.windows.length, "window"), detail }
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
        note: [
          defaults.length ? "install defaults" : "",
          granted ? count(granted, "app grant") : ""
        ]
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
    return out
  }

  function put(saved: SavedConfig) {
    const l = lines.get(saved.key)
    if (l) {
      if (saved.created_at >= l.saved.created_at) {
        l.saved = saved
        fill(l)
        void decrypt(l)
      }
    } else lines.set(saved.key, line(saved))
    order()
  }

  function drop(l: Line) {
    l.el.remove()
    lines.delete(l.saved.key)
    order()
  }

  // Where it stands, folded under the head: published to how many relays, or
  // not; inside, view (an app set's) and the publishing flow.
  function where(l: Line) {
    const s = l.saved
    l.status.textContent = ""
    l.controls.replaceChildren(
      button({ label: "apply", variant: "outline", onClick: () => void apply(l) }),
      button({ label: "edit", variant: "outline", onClick: () => void edit(l) }),
      button({ label: "delete", variant: "outline", onClick: () => void remove(l) })
    )
    l.relays.querySelector("summary")!.textContent = s.event
      ? `published (${s.relays.length})`
      : "not published"
    l.viewSlot.replaceChildren(
      ...(s.event && s.kind === CONFIG_KIND
        ? [button({ label: "view", variant: "outline", onClick: () => view(l.saved.event!) })]
        : [])
    )
    const key = `${s.key}:${s.created_at}`
    if (l.flowKey === key) return
    l.flowKey = key
    l.relays.querySelector(".ui-publish")?.remove()
    l.relays.append(
      publishFlow({
        relays: publishRelays(s.kind, s.event?.pubkey ?? s.pubkey ?? ctx.account.getPubkey() ?? undefined),
        done: s.relays,
        again: s.event ? "broadcast" : "retry",
        actions: [l.viewSlot],
        send: urls => sendLine(l, urls)
      })
    )
  }

  async function sendLine(l: Line, urls: string[]): Promise<Record<string, PublishAnswer>> {
    const pubkey = await requireAccount({
      nappId: "__settings__",
      what: l.saved.kind === BACKUP_KIND ? "publish a backup" : "publish an app set"
    })
    if (!pubkey) throw new Error("no key to sign with")
    if (l.saved.pubkey && l.saved.pubkey !== pubkey) throw new Error("saved by another account")
    const { saved, outcomes } = await sendSaved(l.saved, pubkey, urls, t => (l.status.textContent = t))
    put(saved)
    return Object.fromEntries(outcomes.map(o => [o.relay, { ok: o.ok, error: o.reason }]))
  }

  // Confirmed first. A published one is asked to be deleted where it is;
  // the relays that refused are named after.
  async function remove(l: Line) {
    const s = l.saved
    const what = s.kind === BACKUP_KIND ? "backup" : "app set"
    const ok = await openDialog<boolean>({
      title: `Delete ${configurationOf(s)?.title || s.d || `this ${what}`}?`,
      body: paragraphs(
        s.event
          ? ["It goes from here, and its relays are asked to delete it."]
          : ["It goes from here. It was never published."]
      ),
      actions: [
        { label: "cancel", value: false, variant: "outline" },
        { label: "delete", value: true, variant: "danger", autofocus: true }
      ],
      dismissValue: false
    })
    if (!ok) return
    let pubkey = ctx.account.getPubkey()
    if (s.event) {
      pubkey = await requireAccount({ nappId: "__settings__", what: `delete ${what === "backup" ? "a backup" : "an app set"}` })
      if (!pubkey) return
      if (s.event.pubkey !== pubkey) {
        l.status.textContent = "published by another account"
        return
      }
    }
    try {
      const outcomes = await deleteSaved(s, pubkey ?? "", t => (l.status.textContent = t))
      drop(l)
      const refused = outcomes.filter(o => !o.ok)
      if (refused.length) {
        await openDialog<boolean>({
          title: "Deleted, apart from",
          body: paragraphs([
            "These relays didn't take the deletion:",
            ...refused.map(o => `${o.relay}: ${o.reason}`)
          ]),
          actions: [{ label: "ok", value: true, variant: "primary", autofocus: true }],
          dismissValue: true
        })
      }
    } catch (err: any) {
      l.status.textContent = `delete failed: ${err?.message || err}`
    }
  }


  // Newest first, after "new configuration".
  function order() {
    const sorted = [...lines.values()].sort((a, b) => b.saved.created_at - a.saved.created_at)
    sorted.forEach((l, i) => {
      const at = configs.children[i + 1]
      if (at !== l.el) configs.insertBefore(l.el, at ?? null)
    })
    none.hidden = sorted.length > 0
  }

  // Asked on mount, on every login and every time the section opens: a relay
  // slow the first time is asked again. The lines found stay; another
  // account's go.
  let loads = 0
  let loadedFor: string | null = null
  async function load() {
    const pubkey = ctx.account.getPubkey()
    const n = ++loads
    if (pubkey !== loadedFor) {
      for (const l of lines.values()) l.el.remove()
      lines.clear()
      loadedFor = pubkey
    }
    for (const s of listSaved()) if (!s.pubkey || s.pubkey === pubkey) put(s)
    order()
    if (!pubkey) return
    if (!lines.size) none.textContent = "looking for configurations…"
    try {
      const events = await fetchOwnConfigurations(pubkey)
      if (n !== loads) return
      for (const e of events) {
        const s = keepFetched(e)
        if (s) put(s)
      }
    } catch (err: any) {
      ctx.setStatus(`Couldn't look for configurations: ${err?.message || err}`)
    } finally {
      if (n === loads) none.textContent = "no configurations found"
    }
  }

  // The icon, then the name with "<type> from <author>" under it. An app not
  // installed here has no icon to show.
  function appHeadOf(addr: string, petname?: string): HTMLElement {
    const nappId = nappIdOf(addr)
    if (ctx.isInstalled(nappId)) return appHead(nappId)
    const [kind, pubkey, ...d] = addr.split(":")
    return headLine(undefined, {
      title: petname || d.join(":"),
      author: pubkey,
      authorLabel: null,
      type: persist.classifyEvent(Number(kind))
    })
  }

  function appNameOf(addr: string, petname?: string): HTMLElement {
    const nappId = nappIdOf(addr)
    if (ctx.isInstalled(nappId)) return nappNameEl(nappId)
    const [, pubkey, ...d] = addr.split(":")
    return nameEl(petname || d.join(":"), pubkey)
  }

  // Confirmed first; the current setup kept as the backup "before apply"; then
  // the configuration put in place and the launcher reloaded into it.
  // Its configuration, a backup decrypted first.
  async function opened(l: Line): Promise<Configuration | null> {
    const pubkey = ctx.account.getPubkey()
    if (!l.saved.tags) {
      if (l.saved.event?.pubkey !== pubkey) {
        l.status.textContent = "this backup is another account's"
        return null
      }
      l.status.textContent = "decrypting…"
      try {
        l.saved = await openBackup(l.saved, pubkey)
        fill(l)
      } catch (err: any) {
        l.status.textContent = `couldn't decrypt it: ${err?.message || err}`
        return null
      }
    }
    return configurationOf(l.saved)
  }

  // The form again, ticked as the configuration has it. What it holds that
  // isn't here any more can't be shown, and goes when it's saved.
  async function edit(l: Line) {
    const c = await opened(l)
    if (!c) return
    reset(false)
    editing = l
    createLabel.textContent = `edit ${l.label.textContent}`
    mode = l.saved.kind === BACKUP_KIND ? "private" : "public"
    modeTabs.select(mode)
    title.value = c.title ?? ""
    ready()
    sync()
    const appAddr = new Map(configurableApps().map(a => [a.nappId, addrFor(a)]))
    const apps = new Set(c.apps.map(a => a.addr))
    const stored = new Set(c.storage.map(s => s.addr))
    const has: Record<PartName, (id: string) => boolean> = {
      apps: id => apps.has(appAddr.get(id) ?? ""),
      spaces: id => c.bundles.some(b => b.id === bundleId(id)),
      handlers: id => c.handlers.some(h => h.action === id),
      settings: id =>
        id === "theme"
          ? !!c.theme
          : c.installDefaults.length > 0 || c.apps.some(a => a.grants.length > 0),
      permissions: id => (id === "napplet" ? c.nappletPermissions : c.permissions).length > 0,
      relays: id => c.relayAuth.some(r => (id === "auth" ? !r.relay : !!r.relay)),
      data: id => stored.has(appAddr.get(id) ?? "")
    }
    // Changed where it isn't the defaults as they are now. A napp's identity
    // rows go with read, as the rows show them.
    for (const { set } of PERM_SETS) {
      const list = set === "napplet" ? c.nappletPermissions : c.permissions
      const keys = capabilityRows(set === "napplet").map(r => r.name)
      const of = new Map(
        keys.map(k => [k, list.find(p => p.capability === k)?.decision ?? defaultOf(set, k)])
      )
      if (set === "napp" && of.get("identity") === "deny") {
        for (const k of persist.IDENTITY_ROWS) of.set(k, "deny")
      }
      if (keys.every(k => of.get(k) === defaultOf(set, k))) continue
      changing.add(set)
      chosen.set(set, {
        off: keys.filter(k => of.get(k) === "deny"),
        ask: keys.filter(k => of.get(k) === "ask")
      })
    }
    for (const [part, models] of modelsOf) {
      for (const m of models) picks.set(`${part}\n${m.id}`, { on: has[part](m.id), touched: true })
    }
    const remembered = rememberedPicks()
    for (const app of configurableApps()) {
      const had = c.apps.find(a => a.addr === appAddr.get(app.nappId))
      if (app.defaultAction && !had?.action) actionsOff.add(`action\n${app.nappId}`)
      for (const r of remembered.get(app.nappId) ?? []) {
        if (!had?.handlers.some(h => h.action === r.action)) actionsOff.add(`pick\n${app.nappId}\n${r.action}`)
      }
    }
    sync()
    create.open = true
    create.scrollIntoView({ block: "start" })
  }

  let applying = false
  async function apply(l: Line) {
    if (applying) return
    const c = await opened(l)
    if (!c) return
    const saving = !nothingToKeep()
    const ok = await openDialog<boolean>({
      title: `${c.title || c.d || "backup"} ${l.saved.kind === BACKUP_KIND ? "backup" : "app set"}`,
      body: applySummary(c),
      actions: [
        { label: "cancel", value: false, variant: "outline" },
        { label: "apply", value: true, variant: "primary", autofocus: true }
      ],
      dismissValue: false
    })
    if (!ok) return
    applying = true
    const say = (text: string) => {
      l.status.textContent = text
    }
    // The new apps' grants on one screen, before anything changes.
    const toGrant = appsToGrant(c)
    if (toGrant.length && !(await ctx.grantApps(c.title || c.d || "backup", toGrant))) {
      applying = false
      say("not applied")
      return
    }
    try {
      if (saving) saveCurrent(BEFORE_APPLY, ctx.theme.get(), ctx.account.getPubkey() ?? undefined)
      const { failed, finish } = await applyConfiguration(c, {
        install: (naddr, version) => ctx.install(naddr, { launch: false, version }),
        updateTo: (naddr, version) => ctx.updateToVersion(naddr, version),
        granted: new Set(toGrant.map(a => a.nappId)),
        setTheme: choice => ctx.theme.set(choice),
        onStep: say
      })
      if (failed.length) {
        await openDialog<boolean>({
          title: "Applied, apart from",
          body: paragraphs([
            "These apps couldn't be installed, so their windows are left out:",
            ...failed.map(f => `${f.name}: ${f.reason}`)
          ]),
          actions: [{ label: "reload", value: true, variant: "primary", autofocus: true }],
          dismissValue: true
        })
      }
      finish()
      location.reload()
    } catch (err: any) {
      say(`apply failed: ${err?.message || err}`)
      applying = false
    }
  }

  function applySummary(c: Configuration): HTMLElement {
    const lines: string[] = []
    const missing = c.apps.filter(a => !ctx.isInstalled(nappIdOf(a.addr)))
    const counts = (["nsite", "napp", "napplet"] as const)
      .map(t => [t, missing.filter(a => persist.classifyEvent(a.kind) === t).length] as const)
      .filter(([, k]) => k > 0)
      .map(([t, k]) => plural(k, t))
    if (counts.length) {
      lines.push(
        `Installs ${counts.length > 1 ? `${counts.slice(0, -1).join(", ")} and ${counts.at(-1)}` : counts[0]}.`
      )
    }
    const here = new Set(persist.listSpaces().map(s => s.id))
    const names = (bs: Configuration["bundles"]) => bs.map(b => b.name).join(", ")
    const added = c.bundles.filter(b => !here.has(b.id))
    const replaced = c.bundles.filter(b => here.has(b.id))
    const adds = added.length ? `adds ${plural(added.length, "space")}` : ""
    const replaces = replaced.length ? `replaces ${names(replaced)}` : ""
    const spaces = [adds, replaces].filter(Boolean).join(" and ")
    if (spaces) lines.push(`${spaces[0].toUpperCase()}${spaces.slice(1)}.`)
    if (c.storage.length) lines.push("Writes napplet data.")
    return paragraphs(lines)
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

  function part(name: PartName): Part {
    const el = document.createElement("div")
    el.className = "napp-perms-app share-app"
    const head = document.createElement("label")
    head.className = "share-head"
    const tick = check({ checked: true })
    head.append(tick, sectionHead({ title: PART_LABELS[name] }))
    const list = document.createElement("div")
    list.className = "share-actions"
    el.append(head, list)
    const p: Part = { name, el, tick, list, rows: new Map() }
    // Every row goes in or out, hidden ones too: a row the other tab or an
    // unticked type hides follows when it shows again.
    tick.addEventListener("change", () => {
      for (const id of p.rows.keys()) {
        const pick = pickOf(name, id)
        pick.on = tick.checked
        pick.touched = true
      }
      sync()
    })
    return p
  }

  function row(p: Part, id: string): Row {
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
    const r: Row = { row, tick, name, nameText: "", note, detail }
    tick.addEventListener("change", () => {
      const pick = pickOf(p.name, id)
      pick.on = tick.checked
      pick.touched = true
      sync()
    })
    p.rows.set(id, r)
    return r
  }

  // Keyed and in place. Details are filled after, once the payload names are
  // known.
  const modelsOf = new Map<PartName, RowModel[]>()
  function place(part: PartName, models: RowModel[], fallback: (m: RowModel) => boolean) {
    modelsOf.set(part, models)
    for (const m of models) {
      const key = `${part}\n${m.id}`
      const pick = picks.get(key)
      if (!pick) picks.set(key, { on: fallback(m), touched: false })
      else if (!pick.touched) pick.on = fallback(m)
    }
    const p = parts[part]
    const keep = new Set(models.map(m => m.id))
    for (const [id, r] of p.rows) {
      if (keep.has(id)) continue
      r.row.remove()
      p.rows.delete(id)
    }
    models.forEach((m, i) => {
      const r = p.rows.get(m.id) ?? row(p, m.id)
      if (p.list.children[i] !== r.row) p.list.insertBefore(r.row, p.list.children[i] ?? null)
      if (r.nameText !== m.nameText) {
        r.nameText = m.nameText
        r.name.replaceChildren(m.name())
      }
      if (r.note.textContent !== m.note) r.note.textContent = m.note
      r.row.hidden = m.hidden
    })
    // A part with nothing to show is left out.
    p.el.hidden = !models.some(m => !m.hidden)
  }

  // The ticks as the picks say.
  function paint() {
    for (const p of Object.values(parts)) {
      for (const [id, r] of p.rows) r.tick.checked = pickOf(p.name, id).on
      const open = [...p.rows.values()].filter(r => !r.row.hidden)
      const ticked = open.filter(r => r.tick.checked).length
      p.tick.checked = open.length > 0 && ticked === open.length
      p.tick.indeterminate = ticked > 0 && ticked < open.length
    }
  }

  // The rows, the payloads more than one ticked action carries, then each
  // row's actions, by name where their payload has one.
  function sync() {
    const appList = configurableApps()
    const typeOf = new Map(appList.map(a => [a.nappId, persist.classifyInstalled(a)]))
    const kept = (nappId: string) => types.has(typeOf.get(nappId)!)
    // An app taken out leaves its windows, handlers and data with it.
    const taken = (nappId: string) => kept(nappId) && (picks.get(`apps\n${nappId}`)?.on ?? true)
    // An app set is public: grants, relay choices and napplet data stay out.
    const open = mode === "public"

    const spaceList = persist.listSpaces().filter(s => !s.ephemeral)
    const windowsOf = new Map<string, NappWindowState[]>()
    for (const s of spaceList) {
      windowsOf.set(
        s.id,
        persist.getSpaceOpen(s.id).filter(w => !w.system && typeOf.has(w.nappId) && taken(w.nappId))
      )
    }
    const defaults = configurableDefaults()
    const withData = appsWithData()
    const relayCount = ctx.relayAuth.decisions().length

    const byName = (a: ConfigAction): ConfigAction => {
      const ref = a.payload == null ? undefined : refs.get(JSON.stringify(a.payload))
      return ref ? { ...a, ref } : a
    }
    const remembered = rememberedPicks()

    place(
      "apps",
      appList.map(app => ({
        id: app.nappId,
        nameText: nappNameText(app.nappId),
        name: () => appHead(app.nappId),
        note: "",
        hidden: !kept(app.nappId),
        fill: detail => {
          const action = defaultActionOf(app)
          setLines(detail, [
            ...(action ? [pickItem(`action\n${app.nappId}`, actionItem(byName(action)))] : []),
            ...(remembered.get(app.nappId) ?? []).map(h =>
              pickItem(
                `pick\n${app.nappId}\n${h.action}`,
                handlerItem(h.action, nappNameText(h.nappId), () => nappNameEl(h.nappId))
              )
            )
          ])
        }
      })),
      () => true
    )
    place(
      "spaces",
      spaceList.map(s => ({
        id: s.id,
        nameText: s.name,
        name: () => document.createTextNode(s.name),
        note: count(windowsOf.get(s.id)!.length, "window"),
        hidden: false,
        fill: detail => {
          detail.classList.add("config-windows")
          setWindows(
            detail,
            windowsOf.get(s.id)!.map(w => ({
              key: w.instanceId,
              nameText: nappNameText(w.nappId),
              name: () => appHead(w.nappId),
              actions: windowActions(w).map(byName)
            }))
          )
        }
      })),
      // An empty space starts unticked.
      m => windowsOf.get(m.id)!.length > 0
    )
    place(
      "handlers",
      defaults.map(({ action, nappId }) => ({
        id: action,
        nameText: `${nappId}\n${nappNameText(nappId)}`,
        name: () => handlerLabel(action, nappNameEl(nappId)),
        note: "",
        hidden: !taken(nappId)
      })),
      () => true
    )
    place(
      "settings",
      [
        { id: "theme", note: ctx.theme.get(), hidden: false },
        { id: "grants", note: "install defaults · per app", hidden: open || types.size === 0 }
      ].map(({ id, note, hidden }) => ({
        id,
        nameText: id,
        name: () => document.createTextNode(id),
        note,
        hidden
      })),
      () => true
    )
    // An app set's: a backup's grants row has the defaults already. napps
    // while nsites or napps are kept, napplets while napplets are.
    const setKept = { napp: types.has("nsite") || types.has("napp"), napplet: types.has("napplet") }
    place(
      "permissions",
      PERM_SETS.map(({ set, label }) => ({
        id: set,
        nameText: label,
        name: () => document.createTextNode(label),
        note: "",
        hidden: !open || !setKept[set],
        fill: detail => fillPermissions(set, detail)
      })),
      () => false
    )
    place(
      "relays",
      [
        { id: "auth", label: "always authenticate", note: ctx.relayAuth.getAuto() ? "on" : "off" },
        { id: "decisions", label: "per-relay decisions", note: String(relayCount) }
      ].map(({ id, label, note }) => ({
        id,
        nameText: label,
        name: () => document.createTextNode(label),
        note,
        hidden: open
      })),
      () => true
    )
    place(
      "data",
      withData.map(({ nappId, keys }) => ({
        id: nappId,
        nameText: nappNameText(nappId),
        name: () => appHead(nappId),
        note: count(keys, "key"),
        hidden: open || !taken(nappId)
      })),
      () => true
    )
    paint()
    syncNamed()
    for (const [part, models] of modelsOf) {
      const rows = parts[part].rows
      for (const m of models) if (m.fill && !m.hidden) m.fill(rows.get(m.id)!.detail)
    }
  }

  // A capability's decision on a line: as changed, else the default.
  function decisionOf(set: PermSet, capability: string): Decision {
    const d = changing.has(set) && chosen.get(set)
    return d ? decisionIn(d, capability) : defaultOf(set, capability)
  }

  // The line as the form has it: ticked, its link, and under it either where
  // the defaults aren't allow or the rows as changed. Unticked, the name only.
  function fillPermissions(set: PermSet, detail: HTMLElement) {
    const line = permLine(set, detail)
    const on = pickOf("permissions", set).on
    const changed = changing.has(set)
    const how = changed ? "use current defaults" : "change"
    if (line.how.textContent !== how) line.how.textContent = how
    line.how.hidden = !on
    detail.hidden = !on || !changed
    const note = changed ? "" : notAllowed(set)
    if (line.note.textContent !== note) line.note.textContent = note
    line.note.hidden = !on || !note
    const d = chosen.get(set)
    if (!changed || !d || line.shows === d) return
    line.shows = d
    line.rows.replaceChildren(
      defaultsRows(set === "napplet", d, next => {
        chosen.set(set, next)
        line.shows = next
        tickLine(set)
      })
    )
  }

  // Picking anything on a line ticks it.
  function tickLine(set: PermSet) {
    const pick = pickOf("permissions", set)
    pick.on = true
    pick.touched = true
    sync()
  }

  // Change starts from the defaults as they are; current defaults drops what
  // was changed.
  function permLine(set: PermSet, detail: HTMLElement): PermLine {
    const had = permLines.get(set)
    if (had) return had
    const how = button({
      variant: "link",
      onClick: () => {
        if (!changing.has(set)) {
          changing.add(set)
          chosen.set(set, persist.getInstallDefaults(set === "napplet"))
        } else {
          changing.delete(set)
          chosen.delete(set)
        }
        tickLine(set)
      }
    })
    const note = overline("")
    const rows = el("div")
    const row = detail.parentElement!
    row.classList.add("config-permission")
    row.insertBefore(how, detail)
    row.insertBefore(note, detail)
    detail.append(rows)
    const line: PermLine = { how, note, rows }
    permLines.set(set, line)
    return line
  }

  // A name field per payload more than one ticked action carries, kept while
  // it is; a new one named after its first action. Then the names they go
  // by: the field's, cleaned, or the action's, one of each.
  function syncNamed() {
    const repeats = repeatedPayloads(buildConfiguration(selection("")))
    for (const [json, n] of named) {
      if (repeats.has(json)) continue
      n.row.remove()
      named.delete(json)
    }
    const taken = new Set([...named.values()].map(n => cleanName(n.input.value)))
    let i = 0
    for (const [json, p] of repeats) {
      let n = named.get(json)
      if (!n) {
        const value = uniqueName(cleanName(p.action) || "payload", taken)
        taken.add(value)
        n = namedRow(p.payload, p.action, value)
        named.set(json, n)
      }
      if (namedList.children[i] !== n.row)
        namedList.insertBefore(n.row, namedList.children[i] ?? null)
      i++
    }
    if (!repeats.size) namedPart.remove()
    else if (!namedPart.isConnected) createBody.appendChild(namedPart)

    const used = new Set<string>()
    refs = new Map()
    for (const json of repeats.keys()) {
      const n = named.get(json)!
      const name = uniqueName(cleanName(n.input.value) || cleanName(n.action) || "payload", used)
      used.add(name)
      refs.set(json, name)
    }
  }

  function namedRow(payload: unknown, action: string, value: string): Named {
    const field = input({ value, spellcheck: false })
    field.setAttribute("aria-label", "payload name")
    field.addEventListener("input", sync)
    const row = el(
      "div",
      "share-action",
      el("div", "share-action-head", field),
      el("div", "config-detail", payloadLine(payload, action))
    )
    return { row, input: field, action }
  }

  sync()
  order()
  // Only while the form shows: a sync builds the whole configuration.
  const syncShown = () => {
    if (section.open && create.open) sync()
  }
  section.addEventListener("toggle", syncShown)
  section.addEventListener("toggle", () => {
    if (section.open) void load()
  })
  create.addEventListener("toggle", syncShown)
  // Closed while editing: it opens as a new one next time.
  create.addEventListener("toggle", () => {
    if (!create.open && editing) reset(false)
  })
  const unsubApps = ctx.apps.subscribe(syncShown)
  // Windows open, close and move on while the form is up.
  const unsubSpaces = persist.subscribeSpaces(syncShown)
  // Defaults set and picks remembered, in settings' actions.
  const unsubRoutes = routes.subscribe(syncShown)
  const unsubTheme = ctx.theme.subscribe(syncShown)
  const unsubRelays = ctx.relayAuth.subscribe(syncShown)
  void load()
  const unsubAccount = ctx.account.subscribe(() => void load())

  return {
    el: section,
    unmount() {
      unsubApps()
      unsubSpaces()
      unsubRoutes()
      unsubTheme()
      unsubRelays()
      unsubAccount()
    }
  }
}

// A capability's install default for new napps or napplets.
function defaultOf(set: PermSet, capability: string): Decision {
  return decisionIn(persist.getInstallDefaults(set === "napplet"), capability)
}

// Unticked is deny, ticked asks where its ask box is ticked, else allow.
function decisionIn(d: persist.InstallDefaults, capability: string): Decision {
  if (d.off.includes(capability)) return "deny"
  return ASKABLE.has(capability) && d.ask.includes(capability) ? "ask" : "allow"
}

// "decrypt deny, write ask": where a line's decisions aren't allow, the
// install defaults' when none are given.
function notAllowed(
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

function appHead(nappId: string): HTMLElement {
  return headLine(nappIcon(nappId), nappName(nappId))
}

function headLine(
  icon: HTMLElement | undefined,
  napp: Pick<NappName, "title" | "author" | "authorLabel" | "type">
): HTMLElement {
  return el(
    "span",
    "config-app",
    ...(icon ? [icon] : []),
    el("strong", "", napp.title),
    " ",
    nappByline(napp)
  )
}

type WindowItem = { key: string; nameText: string; name: () => Node; actions: ConfigAction[] }
type WindowLine = { el: HTMLElement; name: HTMLElement; nameText: string; actions: HTMLElement }
const windowLines = new WeakMap<HTMLElement, Map<string, WindowLine>>()

function windowBox(): HTMLElement {
  const box = document.createElement("div")
  box.className = "config-detail config-windows"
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
    setLines(l.actions, item.actions.map(actionItem))
    if (box.children[i] !== l.el) box.insertBefore(l.el, box.children[i] ?? null)
  })
}

// A line each, made again only when its key changes.
type LineItem = { key: string; make: () => HTMLElement }
const lineKeys = new WeakMap<Element, string>()
function setLines(box: HTMLElement, items: LineItem[]) {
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

function actionItem(a: ConfigAction): LineItem {
  return {
    key: `action\n${a.name}\n${a.ref ?? ""}\n${JSON.stringify(a.payload)}`,
    make: () => actionLine(a)
  }
}

// Where an action the app sends goes. nameText tells one target's name from
// the next.
function handlerItem(action: string, nameText: string, name: () => Node): LineItem {
  return {
    key: `handler\n${action}\n${nameText}`,
    make: () => el("div", "config-action", handlerLabel(action, name()))
  }
}

// "<action> → <napp>"
function handlerLabel(action: string, name: Node): HTMLElement {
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
function payloadLine(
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

// A name a payload can go by ([A-Za-z0-9_-]), "" when nothing is left.
function cleanName(v: string): string {
  return v
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

function uniqueName(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base
  let n = 2
  while (taken.has(`${base}-${n}`)) n++
  return `${base}-${n}`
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

const BEFORE_APPLY = "before apply"

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`
}

function paragraphs(lines: string[]): HTMLElement {
  return el("div", "", ...lines.map(t => el("p", "", t)))
}
