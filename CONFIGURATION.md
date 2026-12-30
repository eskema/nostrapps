# Napp configuration

Kind `35133`, addressable. A launcher setup: napps, bundles, pins, handlers, permissions and preferences. Public.

Relay lists, follows and media servers have their own events and are not included.

Only `d` is required. Unknown tags and fields are ignored. An invalid tag is skipped.

```
["d", "<id>"]
["title", "<name>"]
["description", "<text>"]
["image", "<url>"]
```

`image` is a banner, 3:1, cropped to fit.

## Fields

Tags may end in fields, each `"<key> <value>"`. A key alone is a flag. Fields may repeat.

Ids match `[A-Za-z0-9_-]+`.

## Actions

```
action <name> <payload>
```

The payload is JSON, `$<id>`, or empty for `null`.

```
["payload", "<id>", "<json>"]
```

Declares a payload, referenced as `$<id>`.

## Apps

```
["nsite", "35128:<pubkey>:<d>", <field>…]
["napp", "<kind>:<pubkey>:<d>", <field>…]
["napplet", "35129:<pubkey>:<d>", <field>…]
```

- `napp` takes `35130` or `35131` (wasm napp).
- Not `a`: relays cap the single-letter tags an event carries.
- Each app appears once. Tag order is display order.

Fields:

- `relay <url>`: where the app can be found. Repeatable, in order.
- `id <event id>`: the version to install, matching the address. Without it, or when not found, the latest. A napp installed at that version or newer is kept.
- `action <name> <payload>`: sent to a new window of the napp. At most one, declared by the napp.
- `name <text>`
- `size <width> [<height>]`: window size, CSS pixels.
- `grant <capability> <decision>`: a `permission` for this napp only.
- `handler <action> <kind>:<pubkey>:<d>`: a `forced` `handler` for actions this napp sends. Comes before the `handler` tag for that action. One per action, the first wins.
- `config <key> <value>`: a napp setting.

## Bundles

```
["bundle", "<id>", "<name>", <field>…]
["window", "<bundle id>", "<kind>:<pubkey>:<d>", <field>…]
```

Bundle fields:

- `icon <url>`
- `tiled`: windows in an even grid, in tag order.

Window fields:

- `action <name> <payload>`: sent when the bundle opens, in order.
- `name <text>`
- `pos <left> <top> <width> <height>`: fractions of the window area.
- `minimized`
- `on-top`

Windows open in tag order. A window whose napp is not listed is skipped. Applying again replaces bundles by id.

## Pins

```
["pin", "<kind>:<pubkey>:<d>"]
["pin", "<bundle id>"]
```

Shown first by the launcher, in tag order, after existing pins. A pinned napp must be listed.

## Handlers

```
["handler", "<action>", "<kind>:<pubkey>:<d>", "<mode>", "singleton"]
```

Picks the napp for `<action>` when more than one installed napp declares it and the user has not chosen one.

`<mode>`:

- `forced`: the action goes to this napp, no picker.
- `suggested`: the picker opens with this napp first and selected.
- `timed`: as `suggested`, and the action goes to this napp if the user does nothing for a few seconds. A launcher without it uses `suggested`.

With `singleton`, the action goes to an open window of this napp if there is one, else to a new window.

One handler per action, the first tag wins. The napp must be installed and declare the action. A napp declaring `view` handles every `view:<kind>`.

## Permissions

```
["permission", "<capability>", "allow" | "ask" | "deny"]
```

Whether napps can use `<capability>`. A choice the user made for a napp comes first.

- `sign`
- `publish`
- `encrypt`: NIP-04, NIP-44.
- `decrypt`: NIP-04, NIP-44.
- `link`: open a link in the browser.
- `image-link`: open a link to an image. Falls back to `link`.

Other capabilities are launcher-specific.

```
["permission-napplet", "<capability>", "allow" | "ask" | "deny"]
```

The same for napplets, by their NIP-5D domains: `identity`, `storage`, `relay`, `link`… `permission` doesn't reach them.

## Relay authentication

```
["relay-auth", "read" | "write", "allow" | "ask" | "deny"]
```

Whether to authenticate (NIP-42) when a relay requires it.

```
["relay-auth", "read" | "write", "allow" | "ask" | "deny", "<relay>"]
```

Can be specific to a single relay.

## Preferences

```
["theme", "light" | "dark" | "system"]
```

## Backups

Kind `5133`, regular. A private configuration: no tags, `content` is the configuration's tags as a JSON array, NIP-44 encrypted to the author. `d` is optional.

Each backup is its own event. Old ones are deleted with a kind `5` request.

## Example

```json
{
  "kind": 35133,
  "content": "",
  "tags": [
    ["d", "<id>"],
    ["title", "<name>"],
    ["payload", "f", "[\"<hex pubkey>\",\"<hex pubkey>\"]"],
    ["napp", "35130:<pubkey>:<d1>", "relay wss://<relay>", "action feed $f", "grant sign allow", "handler profile 35130:<pubkey>:<d2>"],
    ["napp", "35130:<pubkey>:<d2>", "name <text>"],
    ["napp", "35131:<pubkey>:<d3>", "relay wss://<relay>", "id <event id>"],
    ["bundle", "b1", "<name>", "tiled"],
    ["window", "b1", "35130:<pubkey>:<d1>", "action feed $f"],
    ["window", "b1", "35130:<pubkey>:<d2>", "action relay [\"wss://<relay>\"]", "action hashtag {\"value\":\"<tag>\"}"],
    ["pin", "b1"],
    ["pin", "35130:<pubkey>:<d2>"],
    ["handler", "profile", "35130:<pubkey>:<d2>", "suggested"],
    ["handler", "view:1", "35130:<pubkey>:<d1>", "timed", "singleton"],
    ["permission", "publish", "allow"],
    ["permission", "image-link", "deny"],
    ["relay-auth", "read", "allow"],
    ["theme", "dark"]
  ]
}
```
