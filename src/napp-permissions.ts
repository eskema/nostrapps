// The per-napp permission screen. Shown before an app first runs and re-openable
// from an app card. It turns the app's `requires` declarations into the single
// granted `domains` list — nothing is serviced or reachable until it's ticked —
// and the rows that still ask each time (permissions.ts). A new install starts
// from the defaults set in Settings.
// The capability rows use the design-system item list (the relays-napp look).
// A share link opens several apps at once; promptSharedSpace lists them on one
// screen with a single set of grants for every app the link runs.
import { openDialog } from "./dialog.js"
import { appIcon, type AppIconSize, button, check, input, radio, tabs } from "./system-napps/ui.js"
import { nameEl, nappNameEl } from "./napp-name.js"
import { ASKABLE } from "./permissions.js"
import { getInstallDefaults, setInstallDefaults, type InstallDefaults } from "./persistence.js"
import type { NappPolicy } from "./types.js"

// Title + short description per grantable capability. Keys are the requires
// domain names. `ui` isn't here — it's auto-granted and only named in the
// summary line, never a toggle.
const CAP_INFO: Record<string, { title: string; desc: string }> = {
  // A napplet's: NAP identity is read only.
  identity: { title: "identity", desc: "knows who you are" },
  theme: { title: "theme", desc: "matches your colors" },
  storage: { title: "storage", desc: "keeps its own data" },
  resource: { title: "resource", desc: "loads files via the launcher" },
  relay: { title: "relay", desc: "reads and posts events" },
  outbox: { title: "outbox", desc: "finds the right relays for you" },
  common: { title: "common", desc: "looks up profiles, follows, reacts and reports" },
  inc: { title: "inc", desc: "talks to other open napplets" },
  link: { title: "link", desc: "opens links in new tabs" },
  config: { title: "config", desc: "settings you edit in the launcher" },
  // Napps only (no NAP domain): napp.dev.installLocal.
  dev: { title: "dev", desc: "installs and replaces local apps from files it makes" }
}

// A napp's identity rows, under one heading: read is the `identity` grant, and
// the others need it.
const IDENTITY_INFO: Record<string, { title: string; desc: string }> = {
  identity: { title: "read", desc: "knows who you are and reads nostrdb" },
  write: { title: "write", desc: "signs and publishes as you" },
  encrypt: { title: "encrypt", desc: "encrypts messages as you" },
  decrypt: { title: "decrypt", desc: "reads your encrypted messages" }
}
const IDENTITY_GROUP = Object.keys(IDENTITY_INFO)

// Grantable rows are the NAP domains.
const CAP_ORDER = [
  "identity",
  "theme",
  "storage",
  "resource",
  "relay",
  "outbox",
  "common",
  "inc",
  "link",
  "config"
]

// The rows a new napp's or napplet's install screen has, as it shows them.
export function capabilityRows(
  napplet: boolean
): Array<{ name: string; title: string; desc: string }> {
  return defaultsKeys(napplet).map(name => ({
    name,
    ...(!napplet && IDENTITY_INFO[name] ? IDENTITY_INFO[name] : CAP_INFO[name])
  }))
}

function defaultsKeys(napplet: boolean): string[] {
  return napplet ? CAP_ORDER : [...IDENTITY_GROUP, "link", "dev"]
}

// Everything the launcher can actually provide: the NAP domains we implement,
// plus the launcher-local ones (ui auto-granted, network always open).
const SUPPORTED_REQUIRES = new Set([...CAP_ORDER, ...IDENTITY_GROUP, "ui", "network", "dev"])

// The subset of a napp's declared `requires` this launcher doesn't implement —
// features that will silently not work. Shared with the Apps window so the card
// and detail view can flag them.
export function unsupportedRequires(domains: string[]): string[] {
  return [...new Set(domains.filter(d => d && !SUPPORTED_REQUIRES.has(d)))]
}

export interface PolicyPromptOpts {
  title: string
  // A ready-to-use src: a data:/http(s): icon, or a path on an origin that is
  // already serving (an installed app). NOT a raw manifest icon value — those
  // need resolving first, see nsite/icon.ts.
  icon?: string
  // The icon's bytes, for the install screens: they run before the napp's origin
  // serves anything, so its own files can only be shown from memory. Preferred
  // over `icon` when both are given.
  iconBlob?: Blob
  // What this app is — "nsite" | "napp" | "napplet" — shown next to the name.
  type?: string
  // Who published it, for the "<title> from <author>" line the queue shows a
  // waiting grant as. Only apps carrying a manifest have one.
  author?: string | null
  // Ambiguous load (a lone index.html): show an nsite/napplet toggle instead
  // of the static type, with `type` pre-selected. The choice is returned on
  // the resolved policy as `type`.
  chooseType?: boolean
  // Capability domains the napp declared via `requires` (a napplet: R and O).
  declaredDomains: string[]
  // The declared ones a napplet can do without (its O tags): listed apart,
  // never flagged when this launcher can't provide them.
  optionalDomains?: string[]
  // Existing policy when editing; absent on a fresh grant.
  current?: NappPolicy
  // "install" without placement: an install that opens nothing (a restore),
  // so its one button says install, not open.
  mode?: "install" | "edit"
  // An install: where the app opens once granted — the spaces to pick from,
  // the current one preselected, or a new one — or nowhere, installed only.
  // Absent, the screen grants and nothing more (a dev app, a temp one, an edit).
  placement?: { spaces: Array<{ id: string; name: string }>; current: string }
  // A dev napp replacing the files of an app it didn't install: its id. The
  // screen names it, `current` pre-ticks the grants, and it confirms with
  // Replace.
  replacedBy?: string
}

// Resolves to the granted policy (plus the chosen `type` when chooseType was
// set, and with placement the space to open in as `spaceId` — NEW_SPACE for a
// new one, null for install only), or null if the user cancelled/dismissed.
export type GrantedPolicy = NappPolicy & { type?: string; spaceId?: string | null }
export function promptNappPolicy(opts: PolicyPromptOpts): Promise<GrantedPolicy | null> {
  const edit = opts.mode === "edit"
  return openDialog<GrantedPolicy | null>({
    dismissValue: null,
    class: "napp-perms-dialog",
    queue: {
      kind: opts.replacedBy ? "replace" : edit ? "permissions" : "install",
      name: nameEl(opts.title, opts.author),
      // Undecided while the screen is still asking which it is.
      type: opts.chooseType ? undefined : opts.type
    },
    build: resolve => {
      const wrap = document.createElement("div")
      wrap.className = "napp-perms"
      const section = policySection(opts)
      const place = opts.placement ? placementRow(opts.placement) : null
      const actions = actionRow(
        resolve,
        opts.replacedBy ? "Replace" : edit ? "Save" : opts.mode === "install" ? "Install" : "Open",
        () => (place ? { ...section.read(), spaceId: place.read() } : section.read())
      )
      if (place) {
        // "Open" is the wrong word for an install that opens nothing.
        const primary = actions.lastElementChild as HTMLButtonElement
        place.onChange = () => (primary.textContent = place.read() ? "Open" : "Install")
      }
      wrap.append(section.el, ...(place ? [place.el] : []), actions)
      return wrap
    }
  })
}

// The space id an install picks to open in a space made for it.
export const NEW_SPACE = "__new__"

// The install screen's "open after install" toggle, a grant row like the ones
// above it, with a tab per space under it (the current one selected) and one
// for a new space, hidden while unticked. read(): the space's id, NEW_SPACE,
// or null for install only.
function placementRow(p: { spaces: Array<{ id: string; name: string }>; current: string }) {
  const el = document.createElement("div")
  el.className = "napp-perms-place"
  let chosen = p.current
  const where = tabs({
    class: "napp-perms-place-tabs",
    items: [...p.spaces, { id: NEW_SPACE, name: "+ new space" }].map(s => ({
      value: s.id,
      label: s.name
    })),
    active: chosen,
    onChange: id => (chosen = id)
  })
  const box = check({
    checked: true,
    onChange: on => {
      where.hidden = !on
      out.onChange()
    }
  })
  const out = { el, read: () => (box.checked ? chosen : null), onChange: () => {} }
  el.append(permRow(box, "open after install"), where)
  return out
}

export interface SharedAppPrompt {
  // What the returned grant is keyed by (the temp id of a not-yet-installed app).
  key: string
  title: string
  icon?: string
  iconBlob?: Blob
  type?: string
  // Already installed: listed for the record, its own grants stay.
  installed: boolean
  declaredDomains: string[]
  optionalDomains?: string[]
  // What the link will send this app, and whether the app handles that action.
  actions: Array<{ name: string; payload: string; supported: boolean }>
}

// The share-link screen, built from the share screen's parts so the two read
// alike: "open <name>" (editable — one the user already has is refused, since
// a kept space would sit beside its namesake), then every app the link opens
// with the actions it will receive and, for one not installed yet, its own
// capability rows — apps want very different things. Resolves to the name and
// the grants keyed by `key`, or null if cancelled.
export function promptSharedSpace(opts: {
  name: string
  // Names of the spaces the user has, which the new one can't take.
  taken: string[]
  apps: SharedAppPrompt[]
}): Promise<{ name: string; policies: Map<string, NappPolicy> } | null> {
  const taken = new Set(opts.taken.map(n => n.trim().toLowerCase()))
  return openDialog<{ name: string; policies: Map<string, NappPolicy> } | null>({
    dismissValue: null,
    class: "napp-perms-dialog",
    queue: { kind: "share link", name: opts.name },
    build: resolve => {
      const wrap = document.createElement("div")
      wrap.className = "napp-perms"

      const title = document.createElement("label")
      title.className = "share-title-row"
      const lead = document.createElement("span")
      lead.className = "share-title-lead"
      lead.textContent = "open"
      const name = input({ value: opts.name, spellcheck: false })
      title.append(lead, name)
      const note = document.createElement("p")
      note.className = "napp-perms-unsupported"
      note.hidden = true
      wrap.append(title, note)

      const sections = new Map<string, PolicySection>()
      for (const app of opts.apps) {
        const el = document.createElement("div")
        el.className = "napp-perms-app share-app"
        const type = app.installed ? [app.type, "installed"].filter(Boolean).join(" · ") : app.type
        const head = sectionHead({ ...app, type, iconSize: "s" })
        head.querySelector(".napp-perms-name")?.classList.add("ui-title")
        el.appendChild(head)
        if (app.actions.length) el.appendChild(frozenActions(app.actions))
        if (!app.installed) {
          // Its own rows, under its actions. Nothing is installed until the
          // space is kept; the grant is the temp app's until then.
          const section = policySection(
            {
              title: "",
              declaredDomains: app.declaredDomains,
              optionalDomains: app.optionalDomains,
              type: app.type
            },
            null
          )
          sections.set(app.key, section)
          el.appendChild(section.el)
        }
        wrap.appendChild(el)
      }

      wrap.appendChild(
        actionRow(resolve, "Open", () => {
          const chosen = name.value.trim() || opts.name
          if (taken.has(chosen.toLowerCase())) {
            note.textContent = `You already have a space named "${chosen}" — pick another name.`
            note.hidden = false
            name.focus()
            return undefined
          }
          return { name: chosen, policies: new Map([...sections].map(([k, s]) => [k, s.read()])) }
        })
      )
      return wrap
    }
  })
}

// The apps a configuration installs, granted on one screen: each with its
// own rows, ticked as the configuration says or else as the install defaults
// do. Resolves to the grants keyed by `key`, or null if cancelled.
export function promptAppGrants(opts: {
  title: string
  apps: Array<Omit<SharedAppPrompt, "installed" | "actions"> & { author?: string; current?: NappPolicy }>
}): Promise<Map<string, NappPolicy> | null> {
  return openDialog<Map<string, NappPolicy> | null>({
    dismissValue: null,
    class: "napp-perms-dialog",
    queue: { kind: "configuration", name: opts.title },
    build: resolve => {
      const wrap = document.createElement("div")
      wrap.className = "napp-perms"
      const title = document.createElement("div")
      title.className = "share-title-row"
      const lead = document.createElement("span")
      lead.className = "share-title-lead"
      lead.textContent = "install"
      title.append(lead, opts.title)
      wrap.appendChild(title)
      const sections = new Map<string, PolicySection>()
      for (const app of opts.apps) {
        const el = document.createElement("div")
        el.className = "napp-perms-app share-app"
        const head = sectionHead({ ...app, iconSize: "s" })
        head.querySelector(".napp-perms-name")?.classList.add("ui-title")
        el.appendChild(head)
        const section = policySection(
          {
            title: "",
            declaredDomains: app.declaredDomains,
            optionalDomains: app.optionalDomains,
            type: app.type,
            current: app.current
          },
          null
        )
        sections.set(app.key, section)
        el.appendChild(section.el)
        wrap.appendChild(el)
      }
      wrap.appendChild(
        actionRow(resolve, "Install", () => new Map([...sections].map(([k, s]) => [k, s.read()])))
      )
      return wrap
    }
  })
}

interface PolicySection {
  el: HTMLElement
  read(): NappPolicy & { type?: string }
}

// One app's part of a permission screen: head, requires summary, and the
// grantable rows. `read()` collects the grant as ticked. `head` replaces the
// icon + name head; null for rows that sit under a head of their own.
function policySection(
  opts: PolicyPromptOpts,
  head: HTMLElement | null = sectionHead(opts)
): PolicySection {
  const cur = opts.current
  // Declared caps we implement (order-stable), minus ui (auto-granted).
  const declaredCaps = CAP_ORDER.filter(d => opts.declaredDomains.includes(d))
  const declaredUi = opts.declaredDomains.includes("ui")
  // Required and optional apart: only a napplet names optional ones.
  const optional = new Set(opts.optionalDomains ?? [])
  const declared = [...new Set(opts.declaredDomains.filter(Boolean))]
  const required = declared.filter(d => !optional.has(d))
  const optionals = declared.filter(d => optional.has(d))
  // Requirements this launcher doesn't implement. We can't grant them, but the
  // app declared them — surface them (unchecked, non-grantable) so the user
  // knows some features won't work rather than us silently dropping them. An
  // optional one missing is no problem: the napplet does without it.
  const unsupported = unsupportedRequires(required)
  const unsupportedOptional = unsupportedRequires(optionals)
  // The effective type. With chooseType the user flips it live and the rows
  // re-render: napplet = exactly its declared NAP domains; nsite = the
  // identity rows (window.nostr is all it gets); napp = those and link, no
  // NAP domains (it has no window.napplet).
  let type = opts.type || "nsite"
  // dev is a row only when declared, and never for a napplet (no bridge for it).
  const declaredDev = opts.declaredDomains.includes("dev") ? ["dev"] : []
  const rowsFor = () =>
    type === "napplet"
      ? declaredCaps
      : type === "nsite"
        ? IDENTITY_GROUP
        : [...IDENTITY_GROUP, "link", ...declaredDev]

  const el = document.createElement("div")
  el.className = "napp-perms-app"
  if (head) el.appendChild(head)
  if (opts.replacedBy) {
    const by = document.createElement("p")
    by.className = "napp-perms-reqs"
    by.append(
      nappNameEl(opts.replacedBy),
      " wants to replace it. The new files keep its data and the grants below."
    )
    el.appendChild(by)
  }

  // Ambiguous load: a one-of-two pick in the same row language as the
  // capability rows below, radio at the left.
  if (opts.chooseType) {
    const pick = (t: "nsite" | "napplet", desc: string) => {
      const r = radio({
        name: "napp-type",
        checked: type === t,
        onChange: () => {
          type = t
          renderBody()
        }
      })
      el.appendChild(permRow(r, t, desc))
    }
    pick("nsite", "a website at its own origin")
    pick("napplet", "a sealed single-file app")
  }

  // Explicit, compact summary of what the app declares it needs.
  const reqs = document.createElement("p")
  reqs.className = "napp-perms-reqs"
  reqs.textContent = `Requires: ${required.length ? required.join(", ") : "nothing"}`
  el.appendChild(reqs)
  if (optionals.length) {
    const opt = document.createElement("p")
    opt.className = "napp-perms-reqs"
    opt.textContent = `Optional: ${optionals.join(", ")}`
    el.appendChild(opt)
  }
  // Declared requirements this launcher can't provide — named up top, same
  // as the apps-list badge; they never appear as checklist rows. Optional ones
  // are named plainly, not as a warning.
  if (unsupported.length) {
    const warn = document.createElement("p")
    warn.className = "napp-perms-unsupported"
    warn.textContent = `requires unsupported features: ${unsupported.join(", ")}`
    el.appendChild(warn)
  }
  if (unsupportedOptional.length) {
    const note = document.createElement("p")
    note.className = "napp-perms-reqs"
    note.textContent = `optional features not available here: ${unsupportedOptional.join(", ")}`
    el.appendChild(note)
  }

  // Capability rows, rebuilt when the type is flipped.
  const body = document.createElement("div")
  let rows!: ReturnType<typeof grantRows>
  function renderBody() {
    const defaults = getInstallDefaults(type === "napplet")
    rows = grantRows(
      rowsFor(),
      d => (cur ? cur.domains.includes(d) : !defaults.off.includes(d)),
      d => (cur ? !!cur.ask?.includes(d) : defaults.ask.includes(d)),
      type
    )
    body.replaceChildren(rows.el)
  }
  renderBody()
  el.appendChild(body)

  return {
    el,
    read() {
      const { domains, ask } = rows.read()
      if (declaredUi) domains.push("ui") // auto-granted, no toggle
      const policy: NappPolicy = ask.length ? { domains, ask } : { domains }
      return opts.chooseType ? { ...policy, type } : policy
    }
  }
}

// The grant rows: checkbox first, then the title with its short description
// below, and an ask box at the line's end on the rows that have one. Ticking
// ask ticks its row, unticking a row unticks its ask. A napp's identity rows
// sit under one heading; unticking read unticks them, ticking one ticks read.
// For a napplet identity is the one NAP row; an nsite's read has no nostrdb.
function grantRows(
  keys: string[],
  on: (d: string) => boolean,
  asking: (d: string) => boolean,
  type?: string,
  onChange?: () => void
) {
  const napplet = type === "napplet"
  const el = document.createElement("div")
  el.className = "napp-perms-rows"
  const boxes = new Map<string, HTMLInputElement>()
  const askBoxes = new Map<string, HTMLInputElement>()
  const grouped = !napplet && keys.includes("identity")
  const dropAsks = () => {
    for (const [r, a] of askBoxes) if (!boxes.get(r)!.checked) a.checked = false
  }
  const changed = (d: string) => {
    const box = boxes.get(d)!
    if (grouped && d === "identity" && !box.checked)
      for (const r of IDENTITY_GROUP) if (r !== d && boxes.has(r)) boxes.get(r)!.checked = false
    if (grouped && d !== "identity" && IDENTITY_GROUP.includes(d) && box.checked)
      boxes.get("identity")!.checked = true
    dropAsks()
    onChange?.()
  }
  for (const d of keys) {
    const sub = grouped && IDENTITY_GROUP.includes(d)
    if (sub && d === "identity") {
      const heading = document.createElement("p")
      heading.className = "napp-perms-group"
      heading.textContent = "identity"
      el.appendChild(heading)
    }
    const info =
      sub && d === "identity" && type === "nsite"
        ? { title: "read", desc: "knows who you are" }
        : sub
          ? IDENTITY_INFO[d]
          : CAP_INFO[d]
    const box = check({ checked: on(d), onChange: () => changed(d) })
    boxes.set(d, box)
    const line = document.createElement("div")
    line.className = "napp-perms-line" + (sub ? " napp-perms-sub" : "")
    line.appendChild(permRow(box, info.title, info.desc))
    if (ASKABLE.has(d)) {
      const ask = check({
        label: "ask",
        class: "napp-perms-ask",
        checked: asking(d),
        onChange: on => {
          if (!on || box.checked) return onChange?.()
          box.checked = true
          changed(d)
        }
      })
      askBoxes.set(d, ask.control as HTMLInputElement)
      line.appendChild(ask)
    }
    el.appendChild(line)
  }
  if (grouped && !boxes.get("identity")!.checked)
    for (const r of IDENTITY_GROUP) if (boxes.has(r)) boxes.get(r)!.checked = false
  dropAsks()
  return {
    el,
    read() {
      const domains = [...boxes].filter(([, b]) => b.checked).map(([d]) => d)
      const ask = [...askBoxes].filter(([d, a]) => a.checked && domains.includes(d)).map(([d]) => d)
      return { domains, ask }
    }
  }
}

// Settings' defaults for new installs, napplets' or nsites' and napps': every
// row one can get, as the install screen shows them, saved as they change.
export function installDefaultsRows(napplet: boolean): HTMLElement {
  return defaultsRows(napplet, getInstallDefaults(napplet), d => setInstallDefaults(napplet, d))
}

// Those rows from `start`, each change reported: unticked is off.
export function defaultsRows(
  napplet: boolean,
  start: InstallDefaults,
  onChange: (d: InstallDefaults) => void
): HTMLElement {
  const keys = defaultsKeys(napplet)
  const rows = grantRows(
    keys,
    k => !start.off.includes(k),
    k => start.ask.includes(k),
    napplet ? "napplet" : undefined,
    () => {
      const { domains, ask } = rows.read()
      onChange({ off: keys.filter(k => !domains.includes(k)), ask })
    }
  )
  return rows.el
}

// Icon + name, with the type as the kit's overline at the line's end. The name
// is the same "<title> from <author>" line every other prompt names an app by.
// Shared with the share screen, the consent screen's twin, where the badge
// doubles as the app's check state.
export function sectionHead(opts: {
  title: string
  icon?: string
  iconBlob?: Blob
  type?: string
  author?: string | null
  chooseType?: boolean
  /** The icon's size: m beside the name (default), s on the list screens. */
  iconSize?: AppIconSize
}): HTMLElement {
  const head = document.createElement("div")
  head.className = "napp-perms-head"
  const iconSrc = opts.iconBlob ? URL.createObjectURL(opts.iconBlob) : opts.icon
  if (iconSrc) {
    const icon = appIcon({ size: opts.iconSize || "m" })
    // Revoke once the bitmap is decoded (it survives the revoke). An icon that
    // won't load drops out and leaves the name on its own rather than showing
    // a broken-image glyph.
    const release = () => {
      if (opts.iconBlob) URL.revokeObjectURL(iconSrc)
    }
    icon.img.addEventListener("load", release)
    icon.img.addEventListener("error", () => {
      release()
      icon.remove()
    })
    icon.img.src = iconSrc
    head.appendChild(icon)
  }
  const name = document.createElement("div")
  name.className = "napp-perms-name"
  name.appendChild(nameEl(opts.title, opts.author))
  if (opts.type && !opts.chooseType) {
    const t = document.createElement("span")
    t.className = "napp-perms-type ui-overline"
    t.textContent = opts.type
    name.appendChild(t)
  }
  head.appendChild(name)
  return head
}

// The actions a link sends an app, the way the share screen shows them once
// frozen: name over payload. Ones the app doesn't handle are struck through
// and won't be sent.
function frozenActions(
  actions: Array<{ name: string; payload: string; supported: boolean }>
): HTMLElement {
  const list = document.createElement("div")
  list.className = "share-actions frozen"
  for (const a of actions) {
    const row = document.createElement("div")
    row.className = "share-action frozen" + (a.supported ? "" : " unsupported")
    const name = document.createElement("div")
    name.className = "share-action-name"
    name.textContent = a.name
    row.appendChild(name)
    if (a.payload) {
      const text = document.createElement("div")
      text.className = "ui-input share-payload frozen"
      text.textContent = a.payload
      row.appendChild(text)
    }
    if (!a.supported) row.title = "This app doesn't handle that action"
    list.appendChild(row)
  }
  return list
}

// Cancel / confirm pair; `value` computes what the confirm resolves with —
// or returns undefined to keep the screen open (something to fix first).
function actionRow<T>(resolve: (v: T | null) => void, label: string, value: () => T | undefined) {
  const actions = document.createElement("div")
  actions.className = "napp-perms-actions"
  actions.append(
    button({ label: "Cancel", variant: "outline", onClick: () => resolve(null) }),
    button({
      label,
      variant: "primary",
      onClick: () => {
        const v = value()
        if (v !== undefined) resolve(v)
      }
    })
  )
  return actions
}

// A grantable row: checkbox at the left, then the title with its description
// stacked below it. The whole row is a <label>, so clicking anywhere toggles.
// Exported because it is the shape for any labelled checkbox, not just a grant
// — the uploader's "protected" reads as one of these.
export function permRow(
  box: HTMLInputElement,
  title: string | Node,
  desc?: string
): HTMLLabelElement {
  // The kit's labelled check, given a box made earlier (the caller keeps it),
  // as a full-width row with a rule above.
  const row = document.createElement("label")
  row.className = "ui-check-label napp-perms-row"
  const text = document.createElement("span")
  text.className = "ui-check-text"
  text.append(title)
  if (desc) {
    const d = document.createElement("span")
    d.className = "ui-check-note"
    d.textContent = desc
    text.append(d)
  }
  row.append(box, text)
  return row
}
