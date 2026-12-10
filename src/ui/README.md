# src/ui — React screens and HUD

React renders menus, dialogs and the in-match HUD. It never owns gameplay state.

| File | Responsibility |
| --- | --- |
| `MainMenu.tsx` | `/project` landing page, project report, roadmap and curated update feed |
| `MatchSetupFields.tsx` | match rules: opponent, difficulty, CPU style, map thumbnails, mode; teams, timer, wind, loadout and team names under Advanced |
| `GeneralSettingsFields.tsx` | app-wide preferences: sound and HUD density |
| `Segmented.tsx` | single-choice segmented control shared by both dialogs |
| `MapThumb.tsx` | small painted terrain preview for a map choice |
| `SettingsDialog.tsx` | general preferences from the New Game and pause cards |
| `ControlsDialog.tsx` | shortcut list, key capture with reserved-key feedback, duplicate swap, reset and save |
| `BugReportDialog.tsx` | optional note, capture preview, send and retry states for the pause-card report |
| `screenCapture.ts` | current-tab `getDisplayMedia` capture, overlay-safe frame read, PNG/JPEG budget |
| `useDialogFocus.ts` | moves focus into an open overlay, keeps it inside (Tab, Shift+Tab and stray focus) and returns it to the opener |
| `Leaderboard.tsx` | paginated ranking table + shared `Pager` and `formatDuration` (currently unmounted: `/project` is landing-only, data still persists; remount with M4b+) |
| `MatchHistory.tsx` | the player's paginated match archive (currently unmounted: same as above) |
| `ResultScreen.tsx` | compact outcome, campaign progression and replay actions |
| `resultLines.ts` | the end-reason copy shown on the result card (assassinate-aware) |
| `GameView.tsx` | mounts engine + Pixi renderer, owns the loop, input, pause rules |
| `Hud.tsx` | team panels, timer, wind, weapons, power, touch controls (hidden on a fine pointer) |
| `WeaponIcon.tsx` | inline SVG weapon and rope art for the HUD |
| `fullscreen.ts` | demo-route guard, Fullscreen API request, `fullscreenchange` state and the fullscreen-only landscape lock |
| `../styles/` | cascade split by screen: `tokens.css`, `base.css`, `menu.css`, `tables.css`, `hud.css`, `controls.css`, `dialogs.css`, `setup.css`, `screens.css`, `responsive.css`, `preferences.css`; see [DESIGN-SYSTEM.md](../../docs/DESIGN-SYSTEM.md) |

## Conventions

- **Snapshot in, callbacks out.** Components receive a `GameSnapshot` and call `onAction` props; they never import the engine.
- **No per-frame renders.** `GameView` pushes snapshots at ~10 Hz. If a new value must be shown, add it to `GameSnapshot` rather than reading the engine from a component.
- **Accessibility is part of the UI.** Buttons have labels, the pause dialog is `aria-modal`, the HUD exposes a polite live region with turn/seconds, and keyboard focus is visible. `useDialogFocus` moves focus into an open overlay, wraps Tab, pulls back focus that escapes and restores the opener when the dialog closes; a sub-panel hands focus back to the button that opened it. Escape closes a sub-panel before it resumes the match, except while fullscreen.
- **Touch and mouse share handlers.** Pointer events drive movement pads, aim/reel pads, charge/fire, jump/air steer, the rope card and the drag-to-aim canvas gesture. On touch a tap only aims, a drag past 8 px fires, and `pointercancel` cancels instead of firing.
- **The HUD follows the pointer.** `@media (hover: hover) and (pointer: fine)` hides touch-only controls and centers the weapon dock.
- **Bindings are data.** `src/state/bindings.ts` owns the action list, defaults, labels, Zod validation, reserved-code rules and swap; `GameView` reads the saved map, keeps fixed arrow aliases and the Controls dialog edits a draft. Escape cancels capture and toggles pause outside fullscreen.
- **Tokens are shared.** Put UI and map palette values in `src/styles/tokens.css :root`; `src/game/palette.ts` contains token names only, and canvas renderers resolve them through `src/game/canvasPalette.ts`.

## Where to change what

| Need | File |
| --- | --- |
| Project landing content | `MainMenu.tsx` |
| Match option | `MatchSetupFields.tsx` + `GameSettings` + `sanitizeSettings`; persisted by `settingsModel.ts` |
| HUD element | `Hud.tsx` + `GameSnapshot` |
| Pause/visibility rules | `GameView.tsx` |
