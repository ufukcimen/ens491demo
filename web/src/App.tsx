import { useCallback, useEffect, useState } from 'react';
import { m } from '../../engine/src/messages/index.ts';
import { get, put, type AppView, type Stage } from './api.ts';
import { ChangesScreen } from './screens/Changes.tsx';
import { PlanScreen } from './screens/Plan.tsx';
import { ProjectScreen } from './screens/Project.tsx';
import { RequirementsScreen } from './screens/Requirements.tsx';
import { ReviewScreen } from './screens/Review.tsx';
import { SettingsScreen } from './screens/Settings.tsx';
import { SetupScreen } from './screens/Setup.tsx';
import { SprintScreen } from './screens/Sprint.tsx';
import { Notice, Pill, Segmented } from './ui.tsx';

export type Screen = 'setup' | 'project' | 'requirements' | 'plan' | 'sprint' | 'review' | 'changes' | 'settings';

export interface ScreenProps {
  view: AppView;
  refresh: () => Promise<AppView | null>;
  go: (screen: Screen, options?: { taskId?: string; sprintId?: string }) => void;
  expert: boolean;
}

const STAGES: Stage[] = ['set_up', 'requirements_confirmed', 'decomposed', 'planned', 'approved', 'sprint_running', 'done'];
const reached = (view: AppView, stage: Stage) => (view.project ? STAGES.indexOf(view.project.project.stage) >= STAGES.indexOf(stage) : false);

/** Where a user naturally is, given how far the project has come. */
function homeScreen(view: AppView): Screen {
  if (!view.settings.setupComplete) return 'setup';
  if (!view.project) return 'project';
  if (reached(view, 'approved')) return 'sprint';
  if (reached(view, 'requirements_confirmed')) return 'plan';
  return 'requirements';
}

function canOpen(view: AppView, screen: Screen): boolean {
  switch (screen) {
    case 'setup':
    case 'settings':
      return true;
    case 'project':
      return view.settings.setupComplete;
    case 'requirements':
      return view.project !== null;
    case 'plan':
      return reached(view, 'requirements_confirmed');
    case 'changes':
      // After the project is finished (or while a change round is being prepared).
      return view.changes !== null || view.project?.project.stage === 'done';
    case 'sprint':
    case 'review':
      return reached(view, 'approved');
  }
}

export function App() {
  const [view, setView] = useState<AppView | null>(null);
  const [down, setDown] = useState(false);
  const [screen, setScreen] = useState<Screen | null>(null);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [sprintId, setSprintId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const v = await get<AppView>('/api/app');
      setView(v);
      setDown(false);
      return v;
    } catch {
      setDown(true);
      return null;
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(refresh, 2500);
    return () => clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    if (view && screen === null) setScreen(homeScreen(view));
  }, [view, screen]);

  const go = useCallback<ScreenProps['go']>((next, options) => {
    if (options?.taskId) setTaskId(options.taskId);
    if (options?.sprintId) setSprintId(options.sprintId);
    setScreen(next);
    window.scrollTo(0, 0);
  }, []);

  if (!view || !screen) return <div className="boot">{down ? m().app.serverDown : m().app.loading}</div>;

  const expert = view.settings.uiMode === 'expert';
  const tool = view.config.tools[view.settings.codingTool];
  const billing = view.settings.billing[view.settings.codingTool];
  // An existing project is practice or real for good; the setting only applies to new projects.
  const practice = view.project ? view.project.project.repo.host === 'practice' : view.settings.practiceMode;
  const props: ScreenProps = { view, refresh, go, expert };
  const steps: Screen[] = ['setup', 'project', 'requirements', 'plan', 'sprint'];
  const current = screen === 'review' ? 'sprint' : screen;

  return (
    <div className={`app mode-${view.settings.uiMode}`}>
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            ◆
          </span>
          <span className="brand-name">{m().app.name}</span>
          {view.project && <span className="brand-project">{view.project.project.name}</span>}
        </div>
        <div className="topbar-right">
          {practice ? (
            <Pill tone="warn" title={m().app.practiceBadgeHint}>
              {m().app.practiceBadge}
            </Pill>
          ) : (
            <Pill tone="info" title={m().setup.billingActive(tool.displayName, m().settings.billingOptions[billing])}>
              {tool.displayName} · {m().settings.billingOptions[billing]}
            </Pill>
          )}
          <Segmented
            value={view.settings.uiMode}
            onChange={async (uiMode) => {
              await put('/api/settings', { uiMode });
              await refresh();
            }}
            options={[
              { value: 'guided', label: m().mode.guided, title: m().mode.guidedHint },
              { value: 'expert', label: m().mode.expert, title: m().mode.expertHint },
            ]}
          />
        </div>
      </header>

      <nav className="steps" aria-label="Steps">
        {steps.map((s, i) => {
          const open = canOpen(view, s);
          const done = steps.indexOf(homeScreen(view)) > i || (s === 'sprint' && view.project?.project.stage === 'done');
          return (
            <button key={s} className={`step ${current === s ? 'is-current' : ''} ${done ? 'is-done' : ''}`} disabled={!open} onClick={() => go(s)}>
              <span className="step-index">{done ? '✓' : i + 1}</span>
              {m().nav[s]}
            </button>
          );
        })}
        {canOpen(view, 'changes') && (
          <button className={`step ${screen === 'changes' ? 'is-current' : ''}`} onClick={() => go('changes')}>
            <span className="step-index">↻</span>
            {m().nav.changes}
          </button>
        )}
        <span className="steps-spacer" />
        <button className={`step step-settings ${screen === 'settings' ? 'is-current' : ''}`} onClick={() => go('settings')}>
          ⚙ {m().nav.settings}
        </button>
      </nav>

      <main className="content">
        {down && <Notice tone="bad">{m().app.serverDown}</Notice>}
        {screen === 'setup' && <SetupScreen {...props} />}
        {screen === 'project' && <ProjectScreen {...props} />}
        {screen === 'requirements' && <RequirementsScreen {...props} />}
        {screen === 'plan' && <PlanScreen {...props} />}
        {screen === 'sprint' && <SprintScreen {...props} sprintId={sprintId} onSprint={setSprintId} />}
        {screen === 'review' && taskId && <ReviewScreen {...props} taskId={taskId} />}
        {screen === 'changes' && view.project && <ChangesScreen {...props} />}
        {screen === 'settings' && <SettingsScreen {...props} />}
      </main>
    </div>
  );
}
