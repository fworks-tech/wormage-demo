# Design system

Wormage uses one interface palette across menus, dialogs, HUD, result screens and the generated arena. Keep the near-black teal, warm bone, amber signal, rust danger and Anton / Space Grotesk / JetBrains Mono identity; do not copy reference art or introduce a second UI palette.

## Tokens

`src/styles/tokens.css` owns the values in its `:root` block. Use the variables from components and styles rather than adding literal UI colors, radii or overlay depths.

| Group | Examples | Use |
| --- | --- | --- |
| Surfaces and text | `--void`, `--panel`, `--panel-solid`, `--line`, `--bone`, `--muted` | Page ground, cards, borders and supporting text |
| Accent and state | `--amber`, `--signal-success`, `--signal-warning`, `--signal-damage`, `--signal-danger`, `--signal-impact` | Primary emphasis, success, low health/timer, damage and destructive actions |
| Teams | `--team-a` through `--team-d` | Ironclad, Rustbelt, Verdant and Amber; use the team token, not a copied hex |
| Wind | `--wind-calm`, `--wind-breeze`, `--wind-gust`, `--wind-gale` | The wind gauge’s color and its existing speed states |
| Terrain scenes | `--sky-*`, `--soil-*`, `--grass-*`, `--mesa-*`, `--canyon-*`, `--desert-*`, `--arctic-*` | Original procedural map palettes |
| Typography | `--display`, `--body`, `--mono`, `--font-size-*` | Display headings, readable UI copy, numeric/data labels and the shared scale |
| Layout | `--space-*`, `--radius-*`, `--shadow-*`, `--z-*` | Consistent spacing rhythm, control/card shapes, depth and overlay order |
| Interaction | `--focus-outline`, `--focus-offset`, `--motion-*` | Keyboard focus and short UI transitions |

The six existing map presets keep their seeded terrain generation and gameplay geometry. Their sky/soil/grass palettes now distinguish Island, Mesa, Canyon, Desert, Arctic and Highlands. `/project` and `/demo` reuse the same reduced-motion-aware, rotating arena backdrop. This is visual variety, not a new random-map setting or a change to match rules.

The `/project` landing page and `/demo` entry share this design system. Keep their typography, colors, focus states and arena art aligned; do not create a separate marketing palette.

## Components and usage

| Pattern | Use it for | Example |
| --- | --- | --- |
| `.primary-btn` | The one best next action: Start Game, Resume, Play Again | Main menu and pause card |
| `.ghost-btn` | Safe secondary navigation and utilities | Controls, Settings, pagination, map toggle |
| `.danger-btn` | Actions that end or discard a match | Restart, Quit to Menu, online Forfeit |
| `.danger-btn.outline` | Prototype PAUSE "LEAVE": red outline on transparent with red legend | Quit to Menu in the pause card |
| `.banner-success` | Solid sage-green pill with cream display text | "Match started" status |
| `.fire-btn` | The in-match fire/charge action only | HUD; do not reuse as a generic CTA |
| `.panel`, `.overlay-card`, `.table-wrap` | Group related content; use the overlay card for modal flows | Project report, settings, pause |
| Native `input`, `select`, `textarea` | Settings and text entry | Online match dialog, bug report note |
| `.badge` | Short status attached to a label | “you” in ranking |
| `.banner` + state class | Recoverable status or feedback | `.banner-danger` for online errors; `.banner-success` for the lobby ready pill; `.ai-banner` for opponent activity |
| `.loader`, `.state-block` | Loading, empty and error states | Ranking and history |
| `.loader[data-count]` | Segmented spinner with a cream count badge (specimen only) | Status sheet |
| `.standings` | Final team table reusing team identity (title, percent, pill bar) | Match result screen |

Do:

```tsx
<button className="primary-btn" type="button">Resume</button>
<button className="danger-btn" type="button">Quit to Menu</button>
```

Avoid:

```css
/* Don't create one-off color, radius or focus styles for a screen. */
.my-special-button { color: #fff; border-radius: 7px; }
```

Use a primary action once per decision point. Keep fire visually distinct because holding/releasing it has gameplay meaning. Danger styling communicates consequence; preserve the existing action and confirmation behavior rather than making it more destructive.

Prototype parity notes (design-system sheet, 8 sections):
- Team panels are opaque cards with `TEAM X (NAME)` display titles, mono percent on the right, a 10px pill bar in the team accent, outlined rounded-square pips and a solid team-color banner pip with a pointed base for the active worm.
- Text inputs and selects rest on a bone border with mono type; focus switches the border to amber with an amber glow; select options use the `--option-hover` row fill.
- Status kit: sage-green filled pill, segmented amber spinner (optional `data-count` cream badge), pill progress with teal fill, and a range slider with an amber rounded thumb, glow, and a two-tone track.

## Screen rhythm and voice

Give every screen the same scan order: a short section label, a clear title, one concise line explaining the situation, the content, then the next action. Put one primary action first; keep alternatives and destructive choices visually secondary. Dialog and menu action groups use one full-width action per row. Ending screens lead with outcome and reason, keep the arcade story short, and avoid score/stat panels or setup controls.

The voice is high-energy arcade artillery: bold, punchy, and a little ridiculous. Aim jokes at the crater, the wind, or the spectacle—not the player. Flavor lines may add personality, but must not add reading burden to the HUD or obscure the action. Keep control instructions, error recovery, privacy/security disclosures, turn ownership, and destructive-action labels literal and specific.

## Accessibility and interaction

- Keyboard users get the same amber `:focus-visible` outline. Do not remove focus outlines or rely on hover to reveal an action.
- Buttons and inputs have a 44px minimum interaction height; touch HUD controls retain their larger targets.
- Keep real buttons for actions, labels for fields, and the existing dialog focus/return behavior in `useDialogFocus`.
- Disabled and unavailable controls stay visibly disabled; selected tabs, weapons and active worms have a separate selected treatment.
- CSS uses `color-scheme: dark`; scrollbar thumbs are muted at rest, amber on hover, with WebKit fallback and transparent corners.
- Reduced-motion preferences shorten UI transitions/animations; forced-colors keeps system-contrast borders and focus.
- Keep the battle canvas visually dominant. Do not add oversized HUD panels, decorative animation or text that covers aiming/combat.

## CSS and Pixi share one palette

`src/game/palette.ts` contains CSS custom-property **names**, not duplicate color values. The engine stores team token names and `var(--team-a)`-style accents without reading the DOM. `src/game/canvasPalette.ts` resolves and caches those tokens at the canvas boundary; the renderer uses the same CSS team/signal colors as the HUD. `sky.ts` and `terrain-painter.ts` consume the map-scene tokens for original procedural scenery. Keep Pixi-facing tokens as six-digit hex colors so they can be converted to Pixi's numeric format. Surface-only alpha colors are CSS tokens and are not used as Pixi `Graphics` colors.

When adding a team or supported gameplay signal, add its CSS value in `:root`, add its token name in `src/game/palette.ts`, and cover the mapping in `tests/unit/design-system.test.ts`. Do not add a second hard-coded `TEAM_PALETTE`.

## Original art and audio

Wormage has no imported sprite or map asset pipeline. Arena sky is drawn in `src/game/sky.ts`, destructible ground in `src/game/terrain-painter.ts`, worms/effects in `src/game/renderer.ts`, weapon icons as inline SVG in `src/ui/WeaponIcon.tsx`, and sound cues play `.ogg` samples from `public/sounds/` (variants named in `sounds.json`, decoded by `src/game/samplePool.ts`) through `src/game/audio.ts`, with the WebAudio synth in the same file as the fallback when a sample is missing. Keep additions original and lightweight; update the relevant renderer/audio source and tests. Do not present mockups, placeholders, or extracted Worms assets as finished game art. The small authored colors inside the SVG and Pixi entity drawings are illustration materials; interface surfaces, team identity and gameplay signals must use the shared tokens.

## Captured states

These are screenshots captured from the running local game, not concept mockups:

![Wormage New Game menu](screenshots/design-system-menu.png)

![Wormage New Game menu on a narrow phone viewport](screenshots/design-system-menu-mobile.png)

![Wormage gameplay HUD](screenshots/design-system-gameplay.png)

![Wormage pause and resume card](screenshots/design-system-pause.png)

The touch layout keeps the world visible above the 44px control dock; the pause card keeps Resume first and destructive actions last.

![Wormage match result](screenshots/player-facing-text-result.png)

![Wormage touch HUD in portrait](screenshots/design-system-gameplay-mobile.png)

![Wormage touch pause card](screenshots/design-system-pause-mobile.png)
