// Napp configuration (CONFIGURATION.md), kind 35133: apps and bundles for now.
// Pins, handlers, permissions, relay-auth and theme are read past.
//
// An event has two halves: public tags, and private tags NIP-44'd to the
// author in content. Payload and bundle ids resolve within their own half; an
// app address resolves across both. Invalid tags and fields are skipped.
import type { EventTemplate } from "@nostr/tools/pure"

export const CONFIG_KIND = 35133
export const CONFIG_APP_KINDS = [35130, 35131]

const ID = /^[A-Za-z0-9_-]+$/
const ACTION_NAME = /^[^\s$]+$/
const HEX64 = /^[0-9a-f]{64}$/
const DECISIONS = ["allow", "ask", "deny"] as const

export type Decision = (typeof DECISIONS)[number]
export type ConfigAction = { name: string; payload: unknown }

export interface ConfigApp {
  addr: string
  kind: number
  pubkey: string
  d: string
  relay: string
  private: boolean
  id?: string
  action?: ConfigAction
  name?: string
  size?: { width: number; height?: number }
  grants: Array<{ capability: string; decision: Decision }>
  config: Array<[string, string]>
}

export interface ConfigWindow {
  addr: string
  actions: ConfigAction[]
  name?: string
  // Fractions of the window area.
  pos?: { left: number; top: number; width: number; height: number }
  minimized: boolean
  onTop: boolean
}

export interface ConfigBundle {
  id: string
  name: string
  private: boolean
  icon?: string
  tiled: boolean
  windows: ConfigWindow[]
}

export interface Configuration {
  d: string
  title?: string
  description?: string
  image?: string
  apps: ConfigApp[]
  bundles: ConfigBundle[]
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
    d,
    title: one("title"),
    description: one("description"),
    image: one("image"),
    apps: [],
    bundles: []
  }

  const halves = [
    { tags, private: false },
    { tags: Array.isArray(privateTags) ? privateTags.filter(isTag) : [], private: true }
  ]

  // Apps first, from both halves: a window in either may name them.
  for (const half of halves) {
    const payloads = payloadsOf(half.tags)
    for (const t of half.tags) {
      if (t[0] !== "a") continue
      const app = readApp(t, payloads, half.private)
      if (app && !c.apps.some(a => a.addr === app.addr)) c.apps.push(app)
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
        windows: []
      })
    }
    for (const t of half.tags) {
      if (t[0] !== "window") continue
      const bundle = bundles.find(b => b.id === t[1])
      const addr = t[2]
      if (!bundle || !addr || !listed.has(addr)) continue
      bundle.windows.push(readWindow(addr, fields(t.slice(3)), payloads))
    }
    c.bundles.push(...bundles)
  }

  return c
}

function readApp(t: string[], payloads: Map<string, unknown>, priv: boolean): ConfigApp | null {
  const addr = splitAddr(t[1] ?? "")
  if (!addr) return null
  const f = fields(t.slice(3))
  const app: ConfigApp = {
    ...addr,
    relay: t[2] ?? "",
    private: priv,
    grants: [],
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
    if (capability && (DECISIONS as readonly string[]).includes(decision)) {
      app.grants.push({ capability, decision: decision as Decision })
    }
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
    onTop: f.has("on-top")
  }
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
    return payloads.has(raw.slice(1)) ? { name, payload: payloads.get(raw.slice(1)) } : null
  }
  try {
    return { name, payload: JSON.parse(raw) }
  } catch {
    return null
  }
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
// payload used more than once in a half is declared once, the rest inline.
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
  const actions = [
    ...apps.flatMap(a => (a.action ? [a.action] : [])),
    ...bundles.flatMap(b => b.windows.flatMap(w => w.actions))
  ]

  const uses = new Map<string, number>()
  for (const a of actions) {
    if (a.payload == null) continue
    const json = JSON.stringify(a.payload)
    uses.set(json, (uses.get(json) ?? 0) + 1)
  }
  const ids = new Map<string, string>()
  const tags: string[][] = []
  for (const [json, n] of uses) {
    if (n < 2) continue
    const id = String(ids.size + 1)
    ids.set(json, id)
    tags.push(["payload", id, json])
  }
  const action = (a: ConfigAction) => {
    if (a.payload == null) return `action ${a.name}`
    const json = JSON.stringify(a.payload)
    return `action ${a.name} ${ids.has(json) ? "$" + ids.get(json) : json}`
  }

  for (const a of apps) {
    const t = ["a", a.addr, a.relay]
    if (a.id) t.push(`id ${a.id}`)
    if (a.action) t.push(action(a.action))
    if (a.name) t.push(`name ${a.name}`)
    if (a.size) t.push(["size", a.size.width, a.size.height].filter(v => v != null).join(" "))
    for (const g of a.grants) t.push(`grant ${g.capability} ${g.decision}`)
    for (const [k, v] of a.config) t.push(`config ${k} ${v}`)
    tags.push(t)
  }

  for (const b of bundles) {
    const t = ["bundle", b.id, b.name]
    if (b.icon) t.push(`icon ${b.icon}`)
    if (b.tiled) t.push("tiled")
    tags.push(t)
  }
  for (const b of bundles) {
    for (const w of b.windows) {
      const t = ["window", b.id, w.addr, ...w.actions.map(action)]
      if (w.name) t.push(`name ${w.name}`)
      const p = w.pos
      if (p) t.push(`pos ${round(p.left)} ${round(p.top)} ${round(p.width)} ${round(p.height)}`)
      if (w.minimized) t.push("minimized")
      if (w.onTop) t.push("on-top")
      tags.push(t)
    }
  }

  return tags
}

const round = (n: number) => String(Math.round(n * 10000) / 10000)
