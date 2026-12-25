// Asked before an app set or a backup is applied: the apps it installs, named,
// and a box for its configuration, which ticked lists what it changes here.
// Only what differs from now, by the rules applyConfiguration goes by.
import type { ConfigApp, Configuration } from "./configuration.js"
import {
  appsToGrant,
  findManifests,
  grantsOf,
  nappIdOf,
  relayAuthOf
} from "./configuration-state.js"
import * as routes from "./action-routes.js"
import { openDialog } from "./dialog.js"
import { nameEl } from "./napp-name.js"
import * as persist from "./persistence.js"
import { ROWLESS, getDecision, iconOf, listDecisions, signsUnasked } from "./permissions.js"
import { automaticallyAuthOn, listRelayDecisions } from "./relay-auth.js"
import { appIcon, button, check, details, el, notice, stack } from "./system-napps/ui.js"

// Just its apps, or all of it.
export type ApplyPick = "apps" | "all"

export interface ApplyAsk {
  kind: "app set" | "backup"
  // Whose, when it's someone else's: its configuration starts unticked, and
  // warns.
  author?: string
  // The launcher's theme now.
  theme: string
}

// Null: cancelled, or there was nothing to apply.
export function askApply(c: Configuration, ask: ApplyAsk): Promise<ApplyPick | null> {
  const toInstall = c.apps.filter(a => !persist.getInstalledApp(nappIdOf(a.addr)))
  const missing = toInstall.length
  const { rows, powers } = changesOf(c, ask.theme)
  const name = c.title || c.d
  const title = ask.author
    ? nameEl(name || ask.kind, ask.author)
    : [name, ask.kind].filter(Boolean).join(" ")
  let config = rows.length > 0 && !(ask.author && missing)

  let stop = () => {}
  return openDialog<ApplyPick | null>({
    dismissValue: null,
    queue: { kind: "apply", name: name || ask.kind },
    build: resolve => {
      const wrap = el("div", "apply-ask", el("h3", "app-dialog-title", title))
      const list = el("div", "share-actions backup-saved", ...rows.map(changeRow))
      const warning = notice(
        `This changes your setup${powers ? " and what your apps can do" : ""}. Only continue if you trust the author.`,
        { tone: "danger" }
      )
      const install = button({
        label: `install ${count(missing, "app")}`,
        variant: "primary",
        onClick: () => resolve("apps")
      })
      const all = button({
        label: missing ? "install and change my setup" : "change my setup",
        variant: ask.author ? "danger" : "primary",
        onClick: () => resolve("all")
      })
      const show = () => {
        list.hidden = !config
        warning.hidden = !ask.author || !config
        install.hidden = config
        all.hidden = !config
      }

      const says = missing
        ? `Installs ${count(missing, "app")}.`
        : !rows.length
          ? "You already have everything in it."
          : c.apps.length
            ? "You already have its apps. It changes:"
            : "It changes:"
      wrap.append(el("p", "", says))
      if (missing) {
        const apps = appList(toInstall)
        stop = apps.stop
        wrap.append(apps.el)
        // With no app to install there's only the configuration: no box for it.
        if (rows.length) {
          wrap.append(
            check({
              label: "configuration",
              note: "also changes your setup",
              checked: config,
              onChange: on => {
                config = on
                show()
              }
            })
          )
        }
      }
      if (rows.length) wrap.append(list, warning)

      const menu = el("menu", "app-dialog-actions")
      if (missing || rows.length) {
        menu.append(button({ label: "cancel", variant: "outline", onClick: () => resolve(null) }))
        menu.append(install, all)
        // Enter never takes the one that warns.
        if (!config) install.autofocus = true
        else if (!ask.author) all.autofocus = true
      } else {
        menu.append(button({ label: "close", variant: "primary", onClick: () => resolve(null) }))
      }
      wrap.append(menu)
      show()
      return wrap
    }
  }).finally(() => stop())
}

const SHOWN = 5

// The apps it installs, each its icon and "<name> from <author>": the first
// few, the rest in a fold. By the name it has in there until its manifest
// lands with its own.
function appList(apps: ConfigApp[]): { el: HTMLElement; stop: () => void } {
  const lines = new Map(
    apps.map(a => {
      const icon = appIcon({ size: "s" })
      const name = nameEl(a.name || a.d, a.pubkey)
      return [a.addr, { icon, name, el: el("div", "napp-perms-head", icon, name) }]
    })
  )
  const els = [...lines.values()].map(l => l.el)
  // A fold for one takes the line that one would.
  const shown = els.length > SHOWN + 1 ? SHOWN : els.length
  const list = stack(...els.slice(0, shown))
  const more = els.slice(shown)
  if (more.length)
    list.append(
      details({ summary: `${more.length} more`, fold: true, class: "apply-more" }, stack(...more))
    )
  const stop = findManifests(apps, (addr, manifest) => {
    const line = lines.get(addr)!
    const tag = (key: string) => manifest.tags.find(t => t[0] === key)?.[1] ?? ""
    line.name.querySelector("strong")!.textContent = tag("title") || tag("d")
    const icon = iconOf({ nappId: nappIdOf(addr), icon: tag("icon"), event: manifest })
    line.icon.replaceWith(icon)
    line.icon = icon
  })
  return { el: list, stop }
}

type Change = { name: string; note: string }

// powers: some of it is what apps can do.
function changesOf(c: Configuration, theme: string): { rows: Change[]; powers: boolean } {
  const rows: Change[] = []
  const add = (name: string, ...notes: Array<string | false>) => {
    const said = notes.filter(Boolean)
    if (said.length) rows.push({ name, note: said.join(" · ") })
  }
  const apps = c.apps.map(a => {
    const nappId = nappIdOf(a.addr)
    return { a, nappId, installed: persist.getInstalledApp(nappId) }
  })
  const listed = new Set(c.apps.map(a => a.addr))

  // An installed app's grants are replaced unseen. A new one's are on the
  // permission screen after this, but for the methods with no row there.
  const decisions = listDecisions()
  let changed = 0
  let signing = 0
  let files = 0
  for (const { a, nappId, installed } of apps) {
    const { policy, methods } = grantsOf(a)
    if (methods?.some(m => allows(m) && getDecision(nappId, m.capability) !== "allow")) files++
    if (!installed) continue
    const now = persist.getPolicy(nappId)
    const then = policy ? persist.policyAs(nappId, policy, a.grantVersion) : now
    if (signsUnasked(then) && !signsUnasked(now)) signing++
    const kept = Object.entries(decisions[nappId] ?? {}).map(([m, d]) => `${m} ${d}`)
    const given = methods?.map(m => `${m.capability} ${m.decision}`) ?? kept
    if (
      !same(now.domains, then.domains) ||
      !same(now.ask ?? [], then.ask ?? []) ||
      !same(kept, given)
    ) {
      changed++
    }
  }
  const suggested = appsToGrant(c).filter(a => a.current).length
  add(
    "permissions",
    changed > signing && `changes ${changed} of your apps`,
    signing > 0 &&
      `${signing}${changed > signing ? "" : " of your apps"} ${signing === 1 ? "signs" : "sign"} unasked`,
    suggested > 0 && `suggested for ${count(suggested, "new app")}`
  )
  add("files and clipboard", files > 0 && `${count(files, "app")} without asking`)
  const defaulted = c.installDefaults.some(d => {
    const now = persist.getInstallDefaults(d.set === "napplet")
    return !same(now.off, d.off) || !same(now.ask, d.ask)
  })
  add("new apps", defaulted && "start with other permissions")
  const powers = changed > 0 || files > 0 || defaulted

  // One to an app that isn't in it is skipped.
  const defaults = routes.listDefaults()
  const moved =
    c.handlers.filter(h => {
      const how = routes.howOf(h.action)
      return (
        listed.has(h.addr) &&
        (defaults[h.action] !== nappIdOf(h.addr) ||
          how.mode !== h.mode ||
          how.singleton !== h.singleton)
      )
    }).length +
    apps.reduce(
      (n, { a, nappId }) =>
        n +
        a.handlers.filter(
          h => listed.has(h.addr) && routes.getRoute(nappId, h.action)?.nappId !== nappIdOf(h.addr)
        ).length,
      0
    )
  add(
    "default apps",
    moved > 0 && `${count(moved, "action")} ${moved === 1 ? "opens" : "open"} differently`
  )

  const auth = relayAuthOf(c)
  const always = auth.get("")
  auth.delete("")
  const relays = new Map<string, string>(listRelayDecisions().map(r => [r.url, r.decision]))
  const decided = [...auth].filter(([url, d]) => (relays.get(url) ?? "ask") !== d).length
  add(
    "relay login",
    always === "allow" && !automaticallyAuthOn() && "always, without asking",
    !!always && always !== "allow" && automaticallyAuthOn() && "asks first",
    decided > 0 && `changes ${count(decided, "relay")}`
  )

  // By the name it has here, whatever the one replacing it is called.
  const spaces = new Map(persist.listSpaces().map(s => [s.id, s.name]))
  const added = c.bundles.filter(b => !spaces.has(b.id)).length
  const replaced = c.bundles.flatMap(b => spaces.get(b.id) ?? [])
  add(
    "spaces",
    added > 0 && `adds ${added}`,
    replaced.length > 0 && `replaces ${replaced.join(", ")}`
  )

  const set = c.apps.filter(a => a.action || a.size || a.config.length).length
  add("app settings", set > 0 && `for ${count(set, "app")}`)
  const stored = new Set(c.storage.map(s => s.addr).filter(a => listed.has(a))).size
  add("app data", stored > 0 && `writes to ${count(stored, "app")}`)
  // Newer or not isn't known until it's fetched.
  const versions = apps.filter(
    ({ a, installed }) => installed && a.id && installed.event?.id !== a.id
  ).length
  add("updates", versions > 0 && `up to ${versions} of your apps`)
  if (c.theme && c.theme.value !== (theme === "auto" ? "system" : theme)) {
    add("theme", c.theme.value)
  }
  return { rows, powers }
}

function allows(m: { capability: string; decision: string }): boolean {
  return m.decision === "allow" && ROWLESS.has(m.capability)
}

function changeRow({ name, note }: Change): HTMLElement {
  return el(
    "div",
    "share-action",
    el(
      "div",
      "share-action-head",
      el("span", "share-action-name", name),
      el("span", "share-action-note", note)
    )
  )
}

function same(a: string[], b: string[]): boolean {
  const [x, y] = [new Set(a), new Set(b)]
  return x.size === y.size && [...x].every(v => y.has(v))
}

function count(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`
}
