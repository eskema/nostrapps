// Napp configuration (CONFIGURATION.md): an app set, kind 35133, public; or a
// backup, kind 5133, the same tags NIP-44'd to self in content and none
// outside. Apps, bundles, handlers, permissions (napps', and napplets' apart),
// relay-auth and theme. Pins
// are read past. Ours, which other launchers skip: install-defaults, storage
// (a napplet's data), and a space's saved layout, system windows and window
// stacking.
//
// What's built here is marked private when it's for a backup: the writer puts
// those tags in the second half, for content. Invalid tags and fields are
// skipped.
import type { EventTemplate } from "@nostr/tools/pure"

export const CONFIG_KIND = 35133
export const BACKUP_KIND = 5133
export const CONFIG_APP_KINDS = [35128, 35129, 35130, 35131]

// An app's tag is named after its type: single letters are indexed, and
// relays cap how many an event carries.
const APP_TAGS = ["nsite", "napp", "napplet"]
function appTag(kind: number): string {
  return kind === 35128 ? "nsite" : kind === 35129 ? "napplet" : "napp"
}

const ID = /^[A-Za-z0-9_-]+$/
const ACTION_NAME = /^[^\s$]+$/
const HEX64 = /^[0-9a-f]{64}$/
const DECISIONS = ["allow", "ask", "deny"] as const
const MODES = ["forced", "suggested", "timed"] as const

export type Decision = (typeof DECISIONS)[number]
export type HandlerMode = (typeof MODES)[number]
// ref: the name of the declared payload it carries, $<ref> in the event.
export type ConfigAction = { name: string; payload: unknown; ref?: string }

export interface ConfigApp {
  addr: string
  kind: number
  pubkey: string
  d: string
  // Where it can be found, in order.
  relays: string[]
  private: boolean
  id?: string
  action?: ConfigAction
  name?: string
  size?: { width: number; height?: number }
  grants: Array<{ capability: string; decision: Decision }>
  // Forced handlers for the actions this napp sends, one per action.
  handlers: Array<{ action: string; addr: string }>
  config: Array<[string, string]>
  // What its grants mean (persistence's POLICY_VERSION).
  grantVersion?: number
}

// The napp an action goes to, whoever sends it.
export interface ConfigHandler {
  action: string
  addr: string
  mode: HandlerMode
  singleton: boolean
  private: boolean
}

export interface ConfigWindow {
  addr: string
  actions: ConfigAction[]
  name?: string
  // Fractions of the window area.
  pos?: { left: number; top: number; width: number; height: number }
  minimized: boolean
  onTop: boolean
  z?: number
  userSized: boolean
  params: Array<[string, string]>
}

// A launcher window with no address (settings, logs…): `system` is its id.
export interface ConfigSystemWindow extends Omit<ConfigWindow, "addr" | "actions"> {
  system: string
}

export interface ConfigBundle {
  id: string
  name: string
  private: boolean
  icon?: string
  tiled: boolean
  windows: ConfigWindow[]
  systemWindows: ConfigSystemWindow[]
  // The space's saved layout, what it resets to.
  saved: ConfigWindow[]
  savedTiled: boolean
  current: boolean
}

export type Half = { private: boolean }
const THEMES = ["light", "dark", "system"] as const
export type Theme = (typeof THEMES)[number]
export function isTheme(v: string | undefined): v is Theme {
  return (THEMES as readonly string[]).includes(v ?? "")
}
export type RelayAuth = Half & {
  scope: "read" | "write"
  decision: Decision
  relay?: string
}
// Whether napps can use a capability, where no choice for the app says.
export type Permission = Half & { capability: string; decision: Decision }
// The install screen's rows for new napps or napplets: unticked, or asking.
export type InstallDefaults = Half & { set: "napp" | "napplet"; off: string[]; ask: string[] }
// A napplet's stored data, one scope of it.
export type Storage = Half & { addr: string; scope: string; data: Record<string, string> }

export interface Configuration {
  d: string
  title?: string
  description?: string
  image?: string
  apps: ConfigApp[]
  bundles: ConfigBundle[]
  handlers: ConfigHandler[]
  theme?: Half & { value: Theme }
  permissions: Permission[]
  nappletPermissions: Permission[]
  relayAuth: RelayAuth[]
  installDefaults: InstallDefaults[]
  storage: Storage[]
}

export function emptyConfiguration(d: string, title?: string): Configuration {
  return {
    d,
    ...(title ? { title } : {}),
    apps: [],
    bundles: [],
    handlers: [],
    permissions: [],
    nappletPermissions: [],
    relayAuth: [],
    installDefaults: [],
    storage: []
  }
}

// ─── reading ────────────────────────────────────────────────────

// Null without a d tag. privateTags: the decrypted content, when there is one.
export function parseConfiguration(
  event: { tags: string[][] },
  privateTags: unknown = []
): Configuration | null {
  const tags = event.tags.filter(isTag)
  const d = tags.find(t => t[0] === "d")?.[1]
  if (d == null) return null
  const one = (key: string) => tags.find(t => t[0] === key)?.[1] || undefined
  const c: Configuration = {
    ...emptyConfiguration(d),
    title: one("title"),
    description: one("description"),
    image: one("image")
  }

  const halves = [
    { tags, private: false },
    { tags: Array.isArray(privateTags) ? privateTags.filter(isTag) : [], private: true }
  ]

  // Apps first, from both halves: a window in either may name them.
  for (const half of halves) {
    const payloads = payloadsOf(half.tags)
    for (const t of half.tags) {
      if (!APP_TAGS.includes(t[0])) continue
      const app = readApp(t, payloads, half.private)
      if (app && appTag(app.kind) === t[0] && !c.apps.some(a => a.addr === app.addr)) c.apps.push(app)
    }
  }
  const listed = new Set(c.apps.map(a => a.addr))

  for (const half of halves) {
    const payloads = payloadsOf(half.tags)
    const bundles: ConfigBundle[] = []
    for (const t of half.tags) {
      if (t[0] !== "bundle" || !ID.test(t[1] ?? "") || t[2] == null) continue
      if (bundles.some(b => b.id === t[1]) || c.bundles.some(b => b.id === t[1])) continue
      const f = fields(t.slice(3))
      bundles.push({
        id: t[1],
        name: t[2],
        private: half.private,
        icon: f.get("icon")?.[0] || undefined,
        tiled: f.has("tiled"),
        windows: [],
        systemWindows: [],
        saved: [],
        savedTiled: f.has("saved-tiled"),
        current: f.has("current")
      })
    }
    for (const t of half.tags) {
      if (t[0] !== "window" && t[0] !== "saved-window" && t[0] !== "system-window") continue
      const bundle = bundles.find(b => b.id === t[1])
      const ref = t[2]
      if (!bundle || !ref) continue
      const f = fields(t.slice(3))
      if (t[0] === "system-window") {
        if (!ID.test(ref)) continue
        const { addr: _, actions: __, ...w } = readWindow("", f, payloads)
        bundle.systemWindows.push({ ...w, system: ref })
        continue
      }
      if (!listed.has(ref)) continue
      ;(t[0] === "window" ? bundle.windows : bundle.saved).push(readWindow(ref, f, payloads))
    }
    c.bundles.push(...bundles)
  }

  for (const half of halves) {
    for (const t of half.tags) {
      const priv = half.private
      if (t[0] === "theme" && isTheme(t[1]) && !c.theme) c.theme = { value: t[1], private: priv }
      else if (t[0] === "permission") {
        const [, capability, decision] = t
        if (!capability || !isDecision(decision)) continue
        addGrant(c.permissions, capability, decision, { private: priv })
      } else if (t[0] === "permission-napplet") {
        const [, capability, decision] = t
        if (!capability || !isDecision(decision)) continue
        addGrant(c.nappletPermissions, capability, decision, { private: priv })
      } else if (t[0] === "relay-auth") {
        const [, scope, decision, relay] = t
        if ((scope !== "read" && scope !== "write") || !isDecision(decision)) continue
        c.relayAuth.push({ scope, decision, ...(relay ? { relay } : {}), private: priv })
      } else if (t[0] === "install-defaults") {
        if (t[1] !== "napp" && t[1] !== "napplet") continue
        if (c.installDefaults.some(d => d.set === t[1])) continue
        const f = fields(t.slice(2))
        c.installDefaults.push({
          set: t[1],
          off: f.get("off") ?? [],
          ask: f.get("ask") ?? [],
          private: priv
        })
      } else if (t[0] === "storage") {
        const [, addr, scope, json] = t
        if (!splitAddr(addr ?? "") || !scope) continue
        try {
          const data = JSON.parse(json)
          if (!data || typeof data !== "object" || Array.isArray(data)) continue
          const strings = Object.entries(data).filter(([, v]) => typeof v === "string")
          c.storage.push({
            addr,
            scope,
            data: Object.fromEntries(strings) as Record<string, string>,
            private: priv
          })
        } catch {}
      }
    }
  }

  for (const half of halves) {
    for (const t of half.tags) {
      if (t[0] !== "handler") continue
      const h = readHandler(t, half.private)
      if (h && !c.handlers.some(o => o.action === h.action)) c.handlers.push(h)
    }
  }

  return c
}

// A backup's decrypted content. Its d is optional.
export function parseBackup(tags: unknown): Configuration | null {
  return parseConfiguration({ tags: [...(Array.isArray(tags) ? tags.filter(isTag) : []), ["d", ""]] })
}

// ["handler", "<action>", "<addr>", "<mode>", "singleton"]
function readHandler(t: string[], priv: boolean): ConfigHandler | null {
  const [, action, addr, mode] = t
  if (!ACTION_NAME.test(action ?? "") || !splitAddr(addr ?? "")) return null
  if (!(MODES as readonly string[]).includes(mode)) return null
  return {
    action,
    addr,
    mode: mode as HandlerMode,
    singleton: t.slice(4).includes("singleton"),
    private: priv
  }
}

function readApp(t: string[], payloads: Map<string, unknown>, priv: boolean): ConfigApp | null {
  const addr = splitAddr(t[1] ?? "")
  if (!addr) return null
  const f = fields(t.slice(2))
  const app: ConfigApp = {
    ...addr,
    relays: (f.get("relay") ?? []).filter(r => /^wss?:\/\/\S+$/.test(r)),
    private: priv,
    grants: [],
    handlers: [],
    config: []
  }
  const id = f.get("id")?.[0]
  if (id && HEX64.test(id)) app.id = id
  for (const v of f.get("action") ?? []) {
    const action = readAction(v, payloads)
    if (action) {
      app.action = action
      break
    }
  }
  const name = f.get("name")?.[0]
  if (name) app.name = name
  const size = numbers(f.get("size")?.[0])
  if (size && size.length <= 2 && size.every(n => n > 0)) {
    app.size = { width: size[0], ...(size[1] ? { height: size[1] } : {}) }
  }
  for (const v of f.get("grant") ?? []) {
    const [capability, decision] = v.split(" ")
    if (capability && isDecision(decision)) addGrant(app.grants, capability, decision)
  }
  const version = Number(f.get("grant-version")?.[0])
  if (version > 0) app.grantVersion = version
  for (const v of f.get("handler") ?? []) {
    const [action, target] = pair(v)
    if (!ACTION_NAME.test(action) || !splitAddr(target)) continue
    if (!app.handlers.some(h => h.action === action)) app.handlers.push({ action, addr: target })
  }
  for (const v of f.get("config") ?? []) {
    const [key, value] = pair(v)
    if (key) app.config.push([key, value])
  }
  return app
}

function readWindow(
  addr: string,
  f: Map<string, string[]>,
  payloads: Map<string, unknown>
): ConfigWindow {
  const w: ConfigWindow = {
    addr,
    actions: (f.get("action") ?? [])
      .map(v => readAction(v, payloads))
      .filter((a): a is ConfigAction => !!a),
    minimized: f.has("minimized"),
    onTop: f.has("on-top"),
    userSized: f.has("user-sized"),
    params: (f.get("param") ?? []).map(pair).filter(([k]) => !!k)
  }
  const z = Number(f.get("z")?.[0])
  if (z > 0) w.z = z
  const name = f.get("name")?.[0]
  if (name) w.name = name
  const pos = numbers(f.get("pos")?.[0])
  if (pos?.length === 4 && pos.every(n => n >= 0 && n <= 1) && pos[2] > 0 && pos[3] > 0) {
    w.pos = { left: pos[0], top: pos[1], width: pos[2], height: pos[3] }
  }
  return w
}

// "<name> <payload>": JSON, $<id>, or nothing for null.
function readAction(v: string, payloads: Map<string, unknown>): ConfigAction | null {
  const [name, raw] = pair(v)
  if (!ACTION_NAME.test(name)) return null
  if (!raw) return { name, payload: null }
  if (raw.startsWith("$")) {
    const ref = raw.slice(1)
    return payloads.has(ref) ? { name, payload: payloads.get(ref), ref } : null
  }
  try {
    return { name, payload: JSON.parse(raw) }
  } catch {
    return null
  }
}

// The spec's sign and publish are one grant here, write: an app that signs
// can publish on its own. Read as the stricter of the two, written as both.
const AS_WRITE = new Set(["sign", "publish"])
const STRICTNESS: Record<Decision, number> = { allow: 0, ask: 1, deny: 2 }
function addGrant<T extends { capability: string; decision: Decision }>(
  list: T[],
  name: string,
  decision: Decision,
  rest?: Omit<T, "capability" | "decision">
) {
  const capability = AS_WRITE.has(name) ? "write" : name
  const had = list.find(g => g.capability === capability)
  if (!had) list.push({ ...rest, capability, decision } as T)
  else if (STRICTNESS[decision] > STRICTNESS[had.decision]) had.decision = decision
}
function specNames(capability: string): string[] {
  return capability === "write" ? ["sign", "publish"] : [capability]
}

function isDecision(v: string | undefined): v is Decision {
  return (DECISIONS as readonly string[]).includes(v as string)
}

function payloadsOf(tags: string[][]): Map<string, unknown> {
  const out = new Map<string, unknown>()
  for (const t of tags) {
    if (t[0] !== "payload" || !ID.test(t[1] ?? "") || out.has(t[1])) continue
    try {
      out.set(t[1], JSON.parse(t[2]))
    } catch {}
  }
  return out
}

// Every action in it: the apps', then the bundles' windows'.
export function actionsOf(c: Pick<Configuration, "apps" | "bundles">): ConfigAction[] {
  return [
    ...c.apps.flatMap(a => (a.action ? [a.action] : [])),
    ...c.bundles.flatMap(b => [...b.windows, ...b.saved].flatMap(w => w.actions))
  ]
}

export function splitAddr(
  addr: string
): { addr: string; kind: number; pubkey: string; d: string } | null {
  const [kind, pubkey, ...rest] = addr.split(":")
  if (!CONFIG_APP_KINDS.includes(Number(kind)) || !HEX64.test(pubkey ?? "") || !rest.length) {
    return null
  }
  return { addr, kind: Number(kind), pubkey, d: rest.join(":") }
}

function isTag(t: unknown): t is string[] {
  return Array.isArray(t) && t.length > 0 && t.every(v => typeof v === "string")
}

// Fields, key → values in order ("" for a flag).
function fields(list: string[]): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const field of list) {
    const [key, value] = pair(field)
    if (!key) continue
    const values = out.get(key)
    if (values) values.push(value)
    else out.set(key, [value])
  }
  return out
}

function pair(field: string): [string, string] {
  const i = field.indexOf(" ")
  return i < 0 ? [field, ""] : [field.slice(0, i), field.slice(i + 1)]
}

function numbers(field: string | undefined): number[] | null {
  if (!field) return null
  const n = field.split(" ").map(Number)
  return n.every(Number.isFinite) ? n : null
}

// ─── writing ────────────────────────────────────────────────────

// The public tags and the private ones (to be NIP-44'd into content). A
// payload is declared once in a half under its action's ref, or numbered when
// used more than once without one. The rest go inline.
export function writeConfiguration(c: Configuration): {
  tags: string[][]
  privateTags: string[][]
} {
  const head = [["d", c.d]]
  if (c.title) head.push(["title", c.title])
  if (c.description) head.push(["description", c.description])
  if (c.image) head.push(["image", c.image])
  return {
    tags: [...head, ...writeHalf(c, false)],
    privateTags: writeHalf(c, true)
  }
}

export function configurationEvent(c: Configuration, content = ""): EventTemplate {
  return {
    kind: CONFIG_KIND,
    created_at: Math.floor(Date.now() / 1000),
    tags: writeConfiguration(c).tags,
    content
  }
}

function writeHalf(c: Configuration, priv: boolean): string[][] {
  const apps = c.apps.filter(a => a.private === priv)
  const bundles = c.bundles.filter(b => b.private === priv)
  const handlers = c.handlers.filter(h => h.private === priv)
  const actions = actionsOf({ apps, bundles })

  const uses = new Map<string, number>()
  for (const a of actions) {
    if (a.payload == null) continue
    const json = JSON.stringify(a.payload)
    uses.set(json, (uses.get(json) ?? 0) + 1)
  }
  // By JSON: the first ref given to a payload names it.
  const ids = new Map<string, string>()
  const taken = new Set<string>()
  const tags: string[][] = []
  const put = (json: string, id: string) => {
    ids.set(json, id)
    taken.add(id)
    tags.push(["payload", id, json])
  }
  for (const a of actions) {
    if (a.payload == null || !a.ref || !ID.test(a.ref) || taken.has(a.ref)) continue
    const json = JSON.stringify(a.payload)
    if (!ids.has(json)) put(json, a.ref)
  }
  let next = 1
  for (const [json, n] of uses) {
    if (n < 2 || ids.has(json)) continue
    while (taken.has(String(next))) next++
    put(json, String(next))
  }
  const action = (a: ConfigAction) => {
    if (a.payload == null) return `action ${a.name}`
    const json = JSON.stringify(a.payload)
    return `action ${a.name} ${ids.has(json) ? "$" + ids.get(json) : json}`
  }

  for (const a of apps) {
    const t = [appTag(a.kind), a.addr, ...a.relays.map(r => `relay ${r}`)]
    if (a.id) t.push(`id ${a.id}`)
    if (a.action) t.push(action(a.action))
    if (a.name) t.push(`name ${a.name}`)
    if (a.size) t.push(["size", a.size.width, a.size.height].filter(v => v != null).join(" "))
    for (const g of a.grants) {
      for (const name of specNames(g.capability)) t.push(`grant ${name} ${g.decision}`)
    }
    for (const h of a.handlers) t.push(`handler ${h.action} ${h.addr}`)
    for (const [k, v] of a.config) t.push(`config ${k} ${v}`)
    if (a.grantVersion) t.push(`grant-version ${a.grantVersion}`)
    tags.push(t)
  }

  for (const b of bundles) {
    const t = ["bundle", b.id, b.name]
    if (b.icon) t.push(`icon ${b.icon}`)
    if (b.tiled) t.push("tiled")
    if (b.savedTiled) t.push("saved-tiled")
    if (b.current) t.push("current")
    tags.push(t)
  }
  const place = (t: string[], w: Omit<ConfigWindow, "addr" | "actions">) => {
    if (w.name) t.push(`name ${w.name}`)
    const p = w.pos
    if (p) t.push(`pos ${round(p.left)} ${round(p.top)} ${round(p.width)} ${round(p.height)}`)
    if (w.minimized) t.push("minimized")
    if (w.onTop) t.push("on-top")
    if (w.z) t.push(`z ${w.z}`)
    if (w.userSized) t.push("user-sized")
    for (const [k, v] of w.params) t.push(`param ${k} ${v}`)
    tags.push(t)
  }
  for (const b of bundles) {
    for (const w of b.windows) place(["window", b.id, w.addr, ...w.actions.map(action)], w)
    for (const w of b.systemWindows) place(["system-window", b.id, w.system], w)
    for (const w of b.saved) place(["saved-window", b.id, w.addr, ...w.actions.map(action)], w)
  }
  for (const h of handlers) {
    const t = ["handler", h.action, h.addr, h.mode]
    if (h.singleton) t.push("singleton")
    tags.push(t)
  }

  if (c.theme?.private === priv) tags.push(["theme", c.theme.value])
  for (const p of c.permissions.filter(p => p.private === priv)) {
    for (const name of specNames(p.capability)) tags.push(["permission", name, p.decision])
  }
  for (const p of c.nappletPermissions.filter(p => p.private === priv)) {
    tags.push(["permission-napplet", p.capability, p.decision])
  }
  for (const r of c.relayAuth.filter(r => r.private === priv)) {
    tags.push(["relay-auth", r.scope, r.decision, ...(r.relay ? [r.relay] : [])])
  }
  for (const d of c.installDefaults.filter(d => d.private === priv)) {
    tags.push([
      "install-defaults",
      d.set,
      ...d.off.map(r => `off ${r}`),
      ...d.ask.map(r => `ask ${r}`)
    ])
  }
  for (const s of c.storage.filter(s => s.private === priv)) {
    tags.push(["storage", s.addr, s.scope, JSON.stringify(s.data)])
  }

  return tags
}

const round = (n: number) => String(Math.round(n * 10000) / 10000)
