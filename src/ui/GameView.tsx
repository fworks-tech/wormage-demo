import { useCallback, useEffect, useRef, useState } from 'react';
import { GameEngine } from '../game/engine';
import { ArenaRenderer } from '../game/renderer';
import { flushDebugLog } from '../api/debugLog';
import { SoundKit } from '../game/audio';
import { AIM, FIXED_DT, HUD_DENSITIES, SPEECH, WEAPONS, sanitizeSettings, windTier } from '../game/config';
import { ENGINE_VERSION } from '../game/engineVersion';
import type { GameSettings, GameSnapshot, WeaponId } from '../game/types';
import type { GameEvent } from '../game/types';
import type { SpeechContext } from '../game/speech';
import { MOVEMENT_ALIASES, type Bindings, type MovementAliasAction } from '../state/bindings';
import { buildSessionResult, friendlyOnlineError, serverErrorMessage, terminalOnlineResult } from './onlineResult';
import type { SessionResult } from '../types';
import { BugReportDialog } from './BugReportDialog';
import { ControlsDialog } from './ControlsDialog';
import { Hud } from './Hud';
import { AiDecisionOverlay, pickAiDecision, type AiDecision } from './AiDecisionOverlay';
import { SettingsDialog } from './SettingsDialog';
import type { GameScreenshot } from '../api/types';
import { captureGameTab } from './screenCapture';
import { enterDemoFullscreen, useFullscreen } from './fullscreen';
import { useDialogFocus } from './useDialogFocus';
import { playUiClick, sharedSoundKit } from './uiSound';
import { useOnlineMatch, useSubmitOnlineAction, useForfeitOnlineMatch } from '../api/queries';
import { replayActions } from '../api/mockServer';
import type { OnlineMatch } from '../api/types';
import { sendBugReport } from '../api/bugReport';
import { loadOnlineSession } from '../state/storage';

/** Screen-space slop so finger jitter on a tap is not treated as a shot. */
const DRAG_SLOP_PX = 8;

const MOVEMENT_ALIAS_CODES = new Set<string>(Object.values(MOVEMENT_ALIASES));

const TERMINAL_ONLINE_ERRORS = new Set([
  'illegal action for current phase',
  'not your turn',
  'stale action tick',
  'stale sync tick',
  'fire had no effect',
  'release had no effect',
  'unknown weapon',
  'shot not found',
  'engine version mismatch: match uses different rules',
]);

type PausePanel = 'settings' | 'controls' | 'report' | null;

interface GameViewProps {
  settings: GameSettings;
  bindings: Bindings;
  onSaveSettings: (settings: GameSettings) => void;
  onSaveBindings: (bindings: Bindings) => void;
  onFinish: (result: SessionResult) => void;
  onRestart: () => void;
  onExit: () => void;
  online?: boolean;
  onlineCode?: string;
  playerId?: string;
  playerTeamIndex?: number;
}

/**
 * Owns the match: simulation, renderer, input and pause rules live here.
 * React only sees throttled snapshots (~10 Hz), never a render per frame.
 */
export function GameView({
  settings,
  bindings,
  onSaveSettings,
  onSaveBindings,
  onFinish,
  onRestart,
  onExit,
  online = false,
  onlineCode,
  playerId,
  playerTeamIndex = 0,
}: GameViewProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<GameEngine | null>(null);
  const rendererRef = useRef<ArenaRenderer | null>(null);
  const soundRef = useRef<SoundKit | null>(null);
  const pausedRef = useRef(false);
  const handoffRef = useRef<number | null>(null);
  const pendingHandoffSpeechRef = useRef<Array<{ event: GameEvent; sctx: SpeechContext }>>([]);
  const finishedRef = useRef(false);
  const snapshotRef = useRef<GameSnapshot | null>(null);
  const lastActiveTeamRef = useRef<number | null>(null);
  const keysRef = useRef<Set<string>>(new Set());
  /** Action mode (#509): last pointer client point, selected weapon, jump edge. */
  const pointerClientRef = useRef<{ x: number; y: number } | null>(null);
  const actionWeaponRef = useRef<WeaponId>('bazooka');
  const prevActionJumpRef = useRef(false);
  const bindingsRef = useRef(bindings);
  bindingsRef.current = bindings;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const onSaveSettingsRef = useRef(onSaveSettings);
  onSaveSettingsRef.current = onSaveSettings;
  const pausePanelRef = useRef<PausePanel>(null);
  const capturingRef = useRef(false);
  // HUD pointer input lives outside the keyboard set; the fixed-step loop reads it.
  const hudMoveRef = useRef<-1 | 0 | 1>(0);
  /** Action-mode HUD state: held fire, queued jump edge, HUD-only aim angle. */
  const hudFireRef = useRef(false);
  const hudJumpQueuedRef = useRef(false);
  const hudAimRef = useRef<number | null>(null);
  /** Action HUD rope state (#517): held toggle + reel direction. */
  const hudRopeRef = useRef(false);
  /** Fresh HUD rope click not yet submitted to the engine; stale-clear must not eat it. */
  const hudRopePendingRef = useRef(false);
  const prevParachuteRef = useRef<{ id: string | null; parachuting: boolean }>({ id: null, parachuting: false });
  /** Action mode: worm driven last tick, so a control change can neutralise its held input. */
  const controlledWormIdRef = useRef<string | null>(null);
  const hudReelRef = useRef<-1 | 0 | 1>(0);
  const lastUiPush = useRef(0);
  const accumulator = useRef(0);
  /** Observation-only tick counter for E2E pause proofs; increments even while paused. */
  const loopCountRef = useRef(0);
  const dragRef = useRef<{ active: boolean; moved: boolean; startX: number; startY: number }>({
    active: false,
    moved: false,
    startX: 0,
    startY: 0,
  });

  const [snapshot, setSnapshot] = useState<GameSnapshot | null>(null);
  const [paused, setPaused] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [handoff, setHandoff] = useState<number | null>(null);
  const [pausePanel, setPausePanel] = useState<PausePanel>(null);
  pausePanelRef.current = pausePanel;
  // The card unmounts while a panel is open; its button takes focus back afterwards.
  const lastPanel = useRef<PausePanel>(null);
  if (pausePanel) lastPanel.current = pausePanel;
  const dialogRef = useDialogFocus<HTMLDivElement>(paused && !capturing, pausePanel ?? 'root');
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [confirmForfeit, setConfirmForfeit] = useState(false);
  const toastTimerRef = useRef(0);
  const showToast = (message: string) => {
    setToast(message);
    window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3000);
  };
  // Dev-only CPU readout; the overlay below mounts only when this is true.
  const debugMode = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debug') === '1';
  const [aiDecision, setAiDecision] = useState<AiDecision | null>(null);
  useEffect(() => {
    if (!debugMode) return;
    const id = window.setInterval(() => {
      const getLog = (window as unknown as { __WORMAGE__?: { debugLog?: () => Array<{ category: string; data?: Record<string, unknown> }> } }).__WORMAGE__?.debugLog;
      setAiDecision(pickAiDecision(getLog?.() ?? []));
    }, 500);
    return () => window.clearInterval(id);
  }, [debugMode]);
  const onlineMatch = useOnlineMatch(online ? (onlineCode ?? null) : null, online);
  const refetchOnlineMatch = onlineMatch.refetch;
  const onlineMatchRef = useRef(onlineMatch);
  useEffect(() => { onlineMatchRef.current = onlineMatch; }, [onlineMatch]);
  const engineMismatch =
    !!online &&
    ((onlineMatch.data?.engineVersion != null && onlineMatch.data.engineVersion !== ENGINE_VERSION) ||
      serverErrorMessage(onlineMatch.error) === 'engine version mismatch: match uses different rules');
  const engineMismatchRef = useRef(engineMismatch);
  useEffect(() => { engineMismatchRef.current = engineMismatch; }, [engineMismatch]);
  useEffect(() => {
    if (engineMismatch) setError('This match was created with a different game version and can no longer be played.');
  }, [engineMismatch]);
  const cleanupRef = useRef<(() => void) | null>(null);
  const submitAction = useSubmitOnlineAction();
  const forfeit = useForfeitOnlineMatch();
  // Own forfeit ends on the surrender screen, not the menu. The server
  // returns the settled match, so an already-ended match keeps its winner.
  const copyInviteLink = () => {
    const link = `${window.location.origin}/online/${onlineCode}`;
    if (!navigator.clipboard) {
      showToast('Copy failed — share the code manually.');
      return;
    }
    void navigator.clipboard.writeText(link).then(
      () => showToast('Invite link copied.'),
      () => showToast('Copy failed — share the code manually.'),
    );
  };
  const surrenderOnlineMatch = () => {
    const engine = engineRef.current;
    void forfeit
      .mutateAsync({ code: onlineCode!, playerId: playerId! })
      .then((res) => {
        setConfirmForfeit(false);
        // A late response after quit/unmount must not publish over the new screen.
        if (!engine || engineRef.current !== engine || finishedRef.current) return;
        finishedRef.current = true;
        onFinish(
          buildSessionResult(engine, seedRef.current, playerTeamIndex, {
            endReason: (res.match.endReason as SessionResult['endReason'] | null) ?? 'surrender',
            winnerTeam: res.match.winnerTeam,
          }),
        );
      })
      .catch((error: unknown) => {
        setConfirmForfeit(false);
        showToast(friendlyOnlineError(serverErrorMessage(error)));
      });
  };
  const lastServerActionCountRef = useRef(0);
  const lastLocalActionCountRef = useRef(0);
  const lastInputTeamRef = useRef<number | null>(null);
  const pendingShotRef = useRef(false);
  const fireSubmittedRef = useRef(false);
  const submittedTurnRef = useRef(0);
  const syncRetryAtRef = useRef(0);
  const commitRetryAtRef = useRef(0);
  const flushingCommitsRef = useRef(false);
  const isMyTurn = online
    ? onlineMatch.data?.activeTeam === playerTeamIndex && engineRef.current?.activeTeam === playerTeamIndex
    : true;
  const isMyTurnRef = useRef(isMyTurn);
  isMyTurnRef.current = isMyTurn;
  const fullscreen = useFullscreen();
  const [rotateGate, setRotateGate] = useState(false);
  const rotateGateRef = useRef(false);

  // Touch matches are landscape-only; dev opts in so portrait layout suites keep working.
  useEffect(() => {
    const coarsePointer = window.matchMedia('(pointer: coarse)');
    const portrait = window.matchMedia('(orientation: portrait)');
    const forced = new URLSearchParams(window.location.search).has('landscapeGate');
    const sync = () => {
      const next = coarsePointer.matches && portrait.matches && (import.meta.env.PROD || forced);
      rotateGateRef.current = next;
      setRotateGate(next);
      if (next) {
        keysRef.current.clear();
        hudMoveRef.current = 0;
        engineRef.current?.cancelCharge();
      }
    };
    sync();
    coarsePointer.addEventListener('change', sync);
    portrait.addEventListener('change', sync);
    return () => {
      coarsePointer.removeEventListener('change', sync);
      portrait.removeEventListener('change', sync);
    };
  }, []);

  // `?seed=123` makes terrain and AI jitter reproducible for E2E runs.
  const seedRef = useRef(
    (() => {
      const raw = Number(new URLSearchParams(window.location.search).get('seed'));
      return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : Math.floor(Math.random() * 1_000_000_000);
    })(),
  );
  // `?map=canyon` mirrors `?seed` for local E2E runs; server settings stay authoritative
  // online and a campaign stage owns its map, so the URL only overrides a free match.
  const urlMapRef = useRef(
    (() => {
      // Storage can throw in private modes; then no stage pointer could have been saved either.
      let campaign = false;
      try {
        campaign = Boolean(localStorage.getItem('wormage.currentStage'));
      } catch {
        // unreadable storage: treat as a free match
      }
      if (campaign) return undefined;
      const raw = new URLSearchParams(window.location.search).get('map');
      if (!raw) return undefined;
      const map = sanitizeSettings({ map: raw as GameSettings['map'] }).map;
      // An invalid value must not beat the saved setting with the sanitizer's island default.
      return map === raw ? map : undefined;
    })(),
  );

  const setPause = useCallback((value: boolean) => {
    if (finishedRef.current) return;
    pausedRef.current = value;
    setPaused(value);
    setPausePanel(null);
    if (engineRef.current) {
      engineRef.current.moveDir = 0;
      engineRef.current.reelDir = 0;
      // A release under the pause card must not fire the held shot.
      if (value) {
        engineRef.current.cancelCharge();
        // Keyup can land on the pause dialog; drop held movement on resume.
        keysRef.current.clear();
      }
    }
    hudMoveRef.current = 0;
  }, []);

  const captureReport = useCallback(async () => {
    if (capturingRef.current) throw new Error('Capture already in progress');
    capturingRef.current = true;
    setCapturing(true);
    try {
      // getDisplayMedia needs the click's user activation. The overlay hides on
      // the next commit, before the stream delivers any frame.
      return await captureGameTab();
    } finally {
      capturingRef.current = false;
      setCapturing(false);
    }
  }, []);

  const sendReport = useCallback(
    async ({ note, screenshot, reportId }: { note: string; screenshot: GameScreenshot | null; reportId: string }) => {
      const engine = engineRef.current;
      if (!engine) throw new Error('No active match');
      return sendBugReport({
        engine,
        note,
        screenshot,
        reportId,
        online: online && onlineCode && playerId ? { code: onlineCode, playerId } : null,
      });
    },
    [online, onlineCode, playerId],
  );

  useEffect(() => {
    let disposed = false;
    const host = hostRef.current;
    if (!host) return;

    let timer: number | null = null;
    const start = async () => {
      if (online) {
        while (!disposed && !onlineMatchRef.current?.data) {
          await new Promise<void>((resolve) => { timer = window.setTimeout(resolve, 100); });
          if (disposed) return;
        }
      }
      if (disposed) return;
      const matchData = online ? onlineMatchRef.current?.data : undefined;
      const serverSettings = matchData?.settings;
      const resolvedSeed = (serverSettings?.seed != null) ? serverSettings.seed : seedRef.current;
      if (online && serverSettings?.seed != null) seedRef.current = serverSettings.seed;

    // Refresh or late join resumes from canonical state: replay the server log
    // through a fresh engine and continue live from its last tick (#280).
    const replayEntries = (online && Array.isArray((matchData as { actions?: unknown }).actions)
      ? (matchData as { actions: Array<{ tick?: number; engineTick?: number; action: { type: string; [k: string]: unknown }; playerId: string }> }).actions
      : []);
    const replayStop = replayEntries.reduce(
      (max, entry) => Math.max(max, typeof entry.engineTick === 'number' ? entry.engineTick : (typeof entry.tick === 'number' ? entry.tick : 0)),
      0,
    );
    // Mirror MatchSetupFields: Action runs only when available on this device,
    // so the coarse-pointer fallback must not force the 1-human Action shape.
    const coarsePointer =
      typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    // Campaign stages never run Action (ADR 0013): a saved actionMode must
    // not leak into a stage match. Only this launch is gated — the saved
    // free-match setting stays unchanged. Storage can throw (see urlMapRef).
    let campaignStage = false;
    try {
      campaignStage = Boolean(localStorage.getItem('wormage.currentStage'));
    } catch {
      // unreadable storage: treat as a free match
    }
    const effectiveAction = !online && settings.actionMode === true && !coarsePointer && !campaignStage;
    const engine = replayEntries.length > 0
      ? replayActions(matchData as OnlineMatch, replayEntries as Parameters<typeof replayActions>[1], replayStop)
      : new GameEngine({
      turnSeconds: serverSettings?.turnSeconds ?? settings.turnSeconds,
      wind: serverSettings?.wind ?? settings.wind,
      difficulty: serverSettings?.difficulty ?? settings.difficulty,
      seed: resolvedSeed,
      wormsPerTeam: serverSettings?.wormsPerTeam ?? settings.wormsPerTeam ?? 3,
      map: (serverSettings?.map as GameSettings['map']) ?? (online ? undefined : urlMapRef.current) ?? settings.map ?? 'island',
      mode: (serverSettings?.mode as GameSettings['mode']) ?? settings.mode ?? 'deathmatch',
      loadout: (serverSettings?.loadout as GameSettings['loadout']) ?? settings.loadout ?? 'default',
      actionMode: effectiveAction,
      hotseat: online ? true : effectiveAction ? false : settings.hotseat ?? false,
      humanCount: online ? 2 : effectiveAction ? 1 : settings.humanCount,
      cpuProfile: online ? undefined : settings.cpuProfile,
      cpuProfiles: online ? undefined : settings.cpuProfiles,
      teamCount: online ? 2 : settings.teamCount ?? 2,
      teamNames: online ? serverSettings?.teamNames ?? settings.teamNames?.slice(0, 2) : settings.teamNames,
      teamColors: online ? undefined : settings.teamColors,
    });
    engineRef.current = engine;
    if (replayEntries.length > 0) lastServerActionCountRef.current = replayEntries.length;
    // Late join replays history through a fresh engine: its events are stale
    // on arrival, so drop them before the first drain. Otherwise old hurt/death
    // lines fill the speech queue (and replay old sounds) and evict the live
    // turn line; the next real turn speaks as usual.
    if (replayEntries.length > 0) engine.events.splice(0);
    // E2E instrumentation: lets Playwright observe the authoritative simulation
    // state instead of scraping pixels. Read-only by convention.
    if (typeof window !== 'undefined') {
      (window as unknown as { __WORMAGE__?: unknown }).__WORMAGE__ = {
        engine,
        snapshot: () => engine.snapshot(),
        loopCount: () => loopCountRef.current,
        ...(new URLSearchParams(window.location.search).get('debug') === '1'
          ? {
              debugLog: () => engine.debugLog,
              clearDebugLog: () => engine.clearDebugLog(),
              flushDebugLog: () => flushDebugLog(engine),
            }
          : {}),
        version: '1.0.0',
      };
    }
    const sound = sharedSoundKit();
    sound.setEnabled(settings.sound);
    soundRef.current = sound;

    const onResult = () => {
      if (finishedRef.current || disposed) return;
      finishedRef.current = true;
      // Online guests play a non-zero team; the result is relative to the viewer.
      const result = buildSessionResult(engine, seedRef.current, online ? playerTeamIndex : 0);
      void flushDebugLog(engine);
      window.setTimeout(() => {
        if (!disposed) onFinish(result);
      }, 1500);
    };

    const tick = () => {
      loopCountRef.current += 1;
      const renderer = rendererRef.current;
      if (!renderer) return;
      // Gameover must be handled even while a handoff freezes the simulation.
      if (engine.phase === 'gameover') onResult();
      const dt = Math.min(0.08, renderer.app.ticker.deltaMS / 1000);
      if (handoffRef.current !== null) {
        renderer.render(dt, true);
        const next = engine.snapshot();
        snapshotRef.current = next;
        const now = performance.now();
        if (now - lastUiPush.current > 100) {
          lastUiPush.current = now;
          setSnapshot(next);
        }
        return;
      }
      // Rendering keeps the real frame delta; the simulation only advances in
      // fixed steps. The clamp caps catch-up after a stalled tab.
      const isPaused = pausedRef.current || rotateGateRef.current;
      // A waiting room has no active turn; the engine clock must not run yet.
      const awaitingOpponent = online && onlineMatchRef.current?.data?.status === 'waiting';

      if (!isPaused && !awaitingOpponent) {
        accumulator.current += dt;
        while (accumulator.current >= FIXED_DT) {
          accumulator.current -= FIXED_DT;
          const localOwnsTurn = !online || engine.activeTeam === playerTeamIndex;
          if (online) {
            isMyTurnRef.current = onlineMatchRef.current?.data?.activeTeam === playerTeamIndex && localOwnsTurn;
            if (lastInputTeamRef.current !== engine.activeTeam) {
              keysRef.current.clear();
              hudMoveRef.current = 0;
              engine.recordMove(0);
              engine.recordReel(0);
              lastInputTeamRef.current = engine.activeTeam;
            }
          }
          const keymap = bindingsRef.current;
          // Arrow keys stay as aliases so the documented controls survive a rebind.
          const held = (action: MovementAliasAction) =>
            keysRef.current.has(keymap[action]) || keysRef.current.has(MOVEMENT_ALIASES[action]);

          if (engine.actionMode) {
            // Real-time slice (#509): the local player's first living worm is
            // driven continuously; turn ownership and phases do not apply.
            const playerWorm = engine.teams.find((t) => !t.isAi)?.worms.find((w) => w.alive);
            // Control changed (death/respawn/selection): release the previous
            // worm's held input so the engine stops walking/firing it and the
            // replay log records the release.
            if (controlledWormIdRef.current && controlledWormIdRef.current !== playerWorm?.id) {
              engine.setActionInput(controlledWormIdRef.current, { moveDir: 0, aimAngle: null, jump: false, fire: false, weapon: 'bazooka', rope: false, reel: 0 });
              controlledWormIdRef.current = null;
            }
            if (playerWorm) {
              controlledWormIdRef.current = playerWorm.id;
              // Reset weapon once when a (re)spawn descent begins, not every
              // tick, so a mid-descent selection is not overridden.
              const prevPara = prevParachuteRef.current;
              if (playerWorm.parachuting && (prevPara.id !== playerWorm.id || !prevPara.parachuting)) actionWeaponRef.current = 'bazooka';
              prevParachuteRef.current = { id: playerWorm.id, parachuting: playerWorm.parachuting };
              if (!hudRopePendingRef.current && !playerWorm.rope && !keysRef.current.has(keymap.rope)) hudRopeRef.current = false;
              const hudDir = hudMoveRef.current;
              const moveDir = (hudDir !== 0 ? hudDir : held('left') ? -1 : held('right') ? 1 : 0) as -1 | 0 | 1;
              // Reproject the stored client point: the camera moves as the
              // worm walks, so a world point captured on pointermove goes stale.
              const client = pointerClientRef.current;
              const aim = client ? renderer.toWorld(client.x, client.y) : null;
              if (aim) renderer.setAimPoint(aim.x, aim.y);
              const jumpHeld = keysRef.current.has(keymap.jump);
              const reelHeld = (held('aimUp') ? -1 : held('aimDown') ? 1 : 0) as -1 | 0 | 1;
              engine.setActionInput(playerWorm.id, {
                moveDir,
                aimAngle: aim ? Math.atan2(aim.y - (playerWorm.y - 14), aim.x - playerWorm.x) : hudAimRef.current,
                jump: (jumpHeld && !prevActionJumpRef.current) || hudJumpQueuedRef.current,
                fire: keysRef.current.has(keymap.fire) || hudFireRef.current,
                weapon: actionWeaponRef.current,
                rope: keysRef.current.has(keymap.rope) || hudRopeRef.current,
                reel: hudReelRef.current !== 0 ? hudReelRef.current : reelHeld,
              });
              prevActionJumpRef.current = jumpHeld;
              hudJumpQueuedRef.current = false;
              // Fresh HUD request has now been submitted once; stale-clear may resume.
              hudRopePendingRef.current = false;
            }
          } else if (!engine.teams[engine.activeTeam].isAi && localOwnsTurn) {
            if (engine.phase === 'aim' || engine.retreatActive) {
              const hudDir = hudMoveRef.current;
              if (hudDir !== 0) engine.recordMove(hudDir);
              else if (held('left')) engine.recordMove(-1);
              else if (held('right')) engine.recordMove(1);
              else engine.recordMove(0);

              if (engine.activeWorm?.rope) {
                if (held('aimUp')) engine.recordReel(-1);
                else if (held('aimDown')) engine.recordReel(1);
                else engine.recordReel(0);
              } else {
                engine.recordReel(0);
                if (engine.phase === 'aim') {
                  if (held('aimUp')) engine.aimBy(AIM.rate * FIXED_DT);
                  if (held('aimDown')) engine.aimBy(-AIM.rate * FIXED_DT);
                }
              }
            } else {
              hudMoveRef.current = 0;
              engine.recordMove(0);
              engine.recordReel(0);
            }
          } else {
            // A pad held when the turn passed must not walk the next human worm.
            hudMoveRef.current = 0;
            engine.recordMove(0);
            engine.recordReel(0);
          }

          engine.update(FIXED_DT);
        }

    // Speech context per event: human-only turns/victories, worm-anchored hurt/death.
    const speechCtxFor = (event: GameEvent): SpeechContext | null => {
      // The credited attacker speaks reactions: the active worm when it fired,
      // else the first living worm of its team (the shooter may be gone, e.g. dynamite).
      const attackerFor = (sourceTeam: number | null) => {
        if (sourceTeam === null) return { attackerWormId: null, attackerIsHuman: false };
        const team = engine.teams[sourceTeam];
        const active = team?.worms.find((w) => w.id === engine.activeWormId && w.alive);
        const wormId = active?.id ?? team?.worms.find((w) => w.alive)?.id ?? null;
        return { attackerWormId: wormId, attackerIsHuman: team ? !team.isAi : false };
      };
      if (event.type === 'turn') {
        const team = engine.teams[event.teamId];
        const allyWormId = team?.worms.find((w) => w.alive && w.id !== event.wormId)?.id ?? null;
        const lowAlly = team?.worms
          .filter((w) => w.alive && w.id !== event.wormId && w.hp <= w.maxHp * SPEECH.lowHpFraction)
          .sort((a, b) => a.hp - b.hp)[0];
        return {
          seed: seedRef.current, turn: engine.turn, isHuman: !team?.isAi, wormTeam: event.teamId,
          winnerWormId: null, windTier: windTier(engine.wind), allyWormId,
          revengeActive: engine.snapshot().revengeByTeam[event.teamId] != null,
          lowAllyWormId: lowAlly?.id ?? null,
          suddenDeathActive:
            engine.config.mode === 'sudden-death' && engine.config.turnSeconds > 0 && engine.turn >= 6,
          lastWormStanding: team ? team.worms.filter((w) => w.alive).length === 1 : false,
          matchPoint:
            engine.teams
              .filter((t) => t.id !== event.teamId)
              .reduce((n, t) => n + t.worms.filter((w) => w.alive).length, 0) === 1,
        };
      }
      if (event.type === 'hurt' || event.type === 'death') {
        const team = engine.teams.find((t) => t.worms.some((w) => w.id === event.wormId));
        const victim = team?.worms.find((w) => w.id === event.wormId);
        const allyWormId = team?.worms.find((w) => w.alive && w.id !== event.wormId)?.id ?? null;
        const attacker = attackerFor(event.sourceTeam);
        // Drain-time attacker distance for the longshot line (presentation approximation).
        let attackerDistance: number | undefined;
        if (event.type === 'death' && event.sourceTeam !== null && attacker.attackerWormId) {
          const atk = engine.teams[event.sourceTeam]?.worms.find((w) => w.id === attacker.attackerWormId);
          if (atk) attackerDistance = Math.hypot(atk.x - event.x, atk.y - event.y);
        }
        return {
          seed: seedRef.current, turn: engine.turn, isHuman: team ? !team.isAi : false,
          wormTeam: team?.id ?? -1, winnerWormId: null, victimMaxHp: victim?.maxHp, allyWormId,
          finalBlow: event.type === 'death' && team ? team.worms.every((w) => !w.alive) : false,
          attackerDistance,
          ...attacker,
        };
      }
      if (event.type === 'fire') {
        // Stamped at fire time: utility weapons end the turn before this drain runs.
        const team = engine.teams[event.teamId];
        return {
          seed: seedRef.current, turn: engine.turn, isHuman: team ? !team.isAi : false,
          wormTeam: event.teamId, winnerWormId: null,
        };
      }
      if (event.type === 'nearMiss' || event.type === 'loot' || event.type === 'jump' || event.type === 'rope') {
        const team = engine.teams.find((t) => t.worms.some((w) => w.id === event.wormId));
        return {
          seed: seedRef.current, turn: engine.turn, isHuman: team ? !team.isAi : false,
          wormTeam: team?.id ?? -1, winnerWormId: null,
          ...(event.type === 'nearMiss' ? attackerFor(event.sourceTeam) : {}),
        };
      }
      if (event.type === 'mobFear') {
        // The worm the mob fears most (nearest living member of its alert team) mocks it.
        const team = engine.teams[event.alertTeam];
        let speakerWormId: string | null = null;
        let nearest = Infinity;
        for (const w of team?.worms ?? []) {
          if (!w.alive) continue;
          const d = Math.hypot(w.x - event.x, w.y - event.y);
          if (d < nearest) { nearest = d; speakerWormId = w.id; }
        }
        return {
          seed: seedRef.current, turn: engine.turn, isHuman: team ? !team.isAi : false,
          wormTeam: event.alertTeam, winnerWormId: null, speakerWormId,
        };
      }
      if (event.type === 'mobDeath') {
        const attacker = attackerFor(event.sourceTeam);
        return {
          seed: seedRef.current, turn: engine.turn, isHuman: attacker.attackerIsHuman,
          wormTeam: event.sourceTeam ?? -1, winnerWormId: null, ...attacker,
        };
      }
      if (event.type === 'gameover') {
        const winner = event.winnerTeamId !== null ? engine.teams[event.winnerTeamId] : undefined;
        const alive = winner?.worms.filter((w) => w.alive) ?? [];
        // The final blast can kill the shooter and still win via a teammate:
        // only a living worm gets the victory line.
        const wid =
          engine.activeWormId !== null && alive.some((w) => w.id === engine.activeWormId)
            ? engine.activeWormId
            : (alive[0]?.id ?? null);
        return { seed: seedRef.current, turn: engine.turn, isHuman: winner ? !winner.isAi : false, wormTeam: event.winnerTeamId ?? -1, winnerWormId: wid };
      }
      return null;
    };

        // A handoff turn can share its batch with later hurt/death lines;
        // gate speech for the rest of the batch so nothing carries through Ready.
        let suppressSpeech = false;
        // A utility shout already spoken in this batch (medkit/shield end the turn
        // in the same batch) would be wiped by the handoff clear; keep it for Ready.
        let batchUtilityFire: { event: GameEvent; sctx: SpeechContext } | null = null;
        for (const event of engine.events.splice(0)) {
          renderer.handleEvent(event);
          const sctx = speechCtxFor(event);
          // Offline handoff clears outgoing speech; the incoming turn bubble
          // waits for Ready so it survives the clear.
          const willHandoff =
            event.type === 'turn' &&
            !online &&
            !engine.teams[event.teamId]?.isAi &&
            lastActiveTeamRef.current !== null &&
            event.teamId !== lastActiveTeamRef.current;
          if (willHandoff) suppressSpeech = true;
          if (sctx && !willHandoff && !suppressSpeech) renderer.speak(event, sctx);
          if (sctx && willHandoff) pendingHandoffSpeechRef.current.push({ event, sctx });
          if (event.type === 'fire' && WEAPONS[event.weapon].kind === 'utility' && sctx && !suppressSpeech) {
            batchUtilityFire = { event, sctx };
          }
          switch (event.type) {
            case 'fire':
              if (isMyTurnRef.current && WEAPONS[event.weapon].kind !== 'utility') {
                pendingShotRef.current = true;
                fireSubmittedRef.current = false;
                submittedTurnRef.current = engine.turn;
                syncRetryAtRef.current = 0;
              }
              // Drop weapons are placed at the worm's feet — no launch sound.
              if (WEAPONS[event.weapon].kind !== 'drop') sound.play('fire');
              break;
            case 'explosion':
              sound.play('boom');
              break;
            case 'mineExplosion':
              sound.play('mine');
              break;
            case 'hurt':
              sound.play(event.source === 'mob' ? 'bite' : 'hurt');
              break;
            case 'death':
              sound.play('death');
              break;
            case 'splash':
              sound.play('splash');
              break;
            case 'bounce':
              sound.play('bounce');
              break;
            case 'jump':
              sound.play('jump');
              break;
            case 'turn':
              sound.play('turn');
              // Handoff follows the resolved teams, not the menu flag, so a stale
              // hotseat value cannot pause CPU turns or skip a human's dialog.
              // Offline only: online teams are all human-resolved and turns
              // arrive over the network, never by passing the device.
              if (!online && !engine.teams[event.teamId]?.isAi) {
                if (lastActiveTeamRef.current !== null && event.teamId !== lastActiveTeamRef.current) {
                  handoffRef.current = event.teamId;
                  setHandoff(event.teamId);
                  if (batchUtilityFire) pendingHandoffSpeechRef.current.unshift(batchUtilityFire);
                  renderer.clearSpeech();
                }
                lastActiveTeamRef.current = event.teamId;
              }
              break;
            case 'gameover':
              sound.play(engine.winnerTeam === 0 ? 'victory' : 'death');
              break;
            default:
              break;
          }
        }

        if (engine.phase === 'gameover') onResult();
      }

      const blips = renderer.render(dt, isPaused || awaitingOpponent);
      if (blips > 0) sound.play('blip');

      const next = engine.snapshot();
      snapshotRef.current = next;
      // UI sync at ~10 Hz: React never renders per frame.
      const now = performance.now();
      if (now - lastUiPush.current > 100) {
        lastUiPush.current = now;
        setSnapshot(next);
      }
    };

    const attach = async () => {
      try {
        const renderer = await ArenaRenderer.create(host, engine);
        if (disposed) {
          renderer.destroy();
          return;
        }
        rendererRef.current = renderer;
        // E2E needs the painted canvas and screen-to-world bounds; the renderer owns them now.
        const instrumentation = window as unknown as {
          __WORMAGE__: { painter: unknown; toWorld: (x: number, y: number) => { x: number; y: number }; worldToScreen: (x: number, y: number) => { x: number; y: number }; speech: () => unknown };
        };
        instrumentation.__WORMAGE__.painter = renderer.terrainPainter;
        instrumentation.__WORMAGE__.toWorld = (x, y) => renderer.toWorld(x, y);
        instrumentation.__WORMAGE__.worldToScreen = (x: number, y: number) => renderer.worldToScreen(x, y);
        instrumentation.__WORMAGE__.speech = () => renderer.speechSnapshot();
        renderer.app.ticker.add(tick);
        setReady(true);
      } catch (err) {
        if (!disposed) setError(err instanceof Error ? err.message : 'Renderer failed to start');
      }
    };
    void attach();

    const pauseAuto = () => {
      // Keep the current pause panel alive: the screen-capture picker blurs the
      // window, and closing the report card there would lose the capture.
      if (!pausedRef.current) setPause(true);
    };
    const onVisibility = () => {
      if (document.hidden) {
        pauseAuto();
        const engine = engineRef.current;
        if (engine) void flushDebugLog(engine);
      }
    };
    window.addEventListener('blur', pauseAuto);
    document.addEventListener('visibilitychange', onVisibility);
    const flushTimer = window.setInterval(() => {
      const engine = engineRef.current;
      if (engine) void flushDebugLog(engine);
    }, 30_000);

    cleanupRef.current = () => {
      window.clearInterval(flushTimer);
      window.removeEventListener('blur', pauseAuto);
      window.removeEventListener('visibilitychange', onVisibility);
      const renderer = rendererRef.current;
      if (renderer) {
        renderer.app.ticker.remove(tick);
        renderer.clearSpeech();
        renderer.destroy();
      }
      rendererRef.current = null;
      const engine = engineRef.current;
      if (engine) void flushDebugLog(engine);
      engineRef.current = null;
      delete (window as unknown as { __WORMAGE__?: unknown }).__WORMAGE__;
      // Freeze the shared context so this match's queued nodes never leak into later screens.
      soundRef.current?.suspend();
      soundRef.current = null;
    };

    };
    void start();
    return () => {
      disposed = true;
      if (timer) window.clearTimeout(timer);
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
    // The match runs from a settings snapshot taken at mount.    // The match runs from a settings snapshot taken at mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sound is a page-lifetime kit: keep it in sync when toggled mid-match,
  // so muting in pause Settings silences later match effects too.
  useEffect(() => {
    const sound = soundRef.current;
    if (!sound) return;
    sound.setEnabled(settings.sound);
    // Muting only blocks new scheduling; suspend also freezes nodes already queued.
    if (!settings.sound) sound.suspend();
  }, [settings.sound]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (capturingRef.current) return;
      if (handoffRef.current !== null) return;
      const notMyTurn = online && !isMyTurnRef.current;
      const target = e.target as HTMLElement | null;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const keys = bindingsRef.current;
      // Esc belongs to the browser while fullscreen; pausing on the same key would
      // resume the match the user just left.
      if (e.code === 'Escape' && document.fullscreenElement) return;
      if (e.code === 'Escape') {
        if (notMyTurn) return;
        e.preventDefault();
        // A sub-panel closes first; only the pause card resumes the match.
        if (pausePanelRef.current) setPausePanel(null);
        else setPause(!pausedRef.current);
        return;
      }
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      // A dialog button owns its own Enter/Space activation; other keys (e.g. pause) must pass through.
      if (
        (e.code === 'Enter' || e.code === 'Space') &&
        target?.closest('.overlay') &&
        (target.tagName === 'BUTTON' || target.tagName === 'A')
      ) {
        return;
      }
      // While a pause panel is open the dialog owns H (it edits its draft);
      // saving here would desync the draft and be overwritten on Save.
      if (e.code === keys.cycleDensity && !e.repeat && !pausePanelRef.current) {
        e.preventDefault();
        const current = settingsRef.current.hudDensity ?? 'minimal';
        const next = HUD_DENSITIES[(HUD_DENSITIES.indexOf(current) + 1) % HUD_DENSITIES.length];
        onSaveSettingsRef.current({ ...settingsRef.current, hudDensity: next });
        return;
      }
      if (notMyTurn) return;
      if (e.code === keys.pause) {
        e.preventDefault();
        if (pausePanelRef.current) setPausePanel(null);
        else setPause(!pausedRef.current);
        return;
      }
      if (pausedRef.current) {
        // Held fire auto-repeats keydown (e.g. Space held while Esc pauses);
        // only a fresh press resumes, never the repeat stream (#510).
        if (!e.repeat && (e.code === 'Enter' || e.code === 'Space')) {
          e.preventDefault();
          setPause(false);
        }
        return;
      }
      const engine = engineRef.current;
      const snap = snapshotRef.current;
      if (!engine || !snap || finishedRef.current) return;

      if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();

      if ([keys.left, keys.right, keys.aimUp, keys.aimDown].includes(e.code) || MOVEMENT_ALIAS_CODES.has(e.code)) {
        keysRef.current.add(e.code);
        return;
      }
      if (e.code === keys.fire) {
        keysRef.current.add(e.code);
        if (!engine.actionMode && !e.repeat && !snap.teams[snap.activeTeam]?.isAi) { if (online) engine.record({ type: 'startCharge' }); else engine.startCharge(); }
        return;
      }
      if (e.code === keys.jump) {
        if (engine.actionMode) { keysRef.current.add(e.code); return; }
        if (!e.repeat && !snap.teams[snap.activeTeam]?.isAi) { if (online) engine.record({ type: 'jump' }); else engine.jump(); }
        return;
      }
      if (e.code === keys.rope) {
        if (engine.actionMode) { keysRef.current.add(e.code); return; }
        if (!e.repeat && !snap.teams[snap.activeTeam]?.isAi) { if (online) engine.record({ type: 'rope' }); else engine.useRope(); }
        return;
      }
      const weaponByKey: Record<string, WeaponId> = {
        [keys.weapon1]: 'bazooka',
        [keys.weapon2]: 'grenade',
        [keys.weapon3]: 'shotgun',
        [keys.weapon4]: 'dynamite',
      };
      const weapon = weaponByKey[e.code];
      if (weapon) {
        if (engine.actionMode) {
          if (weapon === 'bazooka' || weapon === 'grenade' || weapon === 'shotgun') actionWeaponRef.current = weapon;
          return;
        }
        if (online) engine.record({ type: 'weapon', id: weapon }); else engine.selectWeapon(weapon);
        return;
      }
      if (!engine.actionMode && e.code === keys.endTurn && snap.phase === 'aim' && !snap.teams[snap.activeTeam]?.isAi) { if (online) engine.record({ type: 'endTurn' }); else engine.endTurn(); }
    };

    const up = (e: KeyboardEvent) => {
      if (capturingRef.current) return;
      const releasedAim = e.code === bindingsRef.current.aimUp || e.code === bindingsRef.current.aimDown;
      keysRef.current.delete(e.code);
      const engine = engineRef.current;
      if (!engine) return;
      // Commit the held aim angle so the log reproduces the next shot (issue #280).
      if (online && releasedAim && !pausedRef.current && engine.activeWorm) {
        engine.record({ type: 'aimAt', angle: engine.activeWorm.aimAngle });
      }
      if (e.code === bindingsRef.current.fire) {
        if (online) {
          if (engine.charging) {
            engine.recordShotState();
            engine.record({ type: 'releaseCharge' });
          }
        } else {
          engine.releaseCharge();
        }
      }
    };

    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, [setPause]);

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !ready) return;
    const canvas = renderer.canvas;

    const localPoint = (e: PointerEvent) => renderer.toWorld(e.clientX, e.clientY);

    const onDown = (e: PointerEvent) => {
      const engine = engineRef.current;
      if (!engine || pausedRef.current || finishedRef.current || handoffRef.current !== null) return;
      if (online && !isMyTurnRef.current) return;
      const snap = engine.snapshot();
      if (engine.actionMode) return;
      if (snap.phase !== 'aim' || snap.teams[snap.activeTeam]?.isAi) return;
      const point = localPoint(e);
      engine.setAimFromPoint(point.x, point.y);
      dragRef.current = { active: true, moved: false, startX: e.clientX, startY: e.clientY };
      canvas.setPointerCapture(e.pointerId);
    };

    const onMove = (e: PointerEvent) => {
      const engine = engineRef.current;
      if (!engine) return;
      pointerClientRef.current = { x: e.clientX, y: e.clientY };
      hudAimRef.current = null;
      if (engine.actionMode) renderer.setAimPoint(localPoint(e).x, localPoint(e).y);
      const drag = dragRef.current;
      if (!drag.active) return;
      if (online && !isMyTurnRef.current) return;
      const point = localPoint(e);
      const worm = engine.activeWorm;
      if (!worm) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) >= DRAG_SLOP_PX) {
        drag.moved = true;
      }
      engine.setAimFromPoint(point.x, point.y);
      if (!engine.charging) {
        const distance = Math.hypot(point.x - worm.x, point.y - (worm.y - 14));
        engine.power = Math.min(1, Math.max(0.12, distance / 340));
      }
    };

    const onUp = () => {
      const engine = engineRef.current;
      const wasActive = dragRef.current.active;
      const moved = dragRef.current.moved;
      dragRef.current = { active: false, moved: false, startX: 0, startY: 0 };
      if (!engine || engine.actionMode || !wasActive || !moved) return;
      // The other thumb may be holding FIRE; its release owns the shot.
      if (engine.charging) return;
      if (online) {
        engine.recordShotState();
        engine.record({ type: 'fire' });
      } else {
        engine.fire();
      }
    };

    const onCancel = () => {
      dragRef.current = { active: false, moved: false, startX: 0, startY: 0 };
    };

    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onCancel);
    const noMenu = (e: Event) => e.preventDefault();
    canvas.addEventListener('contextmenu', noMenu);
    return () => {
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onCancel);
      canvas.removeEventListener('contextmenu', noMenu);
    };
  }, [ready]);

  // Online: apply opponent actions from polled server state.
  // shortcut: the action lands at this client's tick, not the sender's, so the
  // local engine can drift from the server snapshot; add a snapshot re-sync
  // before online play leaves the prototype (M4b).
  useEffect(() => {
    if (!online || !onlineMatch.data || !engineRef.current) return;
    const engine = engineRef.current;
    const serverActions = (onlineMatch.data as { actions?: Array<{ tick: number; action: { type: string; [k: string]: unknown }; playerId: string }> }).actions ?? [];
    if (serverActions.length <= lastServerActionCountRef.current) return;
    const newActions = serverActions.slice(lastServerActionCountRef.current);
    for (const entry of newActions) {
      // Only apply opponent's actions (local player's were already applied).
      if (entry.playerId !== playerId) {
        engine.applyAction(entry.action as Parameters<typeof engine.applyAction>[0]);
      }
    }
    lastServerActionCountRef.current = serverActions.length;
  }, [online, onlineMatch.data, playerId]);

  // Online: finish from the server-settled terminal record. A forfeit appends
  // no action, so without this the opponent would never reach the result.
  useEffect(() => {
    if (!online || !onlineMatch.data || !engineRef.current || finishedRef.current) return;
    const result = terminalOnlineResult(onlineMatch.data, engineRef.current, seedRef.current, playerTeamIndex);
    if (result) {
      finishedRef.current = true;
      onFinish(result);
    }
    // ready re-runs a terminal record that arrived before the engine existed.
  }, [online, onlineMatch.data, playerId, onFinish, ready]);

  // Online: submit local commit actions to server.
  useEffect(() => {
    if (!online || !onlineCode || !playerId || !engineRef.current) return;
    if (engineMismatch) return;
    const engine = engineRef.current;
    const syncTurn = () => {
      // The engine advances after a resolved shot without recording an input.
      // Ask the server to simulate to now; it rejects a projectile still in flight.
      if (engineMismatchRef.current) return;
      if (!pendingShotRef.current || !fireSubmittedRef.current) return;
      if (engine.phase !== 'gameover' && engine.turn <= submittedTurnRef.current) return;
      const now = performance.now();
      if (now < syncRetryAtRef.current) return;
      syncRetryAtRef.current = now + 1000;
      const turn = submittedTurnRef.current;
      void submitAction.mutateAsync({
        code: onlineCode,
        playerId,
        action: { type: 'endTurn' },
        clientActionId: `${turn}-endTurn-sync`,
        tick: engine.tick,
      }).then(() => {
        if (submittedTurnRef.current === turn) {
          pendingShotRef.current = false;
          fireSubmittedRef.current = false;
          syncRetryAtRef.current = 0;
        }
      }).catch((error: unknown) => {
        const message = serverErrorMessage(error);
        if (message && TERMINAL_ONLINE_ERRORS.has(message)) {
          pendingShotRef.current = false;
          fireSubmittedRef.current = false;
          syncRetryAtRef.current = 0;
          showToast(friendlyOnlineError(message));
          void refetchOnlineMatch();
        }
      });
    };

    const interval = window.setInterval(() => {
      // A resolved shot must never wait behind newer input from the next turn.
      syncTurn();
      if (flushingCommitsRef.current) return;
      flushingCommitsRef.current = true;
      void (async () => {
        if (engineMismatchRef.current) return;
        if (performance.now() < commitRetryAtRef.current) return;
        const log = engine.log;
        const count = lastLocalActionCountRef.current;
        const newEntries = log.slice(count);
        let processed = 0;
        for (const entry of newEntries) {
          if (entry.action.type === 'endTurn') {
            pendingShotRef.current = false;
            fireSubmittedRef.current = false;
            submittedTurnRef.current = engine.turn;
            syncRetryAtRef.current = 0;
          }
          // Every logged action goes up: move/reel/aimAt/setPower included,
          // so the server log reproduces the shot without local state (#280).
          try {
            await submitAction.mutateAsync({
              code: onlineCode,
              playerId,
              action: entry.action as { type: string; [k: string]: unknown },
              clientActionId: `${entry.tick}-${entry.action.type}-${count + processed}`,
              tick: entry.tick,
            });
            if (entry.action.type === 'fire' || entry.action.type === 'releaseCharge') fireSubmittedRef.current = true;
            processed += 1;
          } catch (error: unknown) {
            const message = serverErrorMessage(error);
            if (message && TERMINAL_ONLINE_ERRORS.has(message)) {
              processed += 1;
              showToast(friendlyOnlineError(message));
              void refetchOnlineMatch();
              continue;
            }
            commitRetryAtRef.current = performance.now() + 1000;
            break;
          }
        }
        lastLocalActionCountRef.current = count + processed;
        if (processed !== newEntries.length) return;
        syncTurn();
      })().finally(() => { flushingCommitsRef.current = false; });
    }, 200);
    return () => window.clearInterval(interval);
  }, [online, onlineCode, playerId, submitAction, refetchOnlineMatch]);

  const engine = engineRef.current;

  return (
    <div className="game-shell">
      <div ref={hostRef} className="arena-host" data-testid="arena" aria-label="Battle arena" role="img" />

      {!ready && !error && (
        <div className="loading-overlay">
          <div className="loader" />
          <p>Digging trenches…</p>
        </div>
      )}
      {error && (
        <div className="loading-overlay">
          <p className="error-text">The arena could not start: {error}</p>
          <button type="button" className="primary-btn" onClick={onExit}>
            Back to menu
          </button>
        </div>
      )}

      {snapshot && ready && (
        <Hud
          snapshot={snapshot}
          paused={paused}
          density={settings.hudDensity ?? 'minimal'}
          onMove={(dir) => {
            hudMoveRef.current = dir;
          }}
          onAim={(dir) => {
            const e = engineRef.current;
            if (!e) return;
            if (e.actionMode) {
              // HUD aim takes over from the stored pointer until the next
              // canvas pointer movement restores pointer ownership.
              pointerClientRef.current = null;
              rendererRef.current?.clearAimPoint();
              const w = e.teams.find((t) => !t.isAi)?.worms.find((w) => w.alive);
              if (w) hudAimRef.current = (hudAimRef.current ?? w.aimAngle) + dir * 0.06;
              return;
            }
            e.aimBy(dir * 0.06);
          }}
          onAimStop={() => { if (online) { const e = engineRef.current; if (e?.activeWorm) e.record({ type: 'aimAt', angle: e.activeWorm.aimAngle }); } }}
          onJump={() => { if (engineRef.current?.actionMode) { hudJumpQueuedRef.current = true; return; } if (!isMyTurnRef.current) return; const e = engineRef.current; if (!e) return; if (online) e.record({ type: 'jump' }); else e.jump(); }}
          onRope={() => { if (engineRef.current?.actionMode) { const e = engineRef.current; const w = e?.teams.find((t) => !t.isAi)?.worms.find((x) => x.alive); hudRopeRef.current = w ? !w.rope : !hudRopeRef.current; hudRopePendingRef.current = hudRopeRef.current && !!w && !w.rope; return; } if (!isMyTurnRef.current) return; const e = engineRef.current; if (!e) return; if (online) e.record({ type: 'rope' }); else e.useRope(); }}
          onReel={(dir) => { if (engineRef.current?.actionMode) { hudReelRef.current = dir; return; } if (isMyTurnRef.current) engineRef.current?.recordReel(dir); }}
          onChargeStart={() => { if (engineRef.current?.actionMode) { hudFireRef.current = true; return; } if (!isMyTurnRef.current) return; const e = engineRef.current; if (!e) return; if (online) e.record({ type: 'startCharge' }); else e.startCharge(); }}
          onChargeEnd={() => { if (engineRef.current?.actionMode) { hudFireRef.current = false; return; } if (!isMyTurnRef.current) return; const e = engineRef.current; if (!e) return; if (online) { if (e.charging) { e.recordShotState(); e.record({ type: 'releaseCharge' }); } } else e.releaseCharge(); }}
          onChargeCancel={() => { if (engineRef.current?.actionMode) { hudFireRef.current = false; return; } engineRef.current?.cancelCharge(); }}
          onSelectWeapon={(weapon) => { if (engineRef.current?.actionMode) { if (weapon === 'bazooka' || weapon === 'grenade' || weapon === 'shotgun') actionWeaponRef.current = weapon; return; } if (!isMyTurnRef.current) return; const e = engineRef.current; if (!e) return; if (online) e.record({ type: 'weapon', id: weapon }); else e.selectWeapon(weapon); }}
          onEndTurn={() => { if (engineRef.current?.actionMode) return; if (!isMyTurnRef.current) return; const e = engineRef.current; if (!e) return; if (online) e.record({ type: 'endTurn' }); else e.endTurn(); }}
          onPause={() => {
            // The capture hides the overlay; the HUD is clickable during that
            // window and must not close the report panel.
            if (!capturingRef.current) setPause(true);
          }}
        />
      )}

      {debugMode && snapshot && ready && (
        <AiDecisionOverlay thinking={snapshot.aiThinking} decision={aiDecision} />
      )}

      {paused && (
        <div
          ref={dialogRef}
          className={`overlay pause-overlay${capturing ? ' pause-overlay--capturing' : ''}`}
          role="dialog"
          aria-modal="true"
          aria-label={pausePanel === 'settings' ? 'Settings' : pausePanel === 'controls' ? 'Controls' : pausePanel === 'report' ? 'Report a bug' : 'Game paused'}
          onClick={(event) => {
            if (event.target === event.currentTarget && pausePanel) setPausePanel(null);
          }}
        >
          {pausePanel === 'settings' ? (
            <SettingsDialog settings={settings} onSave={onSaveSettings} onClose={() => setPausePanel(null)} />
          ) : pausePanel === 'controls' ? (
            <ControlsDialog bindings={bindings} onSave={onSaveBindings} onClose={() => setPausePanel(null)} />
          ) : pausePanel === 'report' ? (
            <BugReportDialog onCapture={captureReport} onSend={sendReport} onClose={() => setPausePanel(null)} />
          ) : (
            <div className="overlay-card">
              <p className="eyebrow">Truce</p>
              <h2>Paused</h2>
              <p className="muted">
                The battle is paused. Clock, wind and fuses are frozen. Catch your breath, commander.
              </p>
              <div className="overlay-actions">
                <button type="button" className="primary-btn" onClick={() => { playUiClick(settings.sound); setPause(false); }} data-testid="btn-resume">
                  Resume
                </button>
                <button
                  type="button"
                  className="ghost-btn"
                  data-testid="btn-controls"
                  autoFocus={lastPanel.current === 'controls'}
                  onClick={() => { playUiClick(settings.sound); setPausePanel('controls'); }}
                >
                  Controls
                </button>
                <button
                  type="button"
                  className="ghost-btn"
                  data-testid="btn-settings"
                  autoFocus={lastPanel.current === 'settings'}
                  onClick={() => { playUiClick(settings.sound); setPausePanel('settings'); }}
                >
                  Settings
                </button>
                <button
                  type="button"
                  className="ghost-btn"
                  data-testid="btn-report"
                  autoFocus={lastPanel.current === 'report'}
                  onClick={() => { playUiClick(settings.sound); setPausePanel('report'); }}
                >
                  Report bug
                </button>
                {fullscreen.supported && !fullscreen.active && (
                  <button
                    type="button"
                    className="ghost-btn"
                    onClick={() => { playUiClick(settings.sound); void enterDemoFullscreen(); }}
                    data-testid="btn-fullscreen"
                  >
                    Fullscreen
                  </button>
                )}
                <button type="button" className="ghost-btn" data-testid="btn-restart" onClick={() => { playUiClick(settings.sound); onRestart(); }}>
                  Restart Match
                </button>
                <button type="button" className="danger-btn outline" onClick={() => { playUiClick(settings.sound); onExit(); }}>
                  Quit to Menu
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {rotateGate && (
        <div
          className="overlay rotate-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Rotate your device"
          data-testid="rotate-gate"
        >
          <div className="overlay-card">
            <p className="eyebrow">Landscape only</p>
            <h2>Rotate your device</h2>
            <p className="muted">Wormage is played in landscape. Turn your phone sideways to continue the match.</p>
          </div>
        </div>
      )}

      {online && (
        <div className="online-turn-banner">
          <span>
            {isMyTurn ? 'Your turn' : "Opponent's turn"}
            {onlineMatch.data && ` · ${Math.max(0, Math.ceil((new Date(onlineMatch.data.turnStartedAt).getTime() + onlineMatch.data.turnSeconds * 1000 - Date.now()) / 1000))}s`}
          </span>
          {confirmForfeit ? (
            <>
              <button
                type="button"
                className="danger-btn"
                onClick={surrenderOnlineMatch}
                disabled={forfeit.isPending}
                data-testid="btn-forfeit-confirm"
              >
                Confirm forfeit?
              </button>
              <button type="button" className="ghost-btn" onClick={() => setConfirmForfeit(false)} data-testid="btn-forfeit-cancel">
                Keep playing
              </button>
            </>
          ) : (
            <button type="button" className="danger-btn" onClick={() => setConfirmForfeit(true)} data-testid="btn-forfeit">
              Forfeit
            </button>
          )}
        </div>
      )}
      {online && onlineMatch.data?.status === 'waiting' && onlineCode && (
        <div className="online-waiting-banner" data-testid="online-waiting">
          <span>
            Share code <strong>{onlineCode}</strong> · {onlineMatch.data.players.length}/{onlineMatch.data.maxPlayers} players
          </span>
          <button type="button" className="ghost-btn" onClick={copyInviteLink} data-testid="btn-copy-invite">
            Copy invite
          </button>
        </div>
      )}
      {online && onlineCode && onlineMatch.error && !onlineMatch.data && (
        <div className="online-waiting-banner" data-testid="online-room-error">
          <span>Could not load room {onlineCode}.</span>
          <button type="button" className="ghost-btn" onClick={() => void refetchOnlineMatch()} data-testid="btn-retry-room">
            Retry
          </button>
        </div>
      )}
      {toast && (
        <div className="online-toast" data-testid="online-toast" role="status">
          {toast}
        </div>
      )}

      {handoff !== null && (
        <div className="overlay handoff-overlay" data-testid="handoff-overlay" role="dialog" aria-modal="true" aria-label="Pass the device">
          <div className="overlay-card">
            <p className="eyebrow">Pass the device</p>
            <h2>Player {handoff + 1}&apos;s turn</h2>
            <p className="muted">Hand the device to the next commander before you act.</p>
            <div className="overlay-actions">
              <button
                type="button"
                className="primary-btn"
                data-testid="btn-handoff-ready"
                onClick={() => {
                  handoffRef.current = null;
                  setHandoff(null);
                  const pending = pendingHandoffSpeechRef.current;
                  pendingHandoffSpeechRef.current = [];
                  for (const item of pending) rendererRef.current?.speak(item.event, item.sctx);
                }}
              >
                Ready
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
