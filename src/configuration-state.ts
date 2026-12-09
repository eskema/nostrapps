// Configurations from and for the launcher: what's installed and the spaces,
// as a kind 35133 event (configuration.ts), and the account's own on relays.
// Public only for now.
import { pool } from "@nostr/gadgets/global"
import type { NostrEvent } from "@nostr/tools/core"
import { neventEncode } from "@nostr/tools/nip19"
import * as persist from "./persistence.js"
import { addrFor, configValues, writeRelays } from "./backup.js"
import {
  CONFIG_KIND,
  configurationEvent,
  splitAddr,
  type ConfigAction,
  type ConfigApp,
  type ConfigBundle,
  type ConfigWindow,
  type Configuration
} from "./configuration.js"
import { decodePayload, slugify } from "./share-link.js"
import { NAPP_RELAYS } from "./nsite/fetch.js"
import { onRelayAuth } from "./relay-auth.js"
import { currentSigner } from "./signers/index.js"
import { publishOutcomes } from "./utils.js"
import type { InstalledApp, NappWindowState } from "./types.js"

// The installed apps a configuration can hold: napps with an address.
export function configurableApps(): InstalledApp[] {
  return persist.getInstalledApps().filter(a => {
    const addr = addrFor(a)
    return !!addr && !!splitAddr(addr)
  })
}

// Apps by nappId, spaces by id. A picked space's apps go in with it: a window
// whose app isn't listed is dropped by readers.
export function buildConfiguration(opts: {
  title: string
  apps: Set<string>
  spaces: Set<string>
}): Configuration {
  const byId = new Map(configurableApps().map(a => [a.nappId, a]))
  const picked = new Set([...opts.apps].filter(id => byId.has(id)))

  const bundles: ConfigBundle[] = []
  for (const s of persist.listSpaces()) {
    if (s.ephemeral || !opts.spaces.has(s.id)) continue
    const windows: ConfigWindow[] = []
    for (const w of persist.getSpaceOpen(s.id)) {
      const app = !w.system && byId.get(w.nappId)
      if (!app) continue
      picked.add(app.nappId)
      windows.push(windowOf(addrFor(app)!, w))
    }
    bundles.push({
      id: bundleId(s.id),
      name: s.name,
      private: false,
      tiled: persist.getSpacePackMode(s.id),
      windows
    })
  }

  const apps: ConfigApp[] = []
  for (const app of byId.values()) {
    if (!picked.has(app.nappId)) continue
    const addr = splitAddr(addrFor(app)!)!
    const relay = [...(pool.seenOn.get(app.event!.id) || [])][0]?.url ?? ""
    const out: ConfigApp = { ...addr, relay, private: false, grants: [], config: [] }
    const d = app.defaultAction
    if (d) out.action = fromText(d)
    if (app.petname) out.name = app.petname
    const size = persist.getWindowSize(app.nappId)
    if (size) out.size = size
    out.config = Object.entries(configValues(app.nappId))
    apps.push(out)
  }

  return { d: slugify(opts.title), title: opts.title, apps, bundles }
}

function windowOf(addr: string, w: NappWindowState): ConfigWindow {
  const out: ConfigWindow = {
    addr,
    actions: windowActions(w),
    minimized: !!w.status?.minimized,
    onTop: !!w.status?.pinned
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

function bundleId(spaceId: string): string {
  return spaceId.replace(/[^A-Za-z0-9_-]/g, "-") || "space"
}

// Signed and sent to the account's write relays and the napp relays, where
// the Apps window looks for them.
export async function publishConfiguration(
  c: Configuration,
  pubkey: string,
  onStep?: (step: string) => void
): Promise<{ event: NostrEvent; outcomes: Array<{ relay: string; ok: boolean; reason: string }> }> {
  onStep?.("signing…")
  const event = await currentSigner().signEvent(configurationEvent(c))
  onStep?.("publishing…")
  const relays = await configRelays(pubkey)
  const outcomes = await publishOutcomes(
    relays,
    pool.publish(relays, event, { onauth: onRelayAuth })
  )
  return { event, outcomes }
}

// The account's own, the newest per d.
export async function fetchOwnConfigurations(pubkey: string): Promise<NostrEvent[]> {
  const relays = await configRelays(pubkey)
  const events = await pool.querySync(
    relays,
    { kinds: [CONFIG_KIND], authors: [pubkey] },
    { maxWait: 4000 }
  )
  const newest = new Map<string, NostrEvent>()
  for (const e of events) {
    const d = e.tags.find(t => t[0] === "d")?.[1]
    if (d == null) continue
    const seen = newest.get(d)
    if (!seen || e.created_at > seen.created_at) newest.set(d, e)
  }
  return [...newest.values()].sort((a, b) => b.created_at - a.created_at)
}

async function configRelays(pubkey: string): Promise<string[]> {
  return [...new Set([...(await writeRelays(pubkey)), ...NAPP_RELAYS])]
}
