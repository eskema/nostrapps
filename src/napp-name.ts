// What to call a napp when a person is reading. Ids are a pubkey prefix and a
// d-tag ("3bf0c63fcb934634~contacts"), which says nothing to anyone — so every
// prompt, toast and list that names an app says "<title> from <author>", the
// same line the Apps card shows. (host.ts has a nappLabel of its own — that
// one is the origin label, nothing to do with these.)
import { classifyInstalled, getInstalledApp } from "./persistence.js"
import { author as authorEl, authors } from "./system-napps/ui.js"

export interface NappName {
  title: string
  // The publisher's full pubkey — only apps carrying a manifest event have one.
  author: string | null
  // Stands in for the author when there is no manifest: dev / temp / local.
  authorLabel: string | null
  // nsite / napp / napplet; null for system napps and ones we have no record of.
  type: string | null
  // Whether we found the app at all. False → title is the bare id, nothing
  // better to show.
  known: boolean
}

export function nappName(nappId: string): NappName {
  const system = /^__(.+)__$/.exec(nappId)
  if (system) return { title: system[1], author: null, authorLabel: null, type: null, known: true }
  const app = getInstalledApp(nappId)
  if (!app) return { title: nappId, author: null, authorLabel: null, type: null, known: false }
  return {
    // The petname first: what the user calls it beats what it calls itself.
    title: app.petname || app.title || nappId,
    author: app.event?.pubkey || null,
    authorLabel: app.event?.pubkey
      ? null
      : nappId.startsWith("dev~")
        ? "dev"
        : nappId.startsWith("temp~") || app.temporary
          ? "temp"
          : "local",
    type: classifyInstalled(app),
    known: true
  }
}

// "<title> from <author>" as a node: the author is the kit's, so the name
// fills itself in when the profile lands. The raw id rides along as the title attribute — the only
// place it is still worth having.
export function nappNameEl(nappId: string): HTMLElement {
  const { title, author, authorLabel } = nappName(nappId)
  const el = nameEl(title, author)
  el.title = nappId
  if (!author && authorLabel) el.append(` (${authorLabel})`)
  return el
}

// The same line for an app the launcher has no record of: an install screen
// knows the title and the publisher off the manifest, before there is anything
// to look up.
export function nameEl(title: string, author?: string | null): HTMLElement {
  const el = document.createElement("span")
  el.className = "napp-name"
  const name = document.createElement("strong")
  name.textContent = title
  el.appendChild(name)
  // The kit's author, not a link: this line sits in prompts and rows that have
  // their own clicks.
  if (author) el.append(" from ", authorEl(author, { link: false }))
  return el
}

// What an Apps card says under a title: "<type> from <author>", or "<type> ·
// dev" with no manifest. The small words are semibold (.napp-byline-meta);
// the author is the kit's and fills itself in, a link with onAuthor. A caller
// can go on with meta(), "… wants to".
export function nappByline(
  napp: Pick<NappName, "author" | "authorLabel" | "type">,
  onAuthor?: (pubkey: string) => void
) {
  const line = document.createElement("div")
  line.className = "napp-byline"
  const meta = (text: string) => {
    const s = document.createElement("span")
    s.className = "napp-byline-meta"
    s.textContent = text
    line.append(s)
  }
  if (napp.type) meta(napp.author ? `${napp.type} from ` : napp.type)
  if (napp.author) line.append(authorEl(napp.author, { link: !!onAuthor, onClick: onAuthor }))
  else if (napp.authorLabel) meta(napp.type ? ` · ${napp.authorLabel}` : napp.authorLabel)
  return Object.assign(line, { meta })
}

// The same line as plain text, for the places that take a string (toasts, the
// log). No live update: whatever the author's name is right now.
export function nappNameText(nappId: string): string {
  const { title, author, authorLabel } = nappName(nappId)
  if (author) return `${title} from ${authors.name(author)}`
  return authorLabel ? `${title} (${authorLabel})` : title
}
