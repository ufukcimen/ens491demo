import { useState } from 'react';
import { m } from '../../../engine/src/messages/index.ts';
import { post, put, runJob, type RawSprintPlan, type RawTaskPlan } from '../api.ts';
import type { ScreenProps } from '../App.tsx';
import { Button, Card, ErrorBox, Field, Modal, Notice, Output, Segmented, useAction } from '../ui.tsx';

type RawTask = RawTaskPlan['tasks'][number];

export function PlanScreen({ view, refresh, go, expert }: ScreenProps) {
  const t = m().plan;
  const project = view.project!;
  const { taskPlan, sprintPlan } = project;
  const approved = ['approved', 'sprint_running', 'done'].includes(project.project.stage);
  const [working, setWorking] = useState<string | null>(null);
  const [progress, setProgress] = useState('');
  const [editing, setEditing] = useState<RawTask | null>(null);
  const [editMode, setEditMode] = useState<'form' | 'json'>('form');
  const [saved, setSaved] = useState(false);
  const action = useAction();

  const generate = async (steps: string[]) => {
    setWorking(steps.includes('tasks') ? t.creatingTasks : t.creatingSprints);
    setProgress('');
    await action.run(async () => {
      await runJob('/api/plan/generate', { steps }, (out) => {
        setProgress(out);
        if (out.includes('Planning sprints')) setWorking(t.creatingSprints);
      });
    });
    await refresh();
    setWorking(null);
  };

  const approve = () =>
    action.run(async () => {
      await post('/api/plan/approve');
      await refresh();
      go('sprint');
    });

  const saveEdits = async (nextTasks: RawTaskPlan, nextSprints: RawSprintPlan) => {
    setSaved(false);
    const ok = await action.run(async () => {
      await put('/api/plan', { taskPlan: nextTasks, sprintPlan: nextSprints });
      await refresh();
    });
    if (ok) {
      setSaved(true);
      setEditing(null);
    }
    return ok;
  };

  if (!taskPlan || !sprintPlan) {
    return (
      <div className="narrow stack">
        <div className="page-head">
          <h1>{t.title}</h1>
          <p>{t.introCreate}</p>
        </div>
        <ErrorBox error={action.error} onDismiss={() => action.setError(null)} />
        <Card>
          <div className="row">
            {!taskPlan ? (
              <Button kind="primary" size="large" disabled={working !== null} onClick={() => generate(['tasks', 'sprints'])} busyLabel={working ?? undefined}>
                {t.create}
              </Button>
            ) : (
              <Button kind="primary" size="large" disabled={working !== null} onClick={() => generate(['sprints'])} busyLabel={working ?? undefined}>
                {t.createSprints}
              </Button>
            )}
            {expert && !taskPlan && (
              <Button disabled={working !== null} onClick={() => generate(['tasks'])}>
                {t.createTasks}
              </Button>
            )}
          </div>
          {working && (
            <>
              <p className="muted" style={{ marginTop: 10 }}>
                {working}
              </p>
              <Output text={progress} maxHeight={160} />
            </>
          )}
          {taskPlan && !sprintPlan && <Notice tone="info">{t.tasks(taskPlan.tasks.length)}</Notice>}
        </Card>
      </div>
    );
  }

  const canEdit = expert && !approved;

  return (
    <div className="stack">
      <div className="page-head">
        <h1>{t.title}</h1>
        <p>{approved ? t.locked : t.introReview}</p>
      </div>
      <ErrorBox error={action.error} onDismiss={() => action.setError(null)} />
      {view.planIssues.length > 0 && (
        <Notice tone="bad">
          <div>
            <strong>{t.invalid}</strong>
            <ul>{view.planIssues.map((i, n) => <li key={n}>{i.message}</li>)}</ul>
          </div>
        </Notice>
      )}
      {saved && <Notice tone="ok">{t.editSaved}</Notice>}

      {canEdit && (
        <div className="row-between">
          <Segmented
            value={editMode}
            onChange={setEditMode}
            options={[
              { value: 'form', label: t.editForm },
              { value: 'json', label: t.editJson },
            ]}
          />
          <Button onClick={() => generate(['tasks', 'sprints'])} disabled={working !== null} busyLabel={working ?? undefined}>
            {t.recreate}
          </Button>
        </div>
      )}

      {canEdit && editMode === 'json' ? (
        <JsonEditor taskPlan={taskPlan} sprintPlan={sprintPlan} onSave={saveEdits} />
      ) : (
        <PlanView taskPlan={taskPlan} sprintPlan={sprintPlan} expert={expert} onEdit={canEdit ? (task) => (setSaved(false), setEditing(task)) : undefined} />
      )}

      <Card title={t.verification}>
        <p>{t.verificationHint(project.project.verificationCommand ?? taskPlan.verificationCommand)}</p>
      </Card>

      {approved ? (
        <div className="row">
          <Notice tone="ok">{t.approved}</Notice>
          <Button kind="primary" onClick={() => go('sprint')}>
            {t.goToSprint}
          </Button>
        </div>
      ) : (
        <Card tone="info">
          <div className="row">
            <Button kind="primary" size="large" onClick={approve} disabled={view.planIssues.length > 0}>
              {t.approve}
            </Button>
            <span className="muted">{t.approveHint}</span>
          </div>
        </Card>
      )}

      {editing && <TaskEditor task={editing} taskPlan={taskPlan} sprintPlan={sprintPlan} error={action.error} onClose={() => (setEditing(null), action.setError(null))} onSave={saveEdits} />}
    </div>
  );
}

function TaskEditor(props: { task: RawTask; taskPlan: RawTaskPlan; sprintPlan: RawSprintPlan; error: unknown; onClose: () => void; onSave: (t: RawTaskPlan, s: RawSprintPlan) => Promise<boolean> }) {
  const t = m().plan;
  const { sprintPlan } = props;
  const currentSprint = sprintPlan.sprints.find((s) => s.taskIds.includes(props.task.id))!;
  const currentWave = currentSprint.waves.findIndex((w) => w.includes(props.task.id));
  const [title, setTitle] = useState(props.task.title);
  const [description, setDescription] = useState(props.task.description);
  const [criteria, setCriteria] = useState(props.task.acceptanceCriteria);
  const [deps, setDeps] = useState(props.task.dependencies.join(', '));
  const [sprintId, setSprintId] = useState(currentSprint.id);
  const [wave, setWave] = useState<number | 'new'>(currentWave);
  const targetSprint = sprintPlan.sprints.find((s) => s.id === sprintId)!;

  const save = () => {
    const id = props.task.id;
    const nextTasks: RawTaskPlan = {
      ...props.taskPlan,
      tasks: props.taskPlan.tasks.map((x) =>
        x.id === id
          ? {
              ...x,
              title,
              description,
              acceptanceCriteria: criteria,
              dependencies: deps
                .split(',')
                .map((d) => d.trim())
                .filter(Boolean),
            }
          : x,
      ),
    };
    let nextSprints = sprintPlan;
    if (sprintId !== currentSprint.id || wave !== currentWave) {
      nextSprints = {
        ...sprintPlan,
        sprints: sprintPlan.sprints.map((s) => {
          let taskIds = s.taskIds.filter((x) => x !== id);
          let waves = s.waves.map((w) => w.filter((x) => x !== id));
          if (s.id === sprintId) {
            taskIds = [...taskIds, id];
            if (wave === 'new' || wave >= waves.length) waves = [...waves, [id]];
            else waves = waves.map((w, i) => (i === wave ? [...w, id] : w));
          }
          return { ...s, taskIds, waves: waves.filter((w) => w.length > 0) };
        }),
      };
    }
    return props.onSave(nextTasks, nextSprints).then(() => undefined);
  };

  return (
    <Modal
      title={`${t.editTask} ${props.task.id}`}
      onClose={props.onClose}
      wide
      footer={
        <>
          <Button onClick={props.onClose}>{m().common.cancel}</Button>
          <Button kind="primary" onClick={save}>
            {t.saveEdits}
          </Button>
        </>
      }
    >
      {props.error ? (
        <>
          <strong>{t.editRejected}</strong>
          <ErrorBox error={props.error} />
        </>
      ) : null}
      <Field label={t.taskTitle}>
        <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <Field label={t.taskDescription}>
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <p className="field-label">{t.criteria}</p>
      <div className="stack" style={{ gap: 8 }}>
        {criteria.map((c, i) => (
          <div key={i} className="row" style={{ flexWrap: 'nowrap' }}>
            <input type="text" value={c.text} onChange={(e) => setCriteria(criteria.map((x, n) => (n === i ? { ...x, text: e.target.value } : x)))} />
            <select style={{ width: 200 }} value={c.verifiedBy} onChange={(e) => setCriteria(criteria.map((x, n) => (n === i ? { ...x, verifiedBy: e.target.value as 'test' } : x)))}>
              <option value="test">{t.checkedBy.test}</option>
              <option value="human">{t.checkedBy.human}</option>
            </select>
            <button className="icon-btn" onClick={() => setCriteria(criteria.filter((_, n) => n !== i))} title={m().common.remove}>
              ×
            </button>
          </div>
        ))}
      </div>
      <div style={{ margin: '8px 0 14px' }}>
        <Button size="small" onClick={() => setCriteria([...criteria, { text: '', verifiedBy: 'test' }])}>
          + {m().common.add}
        </Button>
      </div>
      <Field label={t.dependencies}>
        <input type="text" className="mono" value={deps} onChange={(e) => setDeps(e.target.value)} />
      </Field>
      <div className="grid-2">
        <Field label={t.sprintOf}>
          <select
            value={sprintId}
            onChange={(e) => {
              setSprintId(e.target.value);
              setWave('new');
            }}
          >
            {sprintPlan.sprints.map((s) => (
              <option key={s.id} value={s.id}>
                {t.sprint(s.id)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t.waveOf}>
          <select value={String(wave)} onChange={(e) => setWave(e.target.value === 'new' ? 'new' : Number(e.target.value))}>
            {targetSprint.waves.map((_, i) => (
              <option key={i} value={i}>
                {t.wave(i + 1)}
              </option>
            ))}
            <option value="new">{t.newWave}</option>
          </select>
        </Field>
      </div>
    </Modal>
  );
}

function JsonEditor(props: { taskPlan: RawTaskPlan; sprintPlan: RawSprintPlan; onSave: (t: RawTaskPlan, s: RawSprintPlan) => Promise<boolean> }) {
  const t = m().plan;
  const [tasks, setTasks] = useState(() => JSON.stringify(props.taskPlan, null, 2));
  const [sprints, setSprints] = useState(() => JSON.stringify(props.sprintPlan, null, 2));
  const [parseError, setParseError] = useState<string | null>(null);
  const save = async () => {
    setParseError(null);
    let a: RawTaskPlan;
    let b: RawSprintPlan;
    try {
      a = JSON.parse(tasks);
      b = JSON.parse(sprints);
    } catch (e) {
      setParseError(e instanceof Error ? e.message : String(e));
      return;
    }
    await props.onSave(a, b);
  };
  return (
    <Card>
      {parseError && <Notice tone="bad">{parseError}</Notice>}
      <div className="grid-2">
        <Field label="task-plan.json">
          <textarea className="code" spellCheck={false} value={tasks} onChange={(e) => setTasks(e.target.value)} />
        </Field>
        <Field label="sprint-plan.json">
          <textarea className="code" spellCheck={false} value={sprints} onChange={(e) => setSprints(e.target.value)} />
        </Field>
      </div>
      <Button kind="primary" onClick={save}>
        {t.saveEdits}
      </Button>
    </Card>
  );
}

/** Sprints, their steps and tasks, read-only (with an optional Edit button per task). */
export function PlanView(props: { taskPlan: RawTaskPlan; sprintPlan: RawSprintPlan; expert: boolean; onEdit?: (task: RawTask) => void }) {
  const t = m().plan;
  const taskById = new Map(props.taskPlan.tasks.map((x) => [x.id, x]));
  return (
    <>
      {props.sprintPlan.sprints.map((sprint) => (
        <div key={sprint.id} className="sprint-block">
          <div className="sprint-head">
            <div className="row-between">
              <h2>{t.sprint(sprint.id)}</h2>
              <span className="muted">{t.tasks(sprint.taskIds.length)}</span>
            </div>
            <p style={{ margin: '4px 0 0' }}>{sprint.goal}</p>
          </div>
          {sprint.waves.map((wave, w) => (
            <div key={w} className="wave">
              <div className="wave-label" title={t.waveHint}>
                {t.wave(w + 1)} {wave.length > 1 && <span className="tag">{t.waveHint}</span>}
              </div>
              <div className="task-list">
                {wave.map((id) => {
                  const task = taskById.get(id);
                  if (!task) return null;
                  return (
                    <div key={id} className="task-card">
                      <div className="row-between">
                        <h4>
                          <span className="task-id">{task.id}</span>
                          {task.title}
                        </h4>
                        {props.onEdit && (
                          <Button size="small" kind="ghost" onClick={() => props.onEdit!(task)}>
                            {m().common.edit}
                          </Button>
                        )}
                      </div>
                      <p className="muted" style={{ fontSize: 14 }}>
                        {task.description}
                      </p>
                      <div className="section-title">{t.criteria}</div>
                      <ul className="criteria">
                        {task.acceptanceCriteria.map((c, i) => (
                          <li key={i} className={c.verifiedBy === 'test' ? 'is-auto' : 'is-human'}>
                            {c.text}
                            <span className="tag">{t.checkedBy[c.verifiedBy]}</span>
                          </li>
                        ))}
                      </ul>
                      <p className="muted" style={{ fontSize: 13, marginTop: 8, marginBottom: 0 }}>
                        {t.dependsOn}: {task.dependencies.length ? task.dependencies.join(', ') : t.nothing}
                      </p>
                      {props.expert && (
                        <p className="muted mono" style={{ fontSize: 12, margin: '4px 0 0' }}>
                          {t.requirements}: {task.requirementIds.join(', ') || '–'} · {t.files}: {[...task.filesToCreate, ...task.filesToModify.map((f) => `${f}*`)].join(', ')}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      ))}
    </>
  );
}
