import { useCallback, useRef, useState } from 'react';
import { GameView } from './ui/GameView';
import { MainMenu } from './ui/MainMenu';
import { createOnlineMatchInput } from './ui/OnlineMatchDialog';
import { friendlyOnlineError, serverErrorMessage } from './ui/onlineResult';
import { NewGameMenu } from './ui/NewGameMenu';
import { ResultScreen } from './ui/ResultScreen';
import { enterDemoFullscreen } from './ui/fullscreen';
import {
  loadBindings,
  loadPlayer,
  loadSettings,
  saveBindings,
  saveOnlineSession,
  saveSettings,
} from './state/storage';
import { useCreateOnlineMatch, useRegisterMatch } from './api/queries';
import { humanCountFor } from './game/config';
import type { GameSettings } from './game/types';
import type { Bindings } from './state/bindings';
import { completeStage, nextStage } from './state/stages';
import type { Stage } from './state/stages';
import { LocalStorageProfileRepository, withMissionComplete } from './state/profile';
import type { Screen, SessionResult } from './types';

function newClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `match-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export default function App() {
  const [settings, setSettings] = useState<GameSettings>(() => loadSettings());
  const [bindings, setBindings] = useState<Bindings>(() => loadBindings());
  const [player] = useState(() => loadPlayer());
  const [screen, setScreen] = useState<Screen>('menu');
  const [onlineCode, setOnlineCode] = useState<string | null>(null);
  const [onlinePlayerIndex, setOnlinePlayerIndex] = useState(0);
  const [matchKey, setMatchKey] = useState(0);
  const [result, setResult] = useState<SessionResult | null>(null);
  const [onlineResult, setOnlineResult] = useState<SessionResult | null>(null);
  const [rematchError, setRematchError] = useState<string | null>(null);
  const rematchSeqRef = useRef(0);
  const profileRepositoryRef = useRef<LocalStorageProfileRepository | null>(null);
  if (!profileRepositoryRef.current) {
    profileRepositoryRef.current = new LocalStorageProfileRepository();
    profileRepositoryRef.current.load();
  }
  const clientMatchId = useRef<string>('');
  const register = useRegisterMatch();

  const createOnline = useCreateOnlineMatch();

  const startOnlineMatch = useCallback((code: string, playerIndex: number) => {
    setOnlineCode(code);
    setOnlinePlayerIndex(playerIndex);
    setOnlineResult(null);
    setScreen('online-game');
  }, []);

  // Rematch replays the finished match's rules (guests never owned the lobby
  // settings); the menu is only a fallback for missing fields.
  const rematchOnline = useCallback(async () => {
    if (createOnline.isPending) return;
    setRematchError(null);
    const seq = ++rematchSeqRef.current;
    const fromMatch = onlineResult?.config;
    const base: GameSettings = {
      ...settings,
      turnSeconds: fromMatch?.turnSeconds ?? settings.turnSeconds,
      wind: fromMatch?.wind ?? settings.wind,
      difficulty: fromMatch?.difficulty ?? settings.difficulty,
      map: fromMatch?.map ?? settings.map,
      mode: fromMatch?.mode ?? settings.mode,
      loadout: fromMatch?.loadout ?? settings.loadout,
      actionMode: fromMatch?.actionMode ?? settings.actionMode,
      wormsPerTeam: fromMatch?.wormsPerTeam ?? settings.wormsPerTeam ?? 3,
      teamCount: 2,
      teamNames: fromMatch?.teamNames?.slice(0, 2) ?? settings.teamNames?.slice(0, 2),
    };
    try {
      const res = await createOnline.mutateAsync(
        createOnlineMatchInput(base, player, fromMatch?.teamNames?.[0] ?? settings.teamNames?.[0]),
      );
      // The player may have left meanwhile; a stale success must not navigate.
      if (rematchSeqRef.current !== seq) return;
      saveOnlineSession({ code: res.match.code, playerId: player.id, playerName: player.name, teamName: res.match.players.find((pl) => pl.playerId === player.id)?.teamName ?? 'Team 1' });
      startOnlineMatch(res.match.code, 0);
    } catch (e) {
      if (rematchSeqRef.current !== seq) return;
      setRematchError(friendlyOnlineError(serverErrorMessage(e) ?? (e instanceof Error ? e.message : e)));
    }
  }, [createOnline, player, settings, onlineResult, startOnlineMatch]);

  const startMatch = useCallback(() => {
    // Start and Play Again are the user gesture the Fullscreen API requires.
    void enterDemoFullscreen();
    clientMatchId.current = newClientId();
    register.reset();
    setMatchKey((key) => key + 1);
    setScreen('game');
  }, [register]);

  const submitResult = useCallback(
    (finished: SessionResult) => {
      if (humanCountFor(finished.config) > 1) return;
      register.mutate({
        clientMatchId: clientMatchId.current || newClientId(),
        playerId: player.id,
        playerName: player.name,
        teamName: settings.teamNames?.[0] ?? 'Ironclad',
        score: finished.score,
        durationSeconds: finished.durationSeconds,
        endReason: finished.endReason,
        turnSeconds: finished.config.turnSeconds,
        wind: finished.config.wind,
        difficulty: finished.config.difficulty,
        map: finished.config.map,
        mode: finished.config.mode,
        loadout: finished.config.loadout,
        actionMode: finished.config.actionMode ?? false,
        kills: finished.kills,
      });
    },
    [player.id, player.name, register, settings],
  );

  const handleFinish = useCallback(
    (finished: SessionResult) => {
      const currentStage = localStorage.getItem('wormage.currentStage');
      const withStage: SessionResult = currentStage
        ? { ...finished, stageId: currentStage }
        : finished;
      if (currentStage && finished.winnerTeam === 0) {
        completeStage(currentStage);
        const repository = profileRepositoryRef.current;
        if (repository) {
          const nextProfile = withMissionComplete(repository.load(), currentStage);
          repository.save(nextProfile);
        }
      }
      localStorage.removeItem('wormage.currentStage');
      setResult(withStage);
      setScreen('result');
      submitResult(withStage);
    },
    [submitResult],
  );

  const handleNextStage = useCallback(
    (stage: Stage) => {
      const nextSettings: GameSettings = {
        ...settings,
        map: stage.map,
        mode: stage.mode,
        difficulty: stage.difficulty,
        wormsPerTeam: stage.wormsPerTeam,
      };
      setSettings(nextSettings);
      saveSettings(nextSettings);
      localStorage.setItem('wormage.currentStage', stage.id);
      startMatch();
    },
    [settings, startMatch],
  );

  const handleNextStageClick = useCallback(() => {
    const next = result?.stageId ? nextStage(result.stageId) : null;
    if (next) handleNextStage(next);
  }, [result, handleNextStage]);

  const handleSaveSettings = useCallback((next: GameSettings) => {
    setSettings(next);
    saveSettings(next);
  }, []);

  const handleSaveBindings = useCallback((next: Bindings) => {
    setBindings(next);
    saveBindings(next);
  }, []);

  // Two static routes: /project is the informational page, everything else plays.
  if (window.location.pathname.startsWith('/project')) {
    return (
      <div className="app">
        <MainMenu />
      </div>
    );
  }

  return (
    <div className="app">
      {screen === 'menu' && (
        <NewGameMenu
          onStart={startMatch}
          settings={settings}
          onSaveSettings={handleSaveSettings}
          bindings={bindings}
          onSaveBindings={handleSaveBindings}
          player={player}
          onStartOnline={startOnlineMatch}
        />
      )}

      {screen === 'online-game' && onlineCode && (
        <GameView
          key={onlineCode}
          settings={settings}
          bindings={bindings}
          onSaveSettings={handleSaveSettings}
          onSaveBindings={handleSaveBindings}
          onFinish={(finished) => {
            setOnlineResult(finished);
            setScreen('online-result');
          }}
          onRestart={() => setScreen('menu')}
          onExit={() => setScreen('menu')}
          online
          onlineCode={onlineCode}
          playerId={player.id}
          playerTeamIndex={onlinePlayerIndex}
        />
      )}

      {screen === 'online-result' && onlineResult && (
        <>
          {rematchError && <p className="banner banner-danger" data-testid="rematch-error">{rematchError}</p>}
          <ResultScreen
            // Display-only: the engine runs two-human hotseat config, but the
            // screen must present the viewer-relative outcome, not the shared-device copy.
            result={{ ...onlineResult, config: { ...onlineResult.config, hotseat: false } }}
            saving={false}
            saveError={false}
            sound={settings.sound}
            onRetry={() => {}}
            onPlayAgain={() => void rematchOnline()}
            onMenu={() => {
              rematchSeqRef.current += 1;
              setScreen('menu');
            }}
            nextStage={null}
            isStage={false}
          />
        </>
      )}

      {screen === 'game' && (
        <GameView
          key={matchKey}
          settings={settings}
          bindings={bindings}
          onSaveSettings={handleSaveSettings}
          onSaveBindings={handleSaveBindings}
          onFinish={handleFinish}
          onRestart={startMatch}
          onExit={() => setScreen('menu')}
        />
      )}

      {screen === 'result' && result && (
        <ResultScreen
          result={result}
          saving={register.isPending}
          saveError={register.isError}
          sound={settings.sound}
          onRetry={() => result && submitResult(result)}
          onPlayAgain={startMatch}
          onMenu={() => window.location.assign('/project')}
          nextStage={result.stageId ? nextStage(result.stageId) : null}
          isStage={Boolean(result.stageId)}
          onNextStage={handleNextStageClick}
        />
      )}
    </div>
  );
}
