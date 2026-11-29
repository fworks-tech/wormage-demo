# Spec: Wormage interface and match-ending redesign

## Problem

The existing screens are functional, but the result screen, menus, dialogs, status messages, and archive states do not yet read as one deliberately authored player experience. Key actions and match outcomes should be easy to scan, while the copy should feel like Wormage rather than generic form UI.

## Proposed Solution

Apply the shared design system to every player-facing interface, including the in-match HUD/status layer and end-of-match flow. Give each screen a clear label, title, short context line, readable content groups, and an obvious next action. Use big arcade energy for flavor and headings; keep instructions, errors, disclosures, and destructive-action labels direct and accurate. Keep the battle view uncluttered.

## Out of Scope

- No combat, campaign, online-match, save, or ranking behavior changes; stored scores and archives remain intact.
- No new mechanics, assets, dependencies, or confirmation steps.
- No jokes in security/privacy disclosures, critical instructions, or actionable errors.
- No copy that hides state, blames the player, or relies on color alone.

## Acceptance Criteria

- [ ] Main/project menu, new-game screen, match settings/options, controls, stages, online lobby, bug-report flow, pause/handoff/orientation states, leaderboard/history states, in-match status copy, and result screen use consistent hierarchy and existing tokens.
- [ ] Player-facing flavor copy has the requested high-energy arcade voice, while instructions, errors, privacy notices, and destructive actions remain plain and specific.
- [ ] The ending screen shows win/loss/draw, reason, and one short arcade story without score/stat panels, clipboard exports, or setup controls; it keeps Play Again, campaign Next Stage when available, and Quit to main menu.
- [ ] Result/dialog actions stack one per row, and the result card stays compact on desktop and mobile.
- [ ] `/project` is a landing page with a project report, roadmap status and curated updates; no legacy tabs.
- [ ] `/project` and `/demo` use the same palette, typography, focus states and original procedural arena art.
- [ ] Existing keyboard, screen-reader, touch-target, reduced-motion, forced-colors, desktop, and mobile behavior remains intact.
- [ ] Add or update focused tests for the result and representative menu/dialog flows; run typecheck, quick/full unit tests, build, and desktop/mobile E2E.
- [ ] Update the design-system guidance and capture representative result/menu states from the running game.

## Testing Strategy

Use Playwright state and accessible-role assertions for result/menu/dialog flows on both configured projects; retain the existing engine-state tests and HUD layout checks. Use Vitest for any new pure copy/state helper only if one is needed. Validate with `npm run typecheck`, `npm run test:quick`, `npm test`, `npm run build`, and `npm run test:e2e`.

## Open Questions

None. Copy tone is big arcade energy, and scope is every player-facing interface.
