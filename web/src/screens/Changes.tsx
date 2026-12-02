/**
 * Change rounds: after the project is finished, the user describes what
 * should be different; new requirements, tasks and sprints are planned,
 * approved and appended, and the loop continues on the Sprint screen.
 */
import { useEffect, useState } from 'react';
import { m } from '../../../engine/src/messages/index.ts';
import { post, put, runJob, type RequirementsDoc } from '../api.ts';
import type { ScreenProps } from '../App.tsx';
import { Button, Card, ErrorBox, Notice, Output, useAction } from '../ui.tsx';
import { PlanView } from './Plan.tsx';
import { RequirementsEditor } from './Requirements.tsx';

export function ChangesScreen({ view, refresh, go, expert }: ScreenProps) {
  const t = m().changes;
  const project = view.project!;
  const round = view.changes;
  const finished = project.project.stage === 'done';
  const practice = project.project.repo.host === 'practice';
  const [text, setText] = useState('');
  const [draft, setDraft] = useState<RequirementsDoc | null>(round?.requirements ?? round?.requirementsDraft ?? null);
  const [working, setWorking] = useState<string | null>(null);
  const [progress, setProgress] = useState('');
  const [rewrite, setRewrite] = useState(false);
  const action = useAction();

  // Follow the server when another step (or the CLI) changed the round.
  const serverDraft = JSON.stringify(round?.requirements ?? round?.requirementsDraft ?? null);
  useEffect(() => {
    setDraft(JSON.parse(serverDraft) as RequirementsDoc | null);
  }, [serverDraft, project.project.id]);

  const job = async (label: string, path: string, body: unknown) => {
    setWorking(label);
    setProgress('');
    const ok = await action.run(async () => {
      await runJob(path, body, setProgress);
      await refresh();
    });
    setWorking(null);
    return ok;
  };
  const request = async () => {
    if (await job(t.working, '/api/changes/request', { text })) setRewrite(false);
  };
  const confirm = () =>
    action.run(async () => {
      await put('/api/changes/requirements', { doc: draft });
      await refresh();
    });
  const discard = () =>
    action.run(async () => {
      await post('/api/changes/discard');
      setText('');
      setRewrite(false);
      await refresh();
    });
  const approve = () =>
    action.run(async () => {
      const result = await post<{ firstSprint: string }>('/api/changes/approve');
      await refresh();
      go('sprint', { sprintId: result.firstSprint });
    });

  const head = (title: string, intro: string) => (
    <div className="page-head">
      <h1>{title}</h1>
      <p>{intro}</p>
      {round && <p className="muted">{t.round(round.number)}</p>}
    </div>
  );
  const progressBox = working && (
    <>
      <p className="muted" style={{ marginTop: 10 }}>
        {working}
      </p>
      <Output text={progress} maxHeight={150} />
    </>
  );

  if (!finished && !round) {
    return (
      <div className="narrow stack">
        {head(t.title, t.intro)}
        <Notice tone="info">{t.notFinished}</Notice>
        <div>
          <Button kind="primary" onClick={() => go('sprint')}>
            {m().nav.sprint}
          </Button>
        </div>
      </div>
    );
  }

  // 1. Write the request.
  if (!draft || rewrite) {
    return (
      <div className="narrow stack">
        {head(t.title, t.intro)}
        {view.finishedRounds > 0 && <p className="muted">{t.history(view.finishedRounds)}</p>}
        {practice && <Notice tone="warn">{t.practiceNote}</Notice>}
        <ErrorBox error={action.error} onDismiss={() => action.setError(null)} />
        <Card>
          <textarea className="tall" value={text} placeholder={t.placeholder} onChange={(e) => setText(e.target.value)} disabled={working !== null} autoFocus />
          <div className="row" style={{ marginTop: 12 }}>
            <Button kind="primary" size="large" onClick={request} disabled={working !== null || !text.trim()} busyLabel={t.working}>
              {t.submit}
            </Button>
            {rewrite && <Button onClick={() => setRewrite(false)}>{m().common.cancel}</Button>}
          </div>
          {progressBox}
        </Card>
      </div>
    );
  }

  const confirmed = round?.requirements !== null && round?.requirements !== undefined && JSON.stringify(round.requirements) === JSON.stringify(draft);
  const hasPlan = confirmed && round?.taskPlan && round.sprintPlan;

  return (
    <div className={hasPlan ? 'stack' : 'narrow stack'}>
      {head(hasPlan ? t.planTitle : t.draftTitle, hasPlan ? t.planHint : t.draftIntro)}
      <ErrorBox error={action.error} onDismiss={() => action.setError(null)} />

      {round?.requestText && (
        <Card title={t.yourRequest}>
          <p className="pre-wrap muted" style={{ margin: 0 }}>
            {round.requestText.trim()}
          </p>
        </Card>
      )}

      {/* 2. Confirm the new requirements. */}
      {!hasPlan && <RequirementsEditor draft={draft} onChange={setDraft} />}
      {!hasPlan && (
        <Card tone="info">
          {confirmed ? (
            <>
              <p>{t.planIntro}</p>
              <div className="row">
                <Button kind="primary" size="large" disabled={working !== null} onClick={() => job(t.planning, '/api/changes/plan', {})} busyLabel={t.planning}>
                  {t.createPlan}
                </Button>
                <Button onClick={() => setRewrite(true)}>{t.startOver}</Button>
                <Button kind="danger" onClick={discard}>
                  {t.discard}
                </Button>
              </div>
              {progressBox}
            </>
          ) : (
            <div className="row">
              <Button kind="primary" size="large" onClick={confirm}>
                {t.confirm}
              </Button>
              <Button onClick={() => setRewrite(true)}>{t.startOver}</Button>
              <Button kind="danger" onClick={discard}>
                {t.discard}
              </Button>
            </div>
          )}
        </Card>
      )}

      {/* 3. Review the new tasks and sprints, then approve. */}
      {hasPlan && round?.taskPlan && round.sprintPlan && (
        <>
          <Card title={m().requirements.listHeading}>
            <ul>
              {round.requirements!.requirements.map((r) => (
                <li key={r.id}>
                  <span className="task-id">{r.id}</span>
                  {r.text}
                </li>
              ))}
            </ul>
          </Card>
          <PlanView taskPlan={round.taskPlan} sprintPlan={round.sprintPlan} expert={expert} />
          <Card tone="info">
            <div className="row">
              <Button kind="primary" size="large" onClick={approve}>
                {t.approve}
              </Button>
              <Button disabled={working !== null} onClick={() => job(t.planning, '/api/changes/plan', {})} busyLabel={t.planning}>
                {m().plan.recreate}
              </Button>
              <Button kind="danger" onClick={discard}>
                {t.discard}
              </Button>
            </div>
            <p className="muted" style={{ marginTop: 10, marginBottom: 0 }}>
              {m().plan.approveHint}
            </p>
            {progressBox}
          </Card>
        </>
      )}
    </div>
  );
}
