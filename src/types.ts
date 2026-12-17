import { VerifiedEvent } from "@nostr/tools"
import type { EventTemplate, NostrEvent } from "@nostr/tools/pure"

declare global {
  interface Window {
    nostr?: {
      getPublicKey(): Promise<string>
      signEvent(event: EventTemplate): Promise<VerifiedEvent>
      nip04: {
        encrypt(pubkey: string, plaintext: string): Promise<string>
        decrypt(pubkey: string, ciphertext: string): Promise<string>
      }
      nip44: {
        encrypt(pubkey: string, plaintext: string): Promise<string>
        decrypt(pubkey: string, ciphertext: string): Promise<string>
      }
    }
    showDirectoryPicker?(): Promise<FileSystemDirectoryHandle>
  }
}

export interface Signer {
  getPublicKey(): Promise<string>
  signEvent(event: EventTemplate): Promise<VerifiedEvent>
  nip04: {
    encrypt(pubkey: string, plaintext: string): Promise<string>
    decrypt(pubkey: string, ciphertext: string): Promise<string>
  }
  nip44: {
    encrypt(pubkey: string, plaintext: string): Promise<string>
    decrypt(pubkey: string, ciphertext: string): Promise<string>
  }
}

export type NappWindowState = {
  nappId: string
  instanceId: string
  petname: string
  system?: boolean
  systemId?: string
  status: Status
  position?: Position
  params?: any
  // The window's history as actions, replayed in order on restore; the last
  // `actionsAhead` of them are forward of where the window is.
  loadedActions?: Array<{ name: string; payload: unknown }>
  actionsAhead?: number
}

// A saved window configuration (a "space" / workspace).
// `open` is the live working set (what you see / get restored when you switch
// in); `saved` is the committed snapshot you can reset back to. Switching
// preserves `open`; Save commits open→saved; Reset reverts open←saved.
export interface SpaceData {
  id: string
  name: string
  open: NappWindowState[]
  saved: NappWindowState[]
  packMode: boolean
  savedPackMode: boolean
}

export interface SpacesState {
  current: string
  list: SpaceData[]
}

// Maximized is a local toggle, never persisted.
export type Status = {
  minimized: boolean
  pinned: boolean
  userSized: boolean
  zIndex: number
}

export type Position = {
  left: number
  top: number
  width: number
  height?: number
  // The stage's inner size these pixels were set against. Restored on a stage
  // of another size, the window scales from it.
  stage?: { width: number; height: number }
}

export type NappWindow = {
  root: HTMLDivElement
  iframe: HTMLIFrameElement | null
  canvas: HTMLCanvasElement | null
  body: HTMLDivElement
  titleEl: HTMLSpanElement
  close(): void
  destroy(): void
  getState(): NappWindowState
  focus(): void
  notifyState(): void
  setIframe(src: string, sandbox?: string): void
  /** Reload the napp page (via bridge.js — the parent can't drive a
   *  cross-origin frame's history). No-op for system napps. */
  reload(): void
  /** Take the window down without its close callbacks: nothing is recorded,
   *  nothing wiped. For erase all data, which does both itself. */
  unmount(): void
  systemId?: string
}

export type MessageData =
  | {
      __nostrapps: "napp-action-registered"
      instanceId: string
      idx: number | undefined
      pattern: string
    }
  | {
      // The napp's history changed (bridge.js keeps it): the actions of its
      // entries in order, `ahead` of them past the current one.
      __nostrapps: "napp-history"
      instanceId: string
      actions: Array<{ name: string; payload: unknown }>
      ahead: number
    }
  | {
      __nostrapps: "napp-dispatch-action"
      requestId: string
      idx: number | undefined
      name: string
      payload: unknown
      // The action as dispatched (before view resolution), which is what the
      // window's history keeps for the launcher.
      record: { name: string; payload: unknown }
    }
  | {
      __nostrapps: "napp-dispatch-result"
      requestId: string
      result?: unknown
      error?: string
    }
  | {
      __nostrapps: "rpc"
      id: string
      method: string
      params: any
      instanceId?: string
    }
  | {
      __nostrapps: "rpc-result"
      id: string
      result: unknown
    }
  | {
      __nostrapps: "napp-ready"
      instanceId: string
    }
  | {
      __nostrapps: "napp-theme-change"
      theme: string
      // Resolved color tokens from the launcher's active theme, forwarded so
      // napps can match the launcher's surface/text without hardcoding values.
      vars?: Record<string, string>
    }
  | {
      __nostrapps: "napp-feed-callback"
      callbackId: string
      events: unknown[]
    }
  | {
      __nostrapps: "napp-link"
      url: string
      instanceId: string
    }
  | {
      __nostrapps: "napp-close"
      instanceId: string
    }

// Per-napp security policy: the single list of capabilities the user granted.
// One vocabulary, two enforcement paths — NAP domains (identity/theme/storage/
// resource/relay) are serviced by the host over the bridge; the launcher-local
// values are enforced by the service worker: `network` relaxes the CSP (its
// absence seals the napp to its own origin — see LOCKED_CSP in sw.js), and `ui`
// injects the shared component kit (napp-ui.css). A napplet with no stored
// policy is fully locked; a legacy nsite/napp with none keeps identity+network
// (it predates the policy system — see getPolicy).
export type NappPolicy = {
  domains: string[]
  // Granted rows that still ask on every call.
  ask?: string[]
}

// nsite = kind 35128; napp = kind 35130; wasm napp = kind 35131; napplet =
// a self-contained kind-35129 app. What an app is is its kind; tags describe.
// A wasm napp is a napp whose window is a canvas rather than a page.
export type AppType = "nsite" | "napp" | "napplet" | "invalid"

// How an app presents itself. "normal" = a regular window; "auxiliary" =
// eligible for ephemeral floating-menu dispatch via napp.action(...,
// {auxiliary: true}); "headless" = no UI (reserved). Absent means ["normal"].
export type NappMode = "normal" | "auxiliary" | "headless"

export type NappInitialSize = {
  width: number
  height: number
}

export type InstalledApp = {
  nappId: string
  icon: string
  title: string
  petname: string
  actions: string[]
  // "modes" the app advertises (["mode", "<mode>"] manifest tags, or a
  // `modes` array in metadata.json). Absent/empty implies ["normal"].
  modes?: NappMode[]
  // The manifest kind for apps that have one (35128/35130/35131), stored for
  // local/dev/temp records that carry no event. Published records read it off
  // `event` instead.
  kind?: number
  // Preferred size for the ephemeral floating window used in auxiliary
  // dispatch (["initial_size", "<width>", "<height>"] manifest tags, or an
  // `initial_size` {width, height} object in metadata.json).
  initialSize?: NappInitialSize
  // NIP-5D capability domains this app declared (a napp's ["requires",
  // "<domain>"] tags, a napplet's R and O tags, or a `requires` array in
  // metadata.json). Declaring any is
  // what marks the app as a napplet; relay installs carry the manifest event
  // itself, so this field is only populated for local/dev/temp apps.
  requires?: string[]
  // Apps without a manifest (dev, local): the metadata's description. A relay
  // install reads the manifest's tag instead.
  description?: string
  event?: NostrEvent
  // Opened from a share link and not kept yet: the record is memory-only and
  // the origin is swept on the next boot. Same id as the install would have.
  temporary?: boolean
  // Local napplets only: the folder's index.html, kept so reload can rebuild
  // the srcdoc (published napplets re-fetch from Blossom via `event` instead).
  html?: string
  // Unix seconds of the FIRST install, kept across updates. Orders the installed
  // list, and stands in as the card's date for apps with no manifest event (no
  // publish date of their own). Absent on apps installed before it was stamped.
  installedAt?: number
  // Unix seconds of the last update, a newer manifest over an installed one.
  // Lifts the app to the top of the installed list; installedAt stays put.
  updatedAt?: number
  // Local apps a dev napp installed (napp.dev.installLocal): that napp's id.
  // It replaces them without asking; any other napp asks first. Absent for a
  // picked folder.
  installedBy?: string
  // What a fresh window of the app opens with, in a share link's text form
  // (share-link.ts decodePayload).
  defaultAction?: DefaultAction
}

export type DefaultAction = { name: string; payload: string }

export interface SuggestionItem {
  source: "system" | "action" | "open" | "napp" | "recent"
  // For "open" / "napp" rows: which flavor the app is, so the row can read
  // "nsite" / "napp" / "napplet" instead of the generic "napp" source label.
  appType?: AppType
  nappId?: string
  instanceId?: string
  petname?: string | null
  // For "open" / "napp" rows, what the Apps card shows: the one <img> src its
  // icon loads from (probed once per app, see main.ts; null when none works),
  // and its author's pubkey — or, for apps with no manifest, the label standing
  // in for one ("dev" / "temp" / "local").
  icon?: Promise<string | null>
  // Which icon that is for (the manifest version): a change rebuilds the row.
  iconKey?: string
  author?: string | null
  authorLabel?: string | null
  raw?: string
  slash?: string
  systemId?: string
  actionId?: string
  // For "open" items: which space the window lives in (the input is a global
  // view across all spaces). spaceCurrent marks windows in the active space.
  spaceId?: string
  spaceName?: string
  spaceCurrent?: boolean
  // For "recent" rows: the link that brings back what it was — a link opened
  // or a space deleted — and how long ago, as the row says it.
  link?: string
  kind?: "link" | "space"
  when?: string
}

export interface SystemNappDef {
  id: string
  title: string
  slash?: string
  // Actions it takes, like an app's ("view" is every view:<kind>), as a
  // fallback: only when no app handles one.
  actions?: string[]
  // The height its window opens at. Without one the window is measured against
  // what the napp mounted with — right for a panel that shows all it has, wrong
  // for one whose content streams in (a list, a log).
  height?: number
  mount(
    container: HTMLElement,
    ctx: SystemCtx,
    opts?: {
      params?: any
      // Re-measure the window against what the napp shows now. For a view the
      // user just switched to — never for data arriving on its own.
      fit?(): void
      onStateChange?(state: NappWindowState): void
    }
  ): { unmount(): void; action?(name: string, payload: unknown): unknown } | void
}

export interface SystemCtx {
  account: {
    getPubkey(): string | null
    getType(): string | null
    subscribe(fn: (pk: string | null) => void): () => void
  }
  apps: {
    get(nappId: string): InstalledApp | undefined
    list(): Array<InstalledApp>
    events(): NostrEvent[]
    subscribe(fn: () => void): () => void
    setDefaultAction(nappId: string, action: DefaultAction | null): void
  }
  theme: {
    get(): string
    set(choice: string): void
    subscribe(fn: (choice: string) => void): () => void
  }
  logs: {
    history(): Array<{ seq: number; at: number; msg: string }>
    clear(): void
    subscribe(fn: () => void): () => void
  }
  // Relay auth policy (NIP-42): the global auto-auth switch plus the per-relay
  // allow/deny decisions remembered from confirmation prompts.
  relayAuth: {
    getAuto(): boolean
    setAuto(on: boolean): void
    decisions(): Array<{ url: string; decision: string }>
    forget(url: string): void
    forgetAll(): void
    subscribe(fn: () => void): () => void
  }
  disconnect(): Promise<void>
  factoryReset(): Promise<void>
  loadFolder(): void
  setStatus(msg: string): void
  launchSystemNapp(sysId: string, opts?: { params?: any; persistent?: boolean }): NappWindow
  launchNapp(nappId: string, petname?: string): Promise<void>
  isInstalled(nappId: string): boolean
  wasInstalled(nappId: string): boolean
  // `launch: false` installs a napplet without opening its window.
  // A version: that one when it's found, else the latest.
  install(raw: string, opts?: { launch?: boolean; version?: string }): Promise<string>
  // An installed app older than `version`, updated to it when it's found.
  updateToVersion(naddr: string, version: string): Promise<void>
  // The apps a configuration installs, granted on one screen before any is:
  // their grants stored, so each install skips its own. False when cancelled.
  grantApps(
    title: string,
    apps: Array<{ naddr: string; version?: string; current?: NappPolicy }>
  ): Promise<boolean>
  // Opens an address as a temp app, without installing it (or the app, when
  // it's here already).
  tryApp?(raw: string): Promise<void>
  // Lets go of the action held for an app tried or installed from Apps (its
  // caller gets undefined, as from a cancelled picker).
  dropPendingAction?(): void
  uninstall(nappId: string): Promise<void>
  // Re-opens the handler picker for a remembered route and keeps its choice.
  changeRoute(caller: string, action: string): Promise<void>
  editPermissions(nappId: string): Promise<void>
  update(target: {
    pubkey: string
    dTag: string
    relayHints?: string[]
    kind?: number
  }): Promise<void>
  installDevApp(): Promise<void>
  installDevAppFromUrl(url: string): Promise<void>
}

export interface NsiteFile {
  path: string
  body: Blob
  mime: string
}

export interface NsiteResult {
  nappId: string
  files: NsiteFile[]
  title: string | null
  manifest?: NostrEvent | null
}

export type SystemLaunchOpts = {
  instanceId?: string
  initial?: Partial<NappWindowState>
  params?: any
  position?: Position
  status?: Status
  onStateChange?: (state: NappWindowState) => void
  onReorder?: () => void
  onClose?: (instanceId: string) => void
}

export type LaunchOpts = {
  instanceId?: string
  petname?: string
  params?: any
  position?: Position
  status?: Status
  // Ephemeral (e.g. auxiliary dispatch): never touch
  // persistence — the window lives and dies with this session.
  transient?: boolean
  onProgress?: (msg: string) => void
  onStateChange?: (state: NappWindowState) => void
  onReorder?: () => void
  onClose?: (instanceId: string) => void
  onDestroy?: (instanceId: string) => void
}

export interface PackCell {
  col: number
  row: number
  cols: number
  rows: number
}

export interface CellRect extends PackCell {
  left: number
  top: number
  width: number
  height: number
}

export interface StageBounds {
  width: number
  height: number
  padL: number
  padR: number
  padT: number
  padB: number
}

export interface GridRect {
  col: number
  row: number
  cols: number
  rows: number
}

export interface LogEntry {
  at: number
  msg: string
}

export type SignerGetter = () => Signer
