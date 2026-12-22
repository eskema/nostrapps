// Settings' actions, two folds: what's available, an action a row opening to
// the napps that declare it, one of them to tick as its default (every caller
// without a route of its own goes there), how it goes there at its line's
// end: forced, suggested or timed, and whether it reuses its window; then,
// open, what the pickers were told to remember, a caller a row opening to its
// routes, each to change (its napp and window clicked: the same picker again)
// or forget. render() puts a new set in place, rows and items added, gone or
// changed, the rest left as it is, so an open row stays open.
import type { OpenCandidate } from "../handlers.js"
import type { DefaultHow, DefaultMode, Route } from "../action-routes.js"
import type { InstalledApp } from "../types.js"
import { nappNameEl, nappNameText } from "../napp-name.js"
import {
  badge,
  button,
  check,
  details,
  el,
  empty,
  item,
  itemList,
  radios,
  row,
  rowList,
  type Radios
} from "./ui.js"

export type Available = Array<[action: string, nappIds: string[]]>
export type Defaults = Record<string, string>
export type Routes = Record<string, Record<string, Route>>
export type Hows = Record<string, DefaultHow>

export interface ActionsSectionOpts {
  apps: { get(nappId: string): InstalledApp | undefined }
  // Every space's open windows: a route's window gets its number and space.
  windows(): OpenCandidate[]
  currentSpaceId(): string
  setDefault(action: string, nappId: string | null): void
  setHow(action: string, how: DefaultHow): void
  change(caller: string, action: string): void
  forget(caller: string, action?: string): void
  forgetAll(): void
}

interface ActionRow {
  el: HTMLDetailsElement
  dflt: HTMLElement
  apps: HTMLElement
  checks: Map<string, HTMLInputElement>
  how: { el: HTMLElement; mode: Radios<DefaultMode>; reuse: HTMLInputElement }
}

interface CallerRow {
  el: HTMLDetailsElement
  count: HTMLElement
  items: HTMLElement
  routes: Map<string, { el: HTMLElement; key: string }>
}

export function actionsSection(opts: ActionsSectionOpts) {
  const section = details({ summary: "actions", sticky: true, class: "settings-actions" })
  const summary = section.querySelector("summary") as HTMLElement

  // ── available ──
  const available = details({ summary: "available", class: "actions-available" })
  const availableSummary = available.querySelector("summary") as HTMLElement
  const noActions = empty("No actions registered in memory yet.")
  const actionRows = rowList("actions-rows")
  available.append(noActions, actionRows)

  // ── remembered ──
  const remembered = details({ summary: "remembered", open: true, class: "actions-remembered" })
  const rememberedSummary = remembered.querySelector("summary") as HTMLElement
  const forgetAll = button({
    label: "forget all",
    variant: "link",
    title: "Forget every choice the pickers remembered",
    onClick: () => opts.forgetAll()
  })
  const noRoutes = empty("nothing remembered yet")
  const callerRows = rowList("actions-rows")
  remembered.append(el("div", "perm-list-actions", forgetAll), noRoutes, callerRows)

  section.append(el("div", "perm-list", available, remembered))

  const actions = new Map<string, ActionRow>()
  const callers = new Map<string, CallerRow>()

  const appName = (nappId: string) =>
    opts.apps.get(nappId) ? nappNameEl(nappId) : el("span", "", nappNameText(nappId))

  function actionRow(action: string): ActionRow {
    const dflt = el("span", "actions-default")
    const apps = el("div", "actions-apps")
    const r = row(actionRows, badge(action), dflt)
    r.append(apps)
    return { el: r, dflt, apps, checks: new Map(), how: howControls(action) }
  }

  // Forced, suggested or timed, and reuse window, moved to the default's line.
  function howControls(action: string): ActionRow["how"] {
    const mode = radios<DefaultMode>({
      name: `actions-mode-${action}`,
      options: ["forced", "suggested", "timed"],
      collapse: true,
      onChange: m => opts.setHow(action, { mode: m, singleton: reuse.checked })
    })
    const reuseLabel = check({
      label: "reuse window",
      onChange: on => opts.setHow(action, { mode: mode.value ?? "forced", singleton: on })
    })
    const reuse = reuseLabel.querySelector("input") as HTMLInputElement
    return { el: el("div", "actions-how", mode, reuseLabel), mode, reuse }
  }

  function callerRow(caller: string): CallerRow {
    const count = badge("")
    const name = caller === "launcher" ? el("span", "", "launcher") : appName(caller)
    name.classList.add("actions-caller")
    const r = row(callerRows, name, count)
    const items = itemList()
    r.append(items)
    return { el: r, count, items, routes: new Map() }
  }

  // A route's window: its number among the napp's open windows (the picker's),
  // and its space when it's another; gone, it says so until the next dispatch
  // opens the window that takes its place.
  function windowBadge(route: Route): HTMLElement {
    if (!route.instanceId) return badge("new window")
    const wins = opts.windows().filter(w => w.window.nappId === route.nappId)
    const i = wins.findIndex(w => w.window.instanceId === route.instanceId)
    if (i === -1) return badge("window closed", { tone: "warn" })
    const w = wins[i]
    const space = w.spaceId !== opts.currentSpaceId() ? ` · ${w.spaceName}` : ""
    return badge(`#${i + 1}${space}`)
  }

  // What tells one rendering of a route from the next.
  function routeKey(route: Route): string {
    return `${route.nappId}|${windowBadge(route).textContent}|${route.auxiliary ? "aux" : ""}`
  }

  // The action, then where it goes: its napp and window, clicked to change.
  function routeItem(caller: string, action: string, route: Route): HTMLElement {
    const target = button({
      variant: "link",
      title: "Choose another napp or window for it",
      class: "actions-target",
      onClick: () => opts.change(caller, action)
    })
    target.append(appName(route.nappId), windowBadge(route))
    const label = el("span", "actions-route", badge(action), " → ", target)
    const forget = button({
      variant: "ghost",
      icon: "close",
      title: "Forget",
      class: "perm-forget",
      onClick: () => opts.forget(caller, action)
    })
    return item({ label, title: `${action} from ${caller}` }, forget)
  }

  function render(avail: Available, defaults: Defaults, routes: Routes, hows: Hows) {
    const byAction = new Map(avail)
    summary.textContent = `actions (${avail.length})`
    availableSummary.textContent = `available (${avail.length})`
    noActions.hidden = avail.length > 0
    for (const [action, r] of actions)
      if (!byAction.has(action)) {
        r.el.remove()
        actions.delete(action)
      }
    for (const [action, declared] of avail) {
      let r = actions.get(action)
      if (!r) {
        r = actionRow(action)
        actions.set(action, r)
      }
      // A view:<kind> can also go to a napp taking any view, as the lookup
      // has it.
      const ids = action.startsWith("view:")
        ? [...new Set([...declared, ...(byAction.get("view") ?? [])])]
        : declared
      const own = defaults[action]
      const inherited = !own && action.startsWith("view:") ? defaults["view"] : undefined
      const picked = own ?? inherited
      // The name as an element: the author's fills in once the profile does.
      const key = picked ? `${picked}${inherited ? " (from view)" : ""}` : ""
      if (r.dflt.dataset.key !== key) {
        r.dflt.dataset.key = key
        r.dflt.replaceChildren(
          ...(picked ? [nappNameEl(picked), ...(inherited ? [" (from view)"] : [])] : [])
        )
      }
      for (const [id, c] of r.checks)
        if (!ids.includes(id)) {
          c.closest(".actions-app")?.remove()
          r.checks.delete(id)
        }
      for (const id of ids) {
        let c = r.checks.get(id)
        if (!c) {
          const l = check({
            label: nappNameText(id),
            onChange: on => opts.setDefault(action, on ? id : null)
          })
          l.querySelector(".ui-check-text")!.replaceChildren(nappNameEl(id))
          c = l.querySelector("input") as HTMLInputElement
          r.checks.set(id, c)
          r.apps.append(el("div", "actions-app", l))
        }
        c.checked = own === id
      }
      // How, on its own default's line. One from view stays with view.
      const how = own ? hows[action] : undefined
      const line = own ? r.checks.get(own)?.closest(".actions-app") : null
      if (how && line) {
        if (r.how.el.parentElement !== line) line.append(r.how.el)
        if (r.how.mode.value !== how.mode) r.how.mode.value = how.mode
        r.how.reuse.checked = how.singleton
      } else r.how.el.remove()
    }

    const ids = Object.keys(routes)
    const total = Object.values(routes).reduce((n, its) => n + Object.keys(its).length, 0)
    rememberedSummary.textContent = `remembered (${total})`
    noRoutes.hidden = ids.length > 0
    forgetAll.hidden = ids.length === 0
    for (const [caller, r] of callers)
      if (!(caller in routes)) {
        r.el.remove()
        callers.delete(caller)
      }
    for (const caller of ids) {
      let r = callers.get(caller)
      if (!r) {
        r = callerRow(caller)
        callers.set(caller, r)
      }
      const its = routes[caller]
      const n = String(Object.keys(its).length)
      if (r.count.textContent !== n) r.count.textContent = n
      for (const [action, it] of r.routes)
        if (!(action in its)) {
          it.el.remove()
          r.routes.delete(action)
        }
      for (const [action, route] of Object.entries(its)) {
        const key = routeKey(route)
        const it = r.routes.get(action)
        if (it && it.key === key) continue
        const fresh = routeItem(caller, action, route)
        if (it) it.el.replaceWith(fresh)
        else r.items.append(fresh)
        r.routes.set(action, { el: fresh, key })
      }
    }
  }

  return { el: section, render }
}
