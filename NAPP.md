# Napps

A napp is a static site published as kind `35130`. A launcher runs it in a sandboxed iframe and exposes `window.nostr`, `window.nostrdb` and `window.napp` to it.

## Manifest

Kind `35130`, addressable. An [nsite](https://nips.nostr.com/5A) manifest with tags for the launcher:

```
["d", "<id>"]
["path", "/index.html", "<sha256>", "<mime>"]
["title", "<name>"]
["description", "<one line>"]
["icon", "<url or path>"]
["requires", "<capability>"]
["action", "<pattern>"]
["mode", "<mode>"]
["initial_size", "<width>", "<height>"]
```

- `d` is required. It names the napp and its origin.
- `path`: one per file. The mime type is optional.
- `requires`: one per capability the napp asks for. See [Permissions](#permissions).
- `action`: one per action the napp handles. See [Actions](#actions).
- `mode`: `normal` (a window, the default) or `auxiliary` (a temporary window opened for one action). One tag per mode.
- `initial_size`: the size of the auxiliary window, in CSS pixels.

Kind determines classification. Tags do not change it.

A napp that is one WebAssembly module is kind `35131`: [wasm napps](./WASM.md).

## Runtime

Each napp runs at its own origin, so its `localStorage` is its own. It reaches the launcher only through the bridge.

The bridge keeps `data-theme`, `--surface` and `--text` on the root element in sync with the launcher.

## Permissions

The launcher asks on first launch and keeps the answer.

- `identity`: `window.nostr.getPublicKey()` and `window.nostrdb`. Shown to the user as read.
- `write`: `signEvent` and `publish`.
- `encrypt`: `nip04.encrypt` and `nip44.encrypt`.
- `decrypt`: `nip04.decrypt` and `nip44.decrypt`.
- `link`: `window.napp.link()`.
- `ui`: the [UI kit](./UI.md).
- `dev`: `window.napp.dev`.

`write`, `encrypt` and `decrypt` need `identity`, and can be set to ask on every call. Without `identity`, `window.nostr` and `window.nostrdb` are undefined.

`ui` and `dev` are given only to napps that declare them in `requires`.

Saving a file and copying to the clipboard always ask.

`getPublicKey()` throws when nobody is logged in.

## Bridge

```js
window.nostr // NIP-07 signer
window.nostrdb // NIP-DB event store

window.napp.registerAction(pattern, handler)
window.napp.action(name, payload, opts?)
window.napp.sync(authors, kinds, opts?)
window.napp.outbox(filter, opts?)
window.napp.utils.subscribe(relays, filter, opts?)
window.napp.utils.publish(event, relays?)
window.napp.utils.loadNostrUser(pubkey) // and loadRelayList, loadFollowsList, loadMuteList, …
window.napp.utils.loadEvent(code) // id, nevent, naddr or nostr: URI
window.napp.utils.findAuthors(term, opts?)
window.napp.utils.saveFile(name, data, type?)
window.napp.utils.copyText(text)
window.napp.relays.health(urls) // NIP-66
window.napp.nip19.decode(bech)
window.napp.ui // UI.md
window.napp.dev.installLocal(files)
window.napp.link(url) // opens in a new tab
window.napp.log(message) // a line in the launcher's logs
window.napp.close()
```

The full list, with types: [`napp-env.d.ts`](./napp-env.d.ts).

### Events

- `nostrdb.query(filters)` reads what is stored. `nostrdb.subscribe(filters)` yields each matching event saved from then on.
- `napp.sync(authors, kinds, { since, until, limit })` fetches from each author's write relays. A range already fetched is not asked for again.
- `napp.outbox(filter, opts)` keeps `filter` open on the write relays of its `authors`.
- `napp.utils.subscribe(relays, filter, opts)` keeps `filter` open on exactly those relays.

`sync`, `outbox` and `utils.subscribe` save every event they receive to the store.

```js
const close = window.napp.utils.subscribe(relays, filter, {
  eoseEventsCallback(events) {}, // once, with everything stored
  liveEventCallback(event) {}, // once per new event after that
  closedCallback(reasons) {} // every relay ended it
})
```

`outbox` takes the same `opts` and returns `{ close() }`.

## Actions

A napp declares the actions it handles in its manifest and registers a handler for each:

```js
window.napp.registerAction("profile", (name, pubkey) => {
  // render the profile
})
```

and sends one with:

```js
const result = await window.napp.action("view", payload)
```

The launcher delivers it to a napp that handles the action, opening one if needed. With several, the user picks. `action()` resolves with what the handler returns.

Share links send actions too.

Any name is allowed. The common ones:

| Action         | Payload                                                      | Returns                         |
| -------------- | ------------------------------------------------------------ | ------------------------------- |
| `view`         | `nevent`, `naddr` or an event                                |                                 |
| `view:<kind>`  | an event                                                     |                                 |
| `profile`      | pubkey, hex                                                  |                                 |
| `feed`         | list of pubkeys                                              |                                 |
| `relay`        | list of relay URLs                                           |                                 |
| `wiki-term`    | `{ term: "<normalized NIP-54 d-tag>", source?: NostrEvent }` | the resolved `kind:30818` event |
| `hashtag`      | `{ value: "<hashtag>", source?: NostrEvent }`                |                                 |
| `user-search`  | string                                                       | the chosen `NostrUser`          |
| `event-search` | `NostrFilter`                                                | the chosen `NostrEvent`         |

- A `view:<kind>` handler always gets the event. The launcher resolves a reference first and drops the action if it can't.
- A `view` whose event resolves is also offered to the napps that handle `view:<kind>`. One that doesn't resolve reaches `view` handlers as sent, so they must accept strings.

`opts`:

- `{ instance: "<id>" }` sends to one open window.
- `{ auxiliary: true }` uses only `auxiliary` napps, each in a temporary window that closes when it answers.

### History

Each action is also pushed as a history entry and fires `popstate`. A napp can handle actions there instead of registering handlers:

```js
addEventListener("popstate", event => {
  const action = event.state?.action
  const back = event.state?.__action_popstate_idx < window.napp.__popstate_last_idx
  if (action) render(action.name, action.payload, back)
})
history.pushState({ action: { name: "profile", payload: pubkey } }, "")
```

The bridge adds `__action_popstate_idx` to each state. During a `popstate` handler `window.napp.__popstate_last_idx` is the index it came from.

Each window has its own history, walked by the window's back and forward buttons. The browser's is not touched. Entries with an `action` state are replayed when the window is restored or reloaded.

## Development

A napp is a folder with `index.html`, its other files and a `metadata.json`:

```json
{
  "id": "relays",
  "title": "Relays",
  "icon": "/icon.svg",
  "description": "Edit your relay lists",
  "requires": ["ui"],
  "actions": ["profile", "view:0"]
}
```

Each field becomes the manifest tag of the same name, except `id` (the `d` tag), `actions` (`action` tags) and `modes` (`mode` tags). `initial_size` is `{ "width", "height" }`. Only `id` is required.
