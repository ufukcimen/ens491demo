import { useEffect, useRef, useState } from 'react';
import { m } from '../../../engine/src/messages/index.ts';
import { put, runJob, type RequirementsDoc } from '../api.ts';
import type { ScreenProps } from '../App.tsx';
import { Button, Card, ErrorBox, Notice, Output, useAction } from '../ui.tsx';

const EXAMPLE = `I want a small task board that I can run on my own computer, something like a very simple Trello.

- I can have several boards. I can create a board, rename it, delete it, and see the list of my boards.
- Each board has columns such as "To do", "Doing" and "Done". I can add, rename and delete columns. A new board starts with those three.
- Each column holds cards with a title and an optional description. I can add, edit and delete cards.
- I can drag a card to another column or to another position, and it is still there when I reload the page.
- Everything is saved in a local database on my computer.
- One command installs it and one command starts it. No login. Please use JavaScript on Node.js with SQLite.
- It should have automated tests and one command that runs all checks.`;

export function RequirementsScreen({ view, refresh, go }: ScreenProps) {
  const t = m().requirements;
  const project = view.project!;
  const locked = ['approved', 'sprint_running', 'done'].includes(project.project.stage);
  const [text, setText] = useState('');
  const [file, setFile] = useState<{ name: string; content: string } | null>(null);
  const [working, setWorking] = useState(false);
  const [progress, setProgress] = useState('');
  const [draft, setDraft] = useState<RequirementsDoc | null>(project.requirements ?? project.requirementsDraft);
  const [redo, setRedo] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const action = useAction();

  useEffect(() => {
    // Another project was selected.
    setDraft(project.requirements ?? project.requirementsDraft);
  }, [project.project.id]);

  const submit = async () => {
    setWorking(true);
    setProgress('');
    await action.run(async () => {
      const result = await runJob<{ draft: RequirementsDoc }>('/api/requirements/intake', file ? { fileName: file.name, content: file.content } : { text }, setProgress);
      setDraft(result.draft);
      setRedo(false);
      await refresh();
    });
    setWorking(false);
  };

  const confirm = () =>
    action.run(async () => {
      await put('/api/requirements', { doc: draft });
      await refresh();
      go('plan');
    });


  if (!draft || redo) {
    return (
      <div className="narrow stack">
        <div className="page-head">
          <h1>{t.title}</h1>
          <p>{t.intro}</p>
        </div>
        {project.project.repo.host === 'practice' && <Notice tone="warn">{t.practiceNote}</Notice>}
        <ErrorBox error={action.error} onDismiss={() => action.setError(null)} />
        <Card>
          {file ? (
            <Notice tone="info">
              <span>{t.uploaded(file.name)}</span>
              <button className="icon-btn" onClick={() => setFile(null)} aria-label={m().common.remove}>
                ×
              </button>
            </Notice>
          ) : (
            <textarea className="tall" value={text} placeholder={t.placeholder} onChange={(e) => setText(e.target.value)} disabled={working} />
          )}
          <input
            ref={fileInput}
            type="file"
            accept=".md,.txt,.json,text/plain,text/markdown,application/json"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) setFile({ name: f.name, content: await f.text() });
              e.target.value = '';
            }}
          />
          <div className="row" style={{ marginTop: 12 }}>
            <Button kind="primary" size="large" onClick={submit} disabled={working || (!file && !text.trim())} busyLabel={t.working}>
              {t.submit}
            </Button>
            <Button kind="ghost" onClick={() => fileInput.current?.click()} disabled={working}>
              {t.upload}
            </Button>
            <Button kind="ghost" onClick={() => (setFile(null), setText(EXAMPLE))} disabled={working}>
              {t.useExample}
            </Button>
            {redo && <Button onClick={() => setRedo(false)}>{m().common.cancel}</Button>}
          </div>
          {working && (
            <>
              <p className="muted" style={{ marginTop: 10 }}>
                {t.working}
              </p>
              <Output text={progress} maxHeight={140} />
            </>
          )}
        </Card>
      </div>
    );
  }

  const confirmed = project.requirements !== null && JSON.stringify(project.requirements) === JSON.stringify(draft);
  return (
    <div className="narrow stack">
      <div className="page-head">
        <h1>{t.draftTitle}</h1>
        <p>{locked ? t.locked : t.draftIntro}</p>
      </div>
      <ErrorBox error={action.error} onDismiss={() => action.setError(null)} />
      <RequirementsEditor draft={draft} onChange={setDraft} locked={locked} />

      {!locked && (
        <div className="row">
          <Button kind="primary" size="large" onClick={confirm}>
            {t.confirm}
          </Button>
          <Button onClick={() => setRedo(true)}>{t.startOver}</Button>
          {confirmed && <span className="muted">{t.confirmed}</span>}
        </div>
      )}
      {locked && (
        <div>
          <Button kind="primary" onClick={() => go('sprint')}>
            {m().common.continue}
          </Button>
        </div>
      )}
    </div>
  );
}

/** The editable structured requirements: summary, numbered requirements, assumptions, technology. */
export function RequirementsEditor(props: { draft: RequirementsDoc; onChange: (doc: RequirementsDoc) => void; locked?: boolean }) {
  const t = m().requirements;
  const draft = props.draft;
  const update = (patch: Partial<RequirementsDoc>) => props.onChange({ ...draft, ...patch });
  const nextId = () => `R-${Math.max(0, ...draft.requirements.map((r) => Number(r.id.replace(/\D/g, '')) || 0)) + 1}`;
  return (
    <fieldset disabled={props.locked} style={{ border: 0, padding: 0, margin: 0 }} className="stack">
      <Card title={t.summary}>
        <textarea value={draft.projectSummary} onChange={(e) => update({ projectSummary: e.target.value })} />
      </Card>

      <Card title={t.listHeading}>
        <div className="stack" style={{ gap: 10 }}>
          {draft.requirements.map((r, i) => (
            <div key={i} className="row" style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}>
              <span className="task-id" style={{ paddingTop: 9, minWidth: 34 }}>
                {r.id}
              </span>
              <textarea
                style={{ minHeight: 44, flex: 1 }}
                value={r.text}
                onChange={(e) => update({ requirements: draft.requirements.map((x, n) => (n === i ? { ...x, text: e.target.value } : x)) })}
              />
              <select
                style={{ width: 150 }}
                value={r.priority}
                onChange={(e) => update({ requirements: draft.requirements.map((x, n) => (n === i ? { ...x, priority: e.target.value as 'must' } : x)) })}
              >
                {(['must', 'should', 'could'] as const).map((p) => (
                  <option key={p} value={p}>
                    {t.priority[p]}
                  </option>
                ))}
              </select>
              <button className="icon-btn" title={m().common.remove} onClick={() => update({ requirements: draft.requirements.filter((_, n) => n !== i) })}>
                ×
              </button>
            </div>
          ))}
        </div>
        <div style={{ marginTop: 10 }}>
          <Button size="small" onClick={() => update({ requirements: [...draft.requirements, { id: nextId(), text: '', priority: 'should' }] })}>
            + {t.addRequirement}
          </Button>
        </div>
      </Card>

      <Card title={t.assumptions} tone="warn">
        <p className="muted">{t.assumptionsHint}</p>
        <div className="stack" style={{ gap: 8 }}>
          {draft.assumptions.map((a, i) => (
            <div key={i} className="row" style={{ flexWrap: 'nowrap' }}>
              <input type="text" value={a} onChange={(e) => update({ assumptions: draft.assumptions.map((x, n) => (n === i ? e.target.value : x)) })} />
              <button className="icon-btn" title={m().common.remove} onClick={() => update({ assumptions: draft.assumptions.filter((_, n) => n !== i) })}>
                ×
              </button>
            </div>
          ))}
        </div>
        <div style={{ marginTop: 10 }}>
          <Button size="small" onClick={() => update({ assumptions: [...draft.assumptions, ''] })}>
            + {t.addAssumption}
          </Button>
        </div>
      </Card>

      <Card title={t.stack}>
        {draft.preferredStack?.length ? (
          <input
            type="text"
            value={draft.preferredStack.join(', ')}
            onChange={(e) => {
              const items = e.target.value.split(',').map((s) => s.trim());
              update({ preferredStack: items.filter(Boolean).length ? items : null });
            }}
            onBlur={() => update({ preferredStack: draft.preferredStack?.filter(Boolean).length ? draft.preferredStack.filter(Boolean) : null })}
          />
        ) : (
          <p className="muted">{t.stackNone}</p>
        )}
      </Card>
    </fieldset>
  );
}
