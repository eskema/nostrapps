# UI kit

The launcher's controls, for napps. A napp asks for them in `metadata.json`:

```json
{ "requires": ["ui"] }
```

The `ui` domain injects `/napp-ui.css` and `/napp-ui.js`: the launcher's
buttons, inputs, disclosures, checks, icons and `--surface`/`--text`
theme variables, the tokens for colors, corners, shadows, type sizes,
spacing, motion, dimming and hairlines, and the helpers that build them as
`window.napp.ui`. The stylesheet lands before the napp's own, so the napp can
override it; its classes (`btn btn-primary`, `ui-input`, `ui-details`, …) are
documented in it for markup that doesn't go through the helpers. The
nostrapps ui kit napp shows every element with its call and its HTML. Napps
without `ui` are unaffected.

## Helpers

```js
window.napp.ui.fonts() // the launcher's faces, from the head; absent with a kit from Blossom
window.napp.ui.button({ label, variant, icon, onClick })
window.napp.ui.chip({ label, active, icon, onClick })
window.napp.ui.tabs({ items, active, onChange, segmented }) // .select(value), .value
window.napp.ui.tab({ label, active, onClick })
window.napp.ui.icon(name, { flush })
window.napp.ui.icons // the glyphs, by name; add your own
window.napp.ui.appIcon({ src, size, fade }) // .img
window.napp.ui.author(pubkey, { picture, petname, follows, prefix, link, onClick })
window.napp.ui.authors // .set(pubkey, user), .viewer(kind3), .name(pubkey), .follows(pubkey)
window.napp.ui.authorPicker(textOrField, { trigger, onPick, limit, remote, nip05 }) // "@" mentions or a who field, local unless asked; .close(), .detach()
window.napp.ui.badge(text, { tone })
window.napp.ui.empty(text)
window.napp.ui.notice(text, { tone })
window.napp.ui.busy(el, on)
window.napp.ui.spinner()
window.napp.ui.details({ summary, open, fold, sticky }, ...children)
window.napp.ui.sticky(el, { top, bottom })
window.napp.ui.code(text)
window.napp.ui.codeBlock(text)
window.napp.ui.input({ placeholder, value })
window.napp.ui.field({ label, control, note })
window.napp.ui.check({ label, note, checked, onChange })
window.napp.ui.radio({ name, label, checked, onChange })
window.napp.ui.radios({ name, options, value, onChange, label, collapse }) // .value
window.napp.ui.overline(text)
window.napp.ui.ring(word)
window.napp.ui.list({ items, label, controls, add, empty }) // .add(item), .delete(item), .items
window.napp.ui.itemList()
window.napp.ui.item({ label, tone }, ...controls)
window.napp.ui.rowList()
window.napp.ui.row(list, ...summary)
window.napp.ui.addControl({ label, placeholder, onAdd })
window.napp.ui.publishFlow({ relays, send, done, label, again }) // .publish()
window.napp.ui.el(tag, class, ...children)
window.napp.ui.stack(...children)
window.napp.ui.bar(...children)
window.napp.ui.flow(...children)
```

TypeScript declarations: [`napp-env.d.ts`](./napp-env.d.ts).

## Theme

The kit styles elements but not `body`:

```css
body {
  margin: 0;
  background: var(--surface);
  color: var(--text);
}
```

The bridge keeps `data-theme`, `--surface` and `--text` in sync with the launcher, so napps need no theme code.

## Fonts

The kit is in the system's fonts. The launcher's come with one line in the head:

```html
<script>window.napp?.ui?.fonts?.()</script>
```

## Outside the launcher

Outside the launcher nothing injects the kit. The nostrapps ui kit napp shows one line for the head: when `window.napp.ui` is missing it pulls the kit from Blossom by hash, every server in the line at once, and sets `window.napp.ready`, a promise to await before the first helper.

The line takes the fonts as its last hash.
