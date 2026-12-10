# src/state — persistence

`storage.ts` and `profile.ts` own the app's persisted state. `src/api/mockServer.ts` also keeps its fixture database and demo scenario in `localStorage`. Reads are validated and writes are best-effort so private browsing or opaque-origin iframes do not crash; when storage is unavailable, persisted changes may not survive a refresh.

| Key | Contents | Consumer |
| --- | --- | --- |
| `wormage.settings.v2` | `{ version: 2, match, preferences }`: match rules and general preferences | `App` via `loadSettings`/`saveSettings` (`settingsModel.ts`) |
| `wormage.settings.v1` | legacy flat settings; migrated on load and left in place for rollback, never written again | `settingsModel.ts` |
| `wormage.player.v1` | stable player id + display name | `App`, match registration |
| `wormage.profile.v1` | versioned profile: id, name, XP, level, unlocks, mission progress | `App` through `LocalStorageProfileRepository`; mission wins write progress here, legacy stage progress migrates on load, cloud sync not wired yet |
| `wormage.stages.v1` | legacy campaign completion used by StageSelect | `StageSelect`; imported into the profile on load and cleared by profile reset |
| `wormage.mockdb.v1` | mock matches (fixtures + player records) | `src/api/mockServer.ts` |
| `wormage.netScenario.v1` | demo network scenario | `src/api/mockServer.ts` |

## Rules

- **Validate on read.** `sanitizeSettings` clamps the turn timer to 20–90 s in 5 s steps, rejects unknown wind/difficulty values and clamps `teamCount` to 2–4.
- **Never store secrets or credentials.** Only local game data.
- **Version the keys** (`v2`) and migrate the old ones: `migrateSettings` reads v2, else the flat v1 payload, else defaults; the v1 settings key is never deleted.
- **Writes are best-effort.** Storage failures must not prevent a match from completing.
