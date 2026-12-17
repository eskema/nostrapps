import type { InstalledApp, SuggestionItem } from "../types.js"
import type { OpenCandidate } from "../handlers.js"
import { nappNameText } from "../napp-name.js"
import { suggestionRow } from "../suggestion-row.js"
import { formatPayload } from "../utils.js"
import { badge, check, codeBlock, empty } from "./ui.js"

export interface HandlerBodyOpts {
  actionName: string
  // Absent: a choice made from settings, with no action in flight.
  payload?: unknown
  candidates: string[]
  openCandidates: OpenCandidate[]
  // Windows in another space say which; reaching one switches there.
  currentSpaceId?: string
  apps: {
    list(): InstalledApp[]
    get(nappId: string): InstalledApp | undefined
    // What the launcher's row shows of an app: its type, author and icon.
    describe(app: InstalledApp | undefined): Partial<SuggestionItem>
  }
  // A "remember this choice" check under the lists, off to start with.
  remember?: boolean
  // The action's default when it isn't forced: its row first and selected,
  // its window's when it has one here. Timed, it's picked when the user does
  // nothing for a few seconds.
  suggest?: { nappId: string; instanceId?: string; timed: boolean }
  onSelect: (nappId: string, instanceId: string | undefined, remember: boolean) => void
}

// Builds the action-handler picker body shown inside a launcher shell (the
// cursor popover via openPopover, or openDialog): the request, then the
// launcher's own rows, open windows first, a divider, the apps to open new.
// Selecting one calls onSelect; cancel / dismiss is up to the shell.
export function buildHandlerBody(o: HandlerBodyOpts): HTMLElement {
  const root = document.createElement("div")
  root.className = "handler-panel"

  // ── request: "action: <name>" on one line, then the payload ──
  const request = document.createElement("div")
  request.className = "handler-request"
  const actionLine = document.createElement("div")
  actionLine.className = "handler-action"
  const lbl = document.createElement("span")
  lbl.className = "handler-request-label"
  lbl.textContent = "action:"
  actionLine.append(lbl, badge(o.actionName || "(none)"))
  request.append(actionLine)
  if (o.payload !== undefined)
    request.append(codeBlock(formatPayload(o.payload), "handler-payload"))
  root.appendChild(request)

  const remember = o.remember
    ? check({ label: "remember this choice", class: "handler-remember" })
    : null
  const box = remember?.querySelector("input") as HTMLInputElement | null

  const appLabel = (app: InstalledApp | undefined, nappId: string) =>
    app?.petname || app?.title || nappNameText(nappId)

  const rows = document.createElement("div")
  rows.className = "handler-rows"
  let suggested: { el: HTMLElement; pick: () => void } | null = null
  const add = (item: SuggestionItem, pick: () => void) => {
    const el = suggestionRow(item)
    el.addEventListener("click", pick)
    rows.appendChild(el)
    const s = o.suggest
    if (s && item.nappId === s.nappId && item.instanceId === s.instanceId) suggested = { el, pick }
  }

  // ── already-open windows first (route to an existing one) ──
  for (const { window: win, spaceId, spaceName } of o.openCandidates) {
    const app = o.apps.get(win.nappId)
    add(
      {
        source: "open",
        nappId: win.nappId,
        instanceId: win.instanceId,
        // The window's own name: two windows of one app can be called apart.
        petname: win.petname && win.petname !== win.nappId ? win.petname : appLabel(app, win.nappId),
        ...o.apps.describe(app),
        spaceId,
        spaceName,
        spaceCurrent: spaceId === o.currentSpaceId
      },
      () => o.onSelect(win.nappId, win.instanceId, !!box?.checked)
    )
  }

  // ── then the apps, each opening new ──
  if (o.openCandidates.length && o.candidates.length) {
    const divider = document.createElement("div")
    divider.className = "sugg-divider"
    rows.appendChild(divider)
  }
  if (o.candidates.length === 0) {
    rows.appendChild(empty("No installed app declares this action."))
  } else {
    const byId = new Map(o.apps.list().map(app => [app.nappId, app]))
    for (const nappId of o.candidates) {
      const app = byId.get(nappId)
      add({ source: "napp", nappId, petname: appLabel(app, nappId), ...o.apps.describe(app) }, () =>
        o.onSelect(nappId, undefined, !!box?.checked)
      )
    }
  }
  root.appendChild(rows)
  if (remember) root.appendChild(remember)
  if (suggested) suggest(root, rows, suggested, !!o.suggest?.timed)

  return root
}

const TIMED_SECONDS = 5

// The suggested row first and selected. Timed, a line counts down while the
// picker shows, and the row is picked at zero; anything the user does in the
// picker stops it.
function suggest(
  root: HTMLElement,
  rows: HTMLElement,
  s: { el: HTMLElement; pick: () => void },
  timed: boolean
) {
  rows.prepend(s.el)
  s.el.classList.add("active")
  if (!timed) return
  const line = document.createElement("div")
  line.className = "handler-timer"
  root.insertBefore(line, rows)
  let left = TIMED_SECONDS
  let seen = false
  const say = () => (line.textContent = `opening in ${left}s`)
  say()
  const stop = () => {
    window.clearInterval(timer)
    line.remove()
  }
  const timer = window.setInterval(() => {
    // Counted only while it shows; gone after showing, it's over.
    if (!root.isConnected) {
      if (seen) window.clearInterval(timer)
      return
    }
    seen = true
    left--
    if (left > 0) return say()
    stop()
    s.pick()
  }, 1000)
  for (const type of ["pointerdown", "wheel", "keydown"]) {
    root.addEventListener(type, stop, { once: true, capture: true })
  }
}
