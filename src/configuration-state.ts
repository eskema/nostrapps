// Configurations from and for the launcher: what's installed, the spaces, who
// takes which action, settings and napplet data (configuration.ts), as an app
// set (35133) or a backup (5133), and the account's own on relays.
import { pool } from "@nostr/gadgets/global"
import type { NostrEvent } from "@nostr/tools/core"
import { naddrEncode, neventEncode } from "@nostr/tools/nip19"
import { normalizeURL } from "@nostr/tools/utils"
import { loadRelayList } from "@nostr/gadgets/lists"
import { FALLBACK_RELAYS } from "./relay-health.js"
import * as persist from "./persistence.js"
import * as routes from "./action-routes.js"
import {
  BACKUP_KIND,
  CONFIG_KIND,
  isTheme,
  actionsOf,
  emptyConfiguration,
  parseBackup,
  parseConfiguration,
  splitAddr,
  writeConfiguration,
  type ConfigAction,
  type ConfigApp,
  type Decision,
  type ConfigBundle,
  type ConfigHandler,
  type ConfigWindow,
  type Configuration
} from "./configuration.js"
import { decodePayload, encodePayload, slugify } from "./share-link.js"
import { NAPP_RELAYS } from "./nsite/fetch.js"
import { onRelayAuth } from "./relay-auth.js"
import { currentSigner } from "./signers/index.js"
import { publishOutcomes } from "./utils.js"
import {
  automaticallyAuthOn,
  forgetRelayDecision,
  listRelayDecisions,
  rememberRelayDecision,
  setAutomaticallyAuth
} from "./relay-auth.js"
import { clearDecisions, listDecisions, setDecision } from "./permissions.js"
import type { AppType, InstalledApp, NappPolicy, NappWindowState, SpaceData } from "./types.js"

// Replaceable and addressable manifests only: a regular event has no address.
export function addrFor(app: InstalledApp): string | null {
  const e = app.event
  if (!e) return null
  if (e.kind >= 30000 && e.kind < 40000) {
    return `${e.kind}:${e.pubkey}:${e.tags.find(t => t[0] === "d")?.[1] ?? ""}`
  }
  if (e.kind >= 10000 && e.kind < 20000) return `${e.kind}:${e.pubkey}:`
  return null
}

// The nappId an address installs as.
export function nappIdOf(addr: string): string {
  const [kind, pubkey = "", ...rest] = addr.split(":")
  const d = rest.join(":")
  return persist.computeNappId({ kind: Number(kind), pubkey, tags: d ? [["d", d]] : [] })
}

// Stored values minus the ones the napp's schema marks secret, as text.
export function configValues(nappId: string): Record<string, string> {
  const { schema, values } = persist.getNappletConfig(nappId)
  const props = schema?.properties ?? {}
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(values)) {
    if (props[k]?.["x-napplet-secret"] === true) continue
    if (v == null || typeof v === "object") continue
    out[k] = String(v)
  }
  return out
}

export async function writeRelays(pubkey: string): Promise<string[]> {
  try {
    const listed = (await loadRelayList(pubkey)).items.filter(i => i.write).map(i => i.url)
    if (listed.length) return listed
  } catch {}
  return FALLBACK_RELAYS
}

// The installed apps a configuration can hold: those with an address.
export function configurableApps(): InstalledApp[] {
  return persist.getInstalledApps().filter(a => {
    const addr = addrFor(a)
    return !!addr && !!splitAddr(addr)
  })
}

// The action defaults a configuration can hold: those of a napp with an
// address. As handlers: forced, to the napp's open window when it has one.
export function configurableDefaults(): Array<{ action: string; nappId: string }> {
  const ids = new Set(configurableApps().map(a => a.nappId))
  return Object.entries(routes.listDefaults())
    .filter(([, nappId]) => ids.has(nappId))
    .map(([action, nappId]) => ({ action, nappId }))
}

// Where each napp's remembered picks send its actions, to napps with an
// address: its handler fields. By the napp sending them.
export function rememberedPicks(): Map<string, Array<{ action: string; nappId: string }>> {
  const ids = new Set(configurableApps().map(a => a.nappId))
  const out = new Map<string, Array<{ action: string; nappId: string }>>()
  for (const [caller, actions] of Object.entries(routes.listRoutes())) {
    if (!ids.has(caller)) continue
    const its = Object.entries(actions)
      .filter(([, r]) => ids.has(r.nappId))
      .map(([action, r]) => ({ action, nappId: r.nappId }))
    if (its.length) out.set(caller, its)
  }
  return out
}

export type HalfName = "public" | "private"

// What goes in, and in which half. types: the app types kept; the rest are
// left out, their windows too.
export type Selection = {
  title: string
  types: Set<AppType>
  apps: Map<string, HalfName>
  spaces: Map<string, HalfName>
  handlers: Map<string, HalfName>
  data: Map<string, HalfName>
  theme?: { half: HalfName; value: string }
  // The always-authenticate switch, and the per-relay decisions.
  auth?: HalfName
  relayDecisions?: HalfName
  // Install defaults and each app's grants.
  grants?: HalfName
  // For every app of the type, where no choice for the app says: napps'
  // (nsites' too) and napplets'.
  permissions?: {
    half: HalfName
    napp: Array<{ capability: string; decision: Decision }>
    napplet: Array<{ capability: string; decision: Decision }>
  }
  // Actions left out: all of them, windows' too, or one by key: an app's own
  // `action\n<nappId>`, a remembered pick `pick\n<nappId>\n<action>`.
  noActions?: boolean
  actionsOff?: Set<string>
  // Payload JSON → the name its actions carry it by.
  names?: Map<string, string>
}

// Apps by nappId, spaces by id, handlers by action (from the defaults), data
// by napplet. Only the apps picked go in: windows, handlers, data and
// remembered picks naming another are left out. An app's grants go with it
// when grants are in its half.
export function buildConfiguration(sel: Selection): Configuration {
  const byId = new Map(
    configurableApps()
      .filter(a => sel.types.has(persist.classifyInstalled(a)) && sel.apps.has(a.nappId))
      .map(a => [a.nappId, a])
  )
  const halves = new Map<string, HalfName>()
  for (const [id, half] of sel.apps) if (byId.has(id)) halves.set(id, half)
  const brought = new Map<string, HalfName>()
  const bring = (nappId: string, half: HalfName) => {
    if (halves.has(nappId) || brought.get(nappId) === "public") return
    brought.set(nappId, half)
  }
  const isPrivate = (h: HalfName) => h === "private"

  const current = persist.getCurrentSpaceId()
  const bundles: ConfigBundle[] = []
  for (const s of persist.listSpaces()) {
    const half = sel.spaces.get(s.id)
    if (s.ephemeral || !half) continue
    const placed = (list: NappWindowState[]) => {
      const out: ConfigWindow[] = []
      for (const w of list) {
        const app = !w.system && byId.get(w.nappId)
        if (!app) continue
        bring(app.nappId, half)
        const win = windowOf(addrFor(app)!, w)
        if (sel.noActions) win.actions = []
        out.push(win)
      }
      return out
    }
    const open = persist.getSpaceOpen(s.id)
    const saved = persist.getSpaceSaved(s.id)
    // The saved layout, system windows and which space is current: backups
    // only.
    const priv = isPrivate(half)
    bundles.push({
      id: bundleId(s.id),
      name: s.name,
      private: priv,
      tiled: persist.getSpacePackMode(s.id),
      windows: placed(open),
      systemWindows: !priv
        ? []
        : open
            .filter(w => w.system && w.systemId)
            .map(w => {
              const { addr: _, actions: __, ...rest } = windowOf("", w)
              return { ...rest, system: w.systemId! }
            }),
      saved: priv ? placed(saved.open) : [],
      savedTiled: priv && saved.packMode,
      current: priv && s.id === current
    })
  }

  const handlers: ConfigHandler[] = []
  for (const { action, nappId } of configurableDefaults()) {
    const half = sel.handlers.get(action)
    if (!half || !byId.has(nappId)) continue
    bring(nappId, half)
    handlers.push({
      action,
      addr: addrFor(byId.get(nappId)!)!,
      ...routes.howOf(action),
      private: isPrivate(half)
    })
  }

  for (const [nappId, half] of sel.data) if (byId.has(nappId)) bring(nappId, half)

  // The napps remembered picks go to, and theirs in turn.
  const remembered = rememberedPicks()
  const halfOf = (id: string) => halves.get(id) ?? brought.get(id)
  for (const queue = [...byId.keys()].filter(halfOf); queue.length; ) {
    const from = queue.pop()!
    for (const r of remembered.get(from) ?? []) {
      if (!byId.has(r.nappId) || halfOf(r.nappId)) continue
      bring(r.nappId, halfOf(from)!)
      queue.push(r.nappId)
    }
  }

  const decisions = listDecisions()
  const actionOn = (key: string) => !sel.noActions && !sel.actionsOff?.has(key)
  const apps: ConfigApp[] = []
  for (const app of byId.values()) {
    const half = halfOf(app.nappId)
    if (!half) continue
    const addr = splitAddr(addrFor(app)!)!
    const relays = [...(pool.seenOn.get(app.event!.id) || [])].map(r => r.url)
    const out: ConfigApp = {
      ...addr,
      relays,
      private: isPrivate(half),
      grants: [],
      handlers: (remembered.get(app.nappId) ?? [])
        .filter(r => byId.has(r.nappId) && actionOn(`pick\n${app.nappId}\n${r.action}`))
        .map(r => ({ action: r.action, addr: addrFor(byId.get(r.nappId)!)! })),
      config: []
    }
    const d = app.defaultAction
    if (d && actionOn(`action\n${app.nappId}`)) out.action = fromText(d)
    if (app.petname) out.name = app.petname
    const size = persist.getWindowSize(app.nappId)
    // A window size is a private choice: backups only.
    if (size && isPrivate(half)) out.size = size
    // Settings values are personal: backups only.
    if (isPrivate(half)) out.config = Object.entries(configValues(app.nappId))
    if (sel.grants === half) {
      const p = persist.getPolicy(app.nappId)
      for (const domain of p.domains) {
        out.grants.push({ capability: domain, decision: p.ask?.includes(domain) ? "ask" : "allow" })
      }
      for (const [method, decision] of Object.entries(decisions[app.nappId] ?? {})) {
        if (decision === "allow" || decision === "deny") {
          out.grants.push({ capability: method, decision })
        }
      }
      out.grantVersion = persist.POLICY_VERSION
    }
    apps.push(out)
  }

  const c: Configuration = {
    ...emptyConfiguration(slugify(sel.title), sel.title),
    apps,
    bundles,
    handlers
  }

  if (sel.theme) {
    // The launcher's "auto" is the spec's "system".
    const value = sel.theme.value === "auto" ? "system" : sel.theme.value
    if (isTheme(value)) c.theme = { value, private: isPrivate(sel.theme.half) }
  }
  if (sel.auth) {
    const priv = isPrivate(sel.auth)
    const decision = automaticallyAuthOn() ? "allow" : "ask"
    for (const scope of ["read", "write"] as const) {
      c.relayAuth.push({ scope, decision, private: priv })
    }
  }
  if (sel.relayDecisions) {
    const priv = isPrivate(sel.relayDecisions)
    for (const { url, decision } of listRelayDecisions()) {
      for (const scope of ["read", "write"] as const) {
        c.relayAuth.push({ scope, decision, relay: url, private: priv })
      }
    }
  }
  if (sel.permissions) {
    const priv = isPrivate(sel.permissions.half)
    c.permissions = sel.permissions.napp.map(p => ({ ...p, private: priv }))
    c.nappletPermissions = sel.permissions.napplet.map(p => ({ ...p, private: priv }))
  }
  if (sel.grants) {
    const priv = isPrivate(sel.grants)
    // napp defaults are the nsites' and napps', napplet ones the napplets'.
    const kept = {
      napp: sel.types.has("nsite") || sel.types.has("napp"),
      napplet: sel.types.has("napplet")
    }
    for (const set of ["napp", "napplet"] as const) {
      if (!kept[set]) continue
      c.installDefaults.push({
        set,
        ...persist.getInstallDefaults(set === "napplet"),
        private: priv
      })
    }
  }
  for (const [nappId, half] of sel.data) {
    const app = byId.get(nappId)
    if (!app) continue
    for (const scope of ["shared", "instance"]) {
      const data = storedData(nappId, scope)
      if (Object.keys(data).length) {
        c.storage.push({ addr: addrFor(app)!, scope, data, private: isPrivate(half) })
      }
    }
  }

  if (sel.names?.size) {
    for (const a of actionsOf(c)) {
      const ref = a.payload == null ? undefined : sel.names.get(JSON.stringify(a.payload))
      if (ref) a.ref = ref
    }
  }
  return c
}

// A napplet's data in one scope, key → value.
export function storedData(nappId: string, scope: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const key of persist.nappletStorageKeys(nappId, scope)) {
    const v = persist.nappletStorageGet(nappId, scope, key)
    if (v != null) out[key] = v
  }
  return out
}

// The installed napplets that hold data, with how many keys.
export function appsWithData(): Array<{ nappId: string; keys: number }> {
  return configurableApps()
    .map(a => ({
      nappId: a.nappId,
      keys:
        persist.nappletStorageKeys(a.nappId, "shared").length +
        persist.nappletStorageKeys(a.nappId, "instance").length
    }))
    .filter(a => a.keys > 0)
}

// The payloads more than one of its actions carry, by JSON, in the order they
// come, each with the first action's name.
export function repeatedPayloads(
  c: Configuration
): Map<string, { payload: unknown; action: string }> {
  const seen = new Map<string, { payload: unknown; action: string; n: number }>()
  for (const a of actionsOf(c)) {
    if (a.payload == null) continue
    const json = JSON.stringify(a.payload)
    const s = seen.get(json)
    if (s) s.n++
    else seen.set(json, { payload: a.payload, action: a.name, n: 1 })
  }
  const out = new Map<string, { payload: unknown; action: string }>()
  for (const [json, s] of seen) if (s.n > 1) out.set(json, { payload: s.payload, action: s.action })
  return out
}

function windowOf(addr: string, w: NappWindowState): ConfigWindow {
  const out: ConfigWindow = {
    addr,
    actions: windowActions(w),
    minimized: !!w.status?.minimized,
    onTop: !!w.status?.pinned,
    userSized: !!w.status?.userSized,
    params: []
  }
  if (w.status?.zIndex) out.z = w.status.zIndex
  const params =
    w.params && typeof w.params === "object" && !Array.isArray(w.params) ? w.params : {}
  for (const [key, value] of Object.entries(params)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item != null && typeof item !== "object") out.params.push([key, String(item)])
    }
  }
  if (w.petname) out.name = w.petname
  const p = w.position
  const stage = p?.stage
  if (p && stage && p.height && stage.width > 0 && stage.height > 0) {
    const clamp = (n: number) => Math.min(1, Math.max(0, n))
    out.pos = {
      left: clamp(p.left / stage.width),
      top: clamp(p.top / stage.height),
      width: clamp(p.width / stage.width) || 1,
      height: clamp(p.height / stage.height) || 1
    }
  }
  return out
}

// An app's default action, payload decoded from its link text.
export function defaultActionOf(app: InstalledApp): ConfigAction | null {
  return app.defaultAction ? fromText(app.defaultAction) : null
}

function fromText(d: { name: string; payload: string }): ConfigAction {
  return { name: d.name, payload: d.payload ? decodePayload(d.name, d.payload) : null }
}

// What a window goes in with: its history up to where it is.
export function windowActions(w: NappWindowState): ConfigAction[] {
  return persist.currentActions(w).map(compact)
}

// A resolved event (what view:<kind> windows hold) goes in as a pointer: the
// receiver resolves it again.
function compact(a: { name: string; payload: unknown }): ConfigAction {
  const id = (a.payload as { id?: unknown } | null)?.id
  if (
    a.payload &&
    typeof a.payload === "object" &&
    typeof id === "string" &&
    /^[0-9a-f]{64}$/.test(id)
  ) {
    return { name: a.name, payload: neventEncode({ id }) }
  }
  return { name: a.name, payload: a.payload ?? null }
}

export function bundleId(spaceId: string): string {
  return spaceId.replace(/[^A-Za-z0-9_-]/g, "-") || "space"
}

// ─── saved here, published on demand ────────────────────────────

// An app set or a backup kept on this device, and once published, the signed
// event and the relays that took it. Fetched ones of the account's are kept
// too. An app set's tags are its event's; a backup's are its content, null
// until decrypted.
export type SavedConfig = {
  // An app set's d; a backup's own, or its event id when fetched.
  key: string
  kind: number
  d: string
  // Whose: set once published or fetched. None: saved here, logged out.
  pubkey?: string
  created_at: number
  tags: string[][] | null
  event?: NostrEvent
  relays: string[]
}

const SAVED_KEY = "nostrapps:configurations"

export function listSaved(): SavedConfig[] {
  try {
    const v = JSON.parse(localStorage.getItem(SAVED_KEY) || "[]")
    if (!Array.isArray(v)) return []
    const list = v.flatMap(upgrade)
    const fixed = splitEarlier(list)
    if (fixed || list.length !== v.length || v.some(s => !s.key)) {
      localStorage.setItem(SAVED_KEY, JSON.stringify(list))
    }
    return list
  } catch {
    return []
  }
}

// Saved here before the split, with private tags: a backup of all of it, and
// when it was published, an app set of what an app set holds, newer than the
// published one so publishing it replaces it.
function upgrade(s: any): SavedConfig[] {
  if (s.key) return [s]
  const priv = Array.isArray(s.privateTags) ? s.privateTags : []
  const { privateTags: _, ...rest } = s
  if (!priv.length) return [{ ...rest, key: s.d, kind: CONFIG_KIND }]
  const all = [...s.tags, ...priv]
  const backup: SavedConfig = { ...rest, key: `${s.d}:${s.created_at}`, kind: BACKUP_KIND, tags: all, event: undefined, relays: [] }
  if (!s.event) return [backup]
  const set: SavedConfig = { ...rest, key: s.d, kind: CONFIG_KIND, created_at: s.created_at + 1, tags: publicPart(all), event: undefined, relays: [] }
  return [backup, set]
}

// The first version of upgrade() left a published one's app set as it was
// published, its private part out: it's made again from the backup kept
// beside it. True when one was.
function splitEarlier(list: SavedConfig[]): boolean {
  let fixed = false
  for (const b of list) {
    if (b.kind !== BACKUP_KIND || !b.tags || b.key !== `${b.d}:${b.created_at}`) continue
    const i = list.findIndex(
      a => a.kind === CONFIG_KIND && a.d === b.d && a.event?.created_at === b.created_at
    )
    if (i < 0) continue
    const { event: _, ...a } = list[i]
    list[i] = { ...a, created_at: b.created_at + 1, tags: publicPart(b.tags), relays: [] }
    fixed = true
  }
  return fixed
}

// What an app set holds of these tags: no grants, install defaults, relay
// choices or napplet data.
function publicPart(tags: string[][]): string[][] {
  const c = parseBackup(tags)
  if (!c) return tags
  c.storage = []
  c.relayAuth = []
  c.installDefaults = []
  for (const a of c.apps) {
    a.grants = []
    delete a.grantVersion
  }
  return writeConfiguration(c).tags
}

function keep(s: SavedConfig): SavedConfig {
  localStorage.setItem(SAVED_KEY, JSON.stringify([...listSaved().filter(x => x.key !== s.key), s]))
  return s
}

export function getSaved(key: string): SavedConfig | undefined {
  return listSaved().find(s => s.key === key)
}

export function forgetSaved(key: string) {
  localStorage.setItem(SAVED_KEY, JSON.stringify(listSaved().filter(x => x.key !== key)))
}

// A new one, not published. An app set takes the place of any of the same d;
// a backup is one more.
export function saveLocal(c: Configuration, kind: number, pubkey?: string): SavedConfig {
  const { tags, privateTags } = writeConfiguration(c)
  const backup = kind === BACKUP_KIND
  const key = backup ? `${c.d}:${Date.now().toString(36)}` : c.d
  const created_at = Math.max(Math.floor(Date.now() / 1000), (getSaved(key)?.created_at ?? 0) + 1)
  return keep({
    key,
    kind,
    d: c.d,
    ...(pubkey ? { pubkey } : {}),
    created_at,
    // A backup's d is optional: none when it has none.
    tags: backup ? [...tags, ...privateTags].filter(t => t[0] !== "d" || t[1]) : tags,
    relays: []
  })
}

// One of the account's from relays. An app set: kept when it's newer than the
// one here. A backup: kept as it is. Either way, its relays are added when
// it's the one here.
export function keepFetched(e: NostrEvent): SavedConfig | null {
  const seen = [...(pool.seenOn.get(e.id) || [])].map(r => normalizeURL(r.url))
  const same = listSaved().find(s => s.event?.id === e.id)
  if (same) return keep({ ...same, relays: [...new Set([...same.relays, ...seen])] })
  if (e.kind === BACKUP_KIND) {
    return keep({ key: e.id, kind: e.kind, d: "", pubkey: e.pubkey, created_at: e.created_at, tags: null, event: e, relays: seen })
  }
  const d = e.tags.find(t => t[0] === "d")?.[1]
  if (d == null) return null
  const had = getSaved(d)
  if (had && had.created_at >= e.created_at) return had
  return keep({ key: d, kind: e.kind, d, pubkey: e.pubkey, created_at: e.created_at, tags: e.tags, event: e, relays: seen })
}

// A backup's content, decrypted.
export async function openBackup(s: SavedConfig, pubkey: string): Promise<SavedConfig> {
  if (s.tags || !s.event) return s
  const tags = JSON.parse(await currentSigner().nip44.decrypt(pubkey, s.event.content))
  const list = Array.isArray(tags) ? tags : []
  const d = list.find((t: unknown) => Array.isArray(t) && t[0] === "d")?.[1]
  const opened = { ...s, tags: list, d: typeof d === "string" ? d : "" }
  return getSaved(s.key) ? keep(opened) : opened
}

// What it holds. Null for a backup not yet decrypted.
export function configurationOf(s: SavedConfig): Configuration | null {
  if (!s.tags) return null
  return s.kind === BACKUP_KIND ? parseBackup(s.tags) : parseConfiguration({ tags: s.tags })
}

// The relays it's published to, and why: the account's write relays, and for
// an app set the napp relays, where the Apps window looks for them.
export async function publishRelays(
  kind: number,
  pubkey?: string
): Promise<Array<{ url: string; why: string }>> {
  const out = new Map<string, string>()
  if (pubkey) for (const url of await writeRelays(pubkey)) out.set(normalizeURL(url), "outbox")
  if (kind === CONFIG_KIND) {
    for (const url of NAPP_RELAYS) if (!out.has(normalizeURL(url))) out.set(normalizeURL(url), "napp relays")
  }
  return [...out].map(([url, why]) => ({ url, why }))
}

type Outcome = { relay: string; ok: boolean; reason: string }

// Sent to these relays, signed first when it isn't yet. The relays that took
// it are kept.
export async function sendSaved(
  s: SavedConfig,
  pubkey: string,
  relays: string[],
  onStep?: (step: string) => void
): Promise<{ saved: SavedConfig; outcomes: Outcome[] }> {
  if (!s.event) {
    if (!s.tags) throw new Error("it isn't decrypted")
    const signer = currentSigner()
    let tags = s.tags
    let content = ""
    if (s.kind === BACKUP_KIND) {
      onStep?.("encrypting…")
      content = await signer.nip44.encrypt(pubkey, JSON.stringify(s.tags))
      tags = []
    }
    onStep?.("signing…")
    const event = await signer.signEvent({ kind: s.kind, created_at: s.created_at, tags, content })
    s = { ...s, pubkey, event, relays: [] }
  }
  onStep?.("publishing…")
  const outcomes = await publishOutcomes(relays, pool.publish(relays, s.event!, { onauth: onRelayAuth }))
  const took = outcomes.filter(o => o.ok).map(o => normalizeURL(o.relay))
  const saved = keep({ ...s, relays: [...new Set([...s.relays, ...took])] })
  return { saved, outcomes }
}

// Gone from here, and when published, a deletion request (kind 5) to the
// relays that took it and the account's write relays.
export async function deleteSaved(
  s: SavedConfig,
  pubkey: string,
  onStep?: (step: string) => void
): Promise<Outcome[]> {
  let outcomes: Outcome[] = []
  if (s.event) {
    onStep?.("signing…")
    const event = await currentSigner().signEvent({
      kind: 5,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ["e", s.event.id],
        ...(s.kind === CONFIG_KIND ? [["a", `${s.kind}:${s.event.pubkey}:${s.d}`]] : []),
        ["k", String(s.kind)]
      ],
      content: ""
    })
    const relays = [...new Set([...s.relays, ...(await writeRelays(pubkey)).map(normalizeURL)])]
    onStep?.("deleting…")
    outcomes = await publishOutcomes(relays, pool.publish(relays, event, { onauth: onRelayAuth }))
  }
  forgetSaved(s.key)
  return outcomes
}

// The account's own: its app sets, the newest per d, and its backups.
export async function fetchOwnConfigurations(pubkey: string): Promise<NostrEvent[]> {
  const relays = await configRelays(pubkey)
  const events = await pool.querySync(
    relays,
    { kinds: [CONFIG_KIND, BACKUP_KIND], authors: [pubkey] },
    { maxWait: 4000 }
  )
  const newest = new Map<string, NostrEvent>()
  for (const e of events) {
    const d = e.kind === BACKUP_KIND ? e.id : e.tags.find(t => t[0] === "d")?.[1]
    if (d == null) continue
    const seen = newest.get(d)
    if (!seen || e.created_at > seen.created_at) newest.set(d, e)
  }
  return [...newest.values()].sort((a, b) => b.created_at - a.created_at)
}

// Where the account's configurations may be: its whole relay list as the
// relays have it now (a list cached here can be days old), the usual
// relays and the napp relays.
async function configRelays(pubkey: string): Promise<string[]> {
  let listed: string[] = []
  try {
    listed = (await loadRelayList(pubkey, [], true)).items.map(i => i.url)
  } catch {}
  return [
    ...new Set(
      [...listed, ...(await writeRelays(pubkey)), ...FALLBACK_RELAYS, ...NAPP_RELAYS].map(normalizeURL)
    ),
  ]
}

// ─── applying ───────────────────────────────────────────────────

export function appNaddr(a: ConfigApp): string {
  return naddrEncode({ kind: a.kind, pubkey: a.pubkey, identifier: a.d, relays: a.relays })
}

// The apps not installed yet, with the grants the configuration has for
// each, for the one permission screen.
// An app's grants say everything for it; without them, the install defaults
// with the configuration's permissions for its type laid over.
export function appsToGrant(
  c: Configuration
): Array<{ nappId: string; naddr: string; version?: string; current?: NappPolicy }> {
  const napps = permissionsByDomain(c.permissions)
  const napplets = permissionsByDomain(c.nappletPermissions)
  return c.apps
    .map(a => ({ a, nappId: nappIdOf(a.addr) }))
    .filter(({ nappId }) => !persist.getInstalledApp(nappId))
    .map(({ a, nappId }) => {
      const napplet = a.kind === 35129
      const permits = napplet ? napplets : napps
      let current = grantsOf(a).policy
      if (!current && permits.size) {
        const defaults = persist.getInstallDefaults(napplet)
        const on = new Set([...DOMAINS].filter(d => !defaults.off.includes(d)))
        const ask = new Set(defaults.ask)
        for (const [domain, decision] of permits) {
          if (decision === "deny") on.delete(domain)
          else on.add(domain)
          if (decision === "ask") ask.add(domain)
          else ask.delete(domain)
        }
        current = { domains: [...on], ask: [...ask].filter(d => on.has(d)) }
      }
      return { nappId, naddr: appNaddr(a), version: a.id, ...(current ? { current } : {}) }
    })
}

// What the configuration grants an app itself: a policy, and methods decided on
// their own. Either undefined: it doesn't say, and what's here stays.
export function grantsOf(a: ConfigApp): { policy?: NappPolicy; methods?: ConfigApp["grants"] } {
  const domains = a.grants.filter(g => DOMAINS.has(g.capability) && g.decision !== "deny")
  const methods = a.grants.filter(g => !DOMAINS.has(g.capability))
  return {
    ...(domains.length || a.grantVersion
      ? {
          policy: {
            domains: domains.map(g => g.capability),
            ask: domains.filter(g => g.decision === "ask").map(g => g.capability)
          }
        }
      : {}),
    ...(methods.length || a.grantVersion ? { methods } : {})
  }
}

// One switch here for reads and writes, and one decision per relay: the
// stricter of the two scopes. The switch, under "", off is asking: there's no
// deny. A relay that's no url is skipped.
export function relayAuthOf(c: Configuration): Map<string, Decision> {
  const out = new Map<string, Decision>()
  for (const r of c.relayAuth) {
    let key = ""
    try {
      if (r.relay) key = normalizeURL(r.relay)
    } catch {
      continue
    }
    const had = out.get(key)
    if (!had || STRICT[r.decision] > STRICT[had]) out.set(key, r.decision)
  }
  return out
}

// Just its apps, the ones not here yet: no spaces, actions, permissions or
// settings of its own.
export function justApps(c: Configuration): Configuration {
  return {
    ...emptyConfiguration(c.d, c.title),
    apps: c.apps
      .filter(a => !persist.getInstalledApp(nappIdOf(a.addr)))
      .map(({ addr, kind, pubkey, d, relays, private: priv, id, name }) => ({
        addr,
        kind,
        pubkey,
        d,
        relays,
        private: priv,
        id,
        name,
        grants: [],
        handlers: [],
        config: []
      }))
  }
}

// Some of its apps' manifests, each as it's found and again when a newer one
// is: asked once of the relays the configuration names for it and the napp
// relays, unless told where. Returns what stops it.
export function findManifests(
  apps: ConfigApp[],
  found: (addr: string, manifest: NostrEvent) => void,
  where: (a: ConfigApp) => string[] = a => [...a.relays, ...NAPP_RELAYS]
): () => void {
  const byRelay = new Map<string, ConfigApp[]>()
  for (const a of apps) {
    const urls = where(a).flatMap(r => {
      try {
        return normalizeURL(r)
      } catch {
        return []
      }
    })
    for (const url of new Set(urls)) byRelay.set(url, [...(byRelay.get(url) ?? []), a])
  }
  if (!byRelay.size) return () => {}
  const wanted = new Set(apps.map(a => a.addr))
  const newest = new Map<string, number>()
  const stop = new AbortController()
  pool.subscribeMap(
    [...byRelay].map(([url, list]) => ({
      url,
      filter: {
        kinds: [...new Set(list.map(a => a.kind))],
        authors: [...new Set(list.map(a => a.pubkey))],
        "#d": [...new Set(list.map(a => a.d))]
      }
    })),
    {
      label: "configuration-apps",
      maxWait: 4000,
      abort: stop.signal,
      onevent(e) {
        const addr = `${e.kind}:${e.pubkey}:${e.tags.find(t => t[0] === "d")?.[1] ?? ""}`
        if (!wanted.has(addr) || (newest.get(addr) ?? -1) >= e.created_at) return
        newest.set(addr, e.created_at)
        found(addr, e)
      },
      oneose: () => stop.abort()
    }
  )
  return () => stop.abort()
}

// The permissions that name a domain here. image-link names none.
function permissionsByDomain(list: Configuration["permissions"]): Map<string, Decision> {
  return new Map(list.filter(p => DOMAINS.has(p.capability)).map(p => [p.capability, p.decision]))
}

const STRICT: Record<Decision, number> = { allow: 0, ask: 1, deny: 2 }

export interface ApplyIO {
  // Install from an naddr without opening a window; resolves to the nappId.
  // A version: that one when it's found, else the latest.
  install(naddr: string, version?: string): Promise<string>
  // An installed app older than `version`, updated to it when it's found.
  updateTo?(naddr: string, version: string): Promise<void>
  // Apps granted on the one screen before applying: their grants stand.
  granted?: Set<string>
  setTheme(choice: string): void
  onStep?(text: string): void
}

// What a grant names: a policy domain (allowed or asked), or else a method
// decided on its own.
const DOMAINS = new Set([...persist.ALL_REQUIRES, ...persist.IDENTITY_ROWS, "identity", "link", "dev"])

// Put a configuration in place, both halves: its apps installed and set up,
// who takes which action, settings, relay choices and napplet data. Never
// uninstalls, and what isn't in it stays, so a second run retries just what
// failed. Resolves to the apps that didn't install, and finish(), which puts
// its bundles in as spaces (one with a space's id replaces it): call it right
// before reloading, so nothing live writes over the new document in between.
export async function applyConfiguration(
  c: Configuration,
  io: ApplyIO
): Promise<{ failed: Array<{ name: string; reason: string }>; finish(): void }> {
  const failed: Array<{ name: string; reason: string }> = []

  if (c.theme) io.setTheme(c.theme.value === "system" ? "auto" : c.theme.value)
  for (const [relay, decision] of relayAuthOf(c)) {
    if (!relay) setAutomaticallyAuth(decision === "allow")
    else if (decision === "ask") forgetRelayDecision(relay)
    else rememberRelayDecision(relay, decision === "allow")
  }
  for (const d of c.installDefaults) {
    persist.setInstallDefaults(d.set === "napplet", { off: d.off, ask: d.ask })
  }

  const ids = new Map<string, string>()
  for (const [i, a] of c.apps.entries()) {
    const nappId = nappIdOf(a.addr)
    const name = a.name || a.d || "app"
    const { policy, methods } = grantsOf(a)
    // The grant first: an install that finds one stored skips its permission
    // screen.
    if (policy && !io.granted?.has(nappId)) persist.setPolicy(nappId, policy, a.grantVersion)
    if (!persist.getInstalledApp(nappId)) {
      io.onStep?.(`installing ${name} (${i + 1}/${c.apps.length})…`)
      try {
        await io.install(appNaddr(a), a.id)
      } catch (err: any) {
        failed.push({ name, reason: err?.message || String(err) })
        continue
      }
    } else if (a.id && io.updateTo) {
      // Installed at that version or newer, it's kept.
      io.onStep?.(`checking ${name} (${i + 1}/${c.apps.length})…`)
      try {
        await io.updateTo(appNaddr(a), a.id)
      } catch (err: any) {
        failed.push({ name, reason: `update: ${err?.message || err}` })
      }
    }
    ids.set(a.addr, nappId)
    if (methods) {
      clearDecisions(nappId)
      for (const g of methods) setDecision(nappId, g.capability, g.decision)
    }
    if (a.action) persist.setDefaultAction(nappId, toText(a.action))
    if (a.size) persist.rememberWindowSize(nappId, a.size.width, a.size.height)
    if (a.config.length) {
      // Merged: secret values never went in, so the ones kept here stay.
      const { schema, values } = persist.getNappletConfig(nappId)
      persist.setNappletConfigValues(nappId, {
        ...values,
        ...persist.coerceConfigValues(schema, Object.fromEntries(a.config))
      })
    }
  }

  // Who takes what, now that the napps are in.
  for (const h of c.handlers) {
    const to = ids.get(h.addr)
    if (to) routes.setDefault(h.action, to, { mode: h.mode, singleton: h.singleton })
  }
  for (const a of c.apps) {
    const from = ids.get(a.addr)
    if (!from) continue
    for (const h of a.handlers) {
      const to = ids.get(h.addr)
      if (to) routes.setRoute(from, h.action, { nappId: to })
    }
  }
  for (const st of c.storage) {
    const nappId = ids.get(st.addr)
    if (!nappId) continue
    for (const [key, value] of Object.entries(st.data)) {
      persist.nappletStorageSet(nappId, st.scope, key, value)
    }
  }

  const finish = () => {
    if (!c.bundles.length) return
    let serial = 1
    // Positions are fractions of the window area: as pixels of a 1000×1000
    // stage, which a window scales from to the one it opens on.
    const common = (w: Omit<ConfigWindow, "addr" | "actions">) => ({
      status: { minimized: w.minimized, pinned: w.onTop, userSized: w.userSized, zIndex: w.z ?? 0 },
      ...(w.pos
        ? {
            position: {
              left: w.pos.left * 1000,
              top: w.pos.top * 1000,
              width: w.pos.width * 1000,
              height: w.pos.height * 1000,
              stage: { width: 1000, height: 1000 }
            }
          }
        : {}),
      ...(w.params.length ? { params: paramsOf(w.params) } : {})
    })
    const place = (w: ConfigWindow): NappWindowState | null => {
      const app = ids.get(w.addr) && persist.getInstalledApp(ids.get(w.addr)!)
      if (!app) return null
      return {
        nappId: app.nappId,
        instanceId: `config:${serial++}`,
        petname: w.name || app.petname,
        ...common(w),
        ...(w.actions.length ? { loadedActions: w.actions.map(a => ({ name: a.name, payload: a.payload })) } : {})
      }
    }
    const placed = (ws: ConfigWindow[]) => ws.map(place).filter((w): w is NappWindowState => !!w)
    // An app set carries no saved layout: its windows are the space's, as a
    // new space's are.
    const incoming: SpaceData[] = c.bundles.map(b => {
      const open = [
        ...placed(b.windows),
        ...b.systemWindows.map(w => ({
          nappId: `__${w.system}__`,
          instanceId: `system:${w.system}:config-${serial++}`,
          petname: w.name || w.system,
          system: true,
          systemId: w.system,
          ...common(w)
        }))
      ]
      const fresh = !b.saved.length
      return {
        id: b.id,
        name: b.name,
        open,
        saved: fresh ? open : placed(b.saved),
        packMode: b.tiled,
        savedPackMode: fresh ? b.tiled : b.savedTiled
      }
    })
    const taken = new Set(incoming.map(s => s.id))
    const kept: SpaceData[] = persist
      .listSpaces()
      .filter(s => !s.ephemeral && !taken.has(s.id))
      .map(s => {
        const saved = persist.getSpaceSaved(s.id)
        return {
          id: s.id,
          name: s.name,
          open: persist.getSpaceOpen(s.id),
          saved: saved.open,
          packMode: persist.getSpacePackMode(s.id),
          savedPackMode: saved.packMode
        }
      })
    const current = c.bundles.find(b => b.current)?.id ?? persist.getCurrentSpaceId()
    const list = [...kept, ...incoming]
    persist.replaceSpaces({
      current: list.some(s => s.id === current) ? current : list[0].id,
      list
    })
  }
  return { failed, finish }
}

function toText(a: ConfigAction): { name: string; payload: string } {
  const payload = a.payload == null ? "" : (encodePayload(a.name, a.payload) ?? "")
  return { name: a.name, payload }
}

function paramsOf(pairs: Array<[string, string]>): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const [k, v] of pairs) (out[k] ??= []).push(v)
  return out
}

// ─── defaults ───────────────────────────────────────────────────

// Everything here, all of it private: what a setup is saved as before it's
// replaced.
export function wholeSelection(title: string, theme: string): Selection {
  const priv = (): HalfName => "private"
  return {
    title,
    types: new Set<AppType>(["nsite", "napp", "napplet"]),
    apps: new Map(configurableApps().map(a => [a.nappId, priv()])),
    spaces: new Map(
      persist
        .listSpaces()
        .filter(s => !s.ephemeral)
        .map(s => [s.id, priv()])
    ),
    handlers: new Map(configurableDefaults().map(d => [d.action, priv()])),
    data: new Map(appsWithData().map(a => [a.nappId, priv()])),
    theme: { half: "private", value: theme },
    auth: "private",
    relayDecisions: "private",
    grants: "private"
  }
}

// Whether there's nothing here worth going back to: no apps installed, no
// napp windows in a space, no action routes, grants or napplet data. Theme,
// relay choices and install defaults alone don't count.
export function nothingToKeep(): boolean {
  const spaces = persist.listSpaces().filter(s => !s.ephemeral)
  const napps = (ws: NappWindowState[]) => ws.some(w => !w.system)
  return (
    !persist.getInstalledApps().length &&
    !spaces.some(s => napps(persist.getSpaceOpen(s.id)) || napps(persist.getSpaceSaved(s.id).open)) &&
    !Object.keys(routes.listRoutes()).length &&
    !Object.keys(routes.listDefaults()).length &&
    !Object.keys(listDecisions()).length &&
    !appsWithData().length
  )
}

// The setup as a backup, saved here, before it's replaced.
export function saveCurrent(title: string, theme: string, pubkey?: string): SavedConfig {
  return saveLocal(buildConfiguration(wholeSelection(title, theme)), BACKUP_KIND, pubkey)
}
