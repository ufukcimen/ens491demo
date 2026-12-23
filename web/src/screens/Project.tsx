import { useEffect, useState } from 'react';
import { m } from '../../../engine/src/messages/index.ts';
import { del, post, runJob, type DeleteProjectResult } from '../api.ts';
import type { ScreenProps } from '../App.tsx';
import { Button, Card, Choice, ErrorBox, ExternalLink, Field, Modal, Notice, Pill, useAction } from '../ui.tsx';

interface Preview {
  action: 'create' | 'connect';
  owner: string;
  repoName: string;
  visibility: 'private' | 'public';
  baseBranch: string;
  host: 'github' | 'practice';
  repoPath: string;
  steps: string[];
}

export function ProjectScreen({ view, refresh, go, expert }: ScreenProps) {
  const t = m().project;
  const practice = view.settings.practiceMode;
  // Open the "new project" form straight away when there is no project yet, or when the current
  // project is of the other kind than the one just chosen in Setup (practice vs real).
  const otherKind = view.project !== null && (view.project.project.repo.host === 'practice') !== practice;
  const [formWanted, setShowForm] = useState(view.project === null || otherKind);
  // With no project left (the last one was deleted) the form is the only thing to show.
  const showForm = formWanted || view.projects.length === 0;
  const [name, setName] = useState('');
  const [mode, setMode] = useState<'create' | 'connect'>('create');
  const [owner, setOwner] = useState('');
  const [repoName, setRepoName] = useState('');
  const [repoTouched, setRepoTouched] = useState(false);
  const [visibility, setVisibility] = useState<'private' | 'public'>('private');
  const [baseBranch, setBaseBranch] = useState('main');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [creating, setCreating] = useState(false);
  const action = useAction();
  const removal = useAction();
  const [removed, setRemoved] = useState<DeleteProjectResult | null>(null);

  // The server first looks for the repository on GitHub and deletes the project only when it is gone.
  const remove = (projectId: string) =>
    removal.run(async () => {
      setRemoved(null);
      setRemoved(await del<DeleteProjectResult>(`/api/projects/${projectId}`));
      await refresh();
    });

  useEffect(() => {
    // Suggest the signed-in account as the owner.
    post<{ ok: boolean; login: string | null }>('/api/github/validate').then(
      (r) => r.ok && r.login && setOwner((o) => o || (practice ? 'me' : r.login!)),
      () => undefined,
    );
  }, [practice]);

  const slug = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  const input = { name, repo: `${owner.trim()}/${(repoTouched ? repoName : slug(name)).trim()}`, create: mode === 'create', visibility, baseBranch: mode === 'create' || baseBranch !== 'main' ? baseBranch : undefined };

  const review = () => action.run(async () => setPreview(await post<Preview>('/api/projects/preview', input)));
  const create = async () => {
    setCreating(true);
    const ok = await action.run(async () => {
      await runJob('/api/projects', { input, confirmed: true });
      await refresh();
    });
    setCreating(false);
    setPreview(null);
    if (ok) go('requirements');
  };

  return (
    <div className="narrow stack">
      <div className="page-head">
        <h1>{t.title}</h1>
        <p>{t.intro}</p>
      </div>

      <ErrorBox error={removal.error} onDismiss={() => removal.setError(null)} />
      {removed && (
        <div className={`notice notice-${removed.deleted ? 'ok' : 'warn'}`} role="status">
          <div className="notice-body">
            <strong>{removed.deleted ? t.deletedTitle(removed.name) : t.deleteBlockedTitle(removed.name)}</strong>
            {removed.deleted ? (
              <>
                <div>{removed.host === 'practice' ? t.deletedPractice : t.deletedNotFound(removed.repo)}</div>
                {removed.keptFolder && (
                  <div className="muted">
                    {t.deletedKeptFolder} <span className="mono" style={{ overflowWrap: 'anywhere' }}>{removed.keptFolder}</span>
                  </div>
                )}
              </>
            ) : (
              <>
                <div>{t.deleteBlocked(removed.repo)}</div>
                <div>
                  <ExternalLink href={removed.repoUrl}>{t.deleteBlockedLink(removed.repo)}</ExternalLink>
                </div>
              </>
            )}
          </div>
          <button className="icon-btn" onClick={() => setRemoved(null)} aria-label={m().common.close}>
            ×
          </button>
        </div>
      )}

      {view.projects.length > 0 && (
        <Card title={t.existing} actions={!showForm && <Button onClick={() => setShowForm(true)}>{t.newProject}</Button>}>
          <table className="table">
            <tbody>
              {view.projects.map((p) => (
                <tr key={p.id}>
                  <td>
                    <strong>{p.name}</strong>
                    <div className="muted mono">{p.repo}</div>
                    {p.runningUrl && (
                      <div>
                        {m().sprint.openRunning('')} <ExternalLink href={p.runningUrl}>{p.runningUrl}</ExternalLink>{' '}
                        <Button size="small" onClick={() => action.run(async () => void (await post('/api/project/app/stop', { projectId: p.id }), await refresh()))}>
                          {m().sprint.stopProject}
                        </Button>
                      </div>
                    )}
                  </td>
                  <td>
                    <Pill tone="info">{m().stage[p.stage]}</Pill>
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    {p.id === view.activeProjectId ? (
                      <Pill tone="ok">{t.active}</Pill>
                    ) : (
                      <Button size="small" onClick={() => action.run(async () => void (await post(`/api/projects/${p.id}/activate`), await refresh()))}>
                        {t.switchTo}
                      </Button>
                    )}
                  </td>
                  <td style={{ textAlign: 'right', width: 1, whiteSpace: 'nowrap' }}>
                    <Button kind="danger" size="small" title={t.deleteHint} busyLabel={t.deleteChecking} onClick={() => remove(p.id)}>
                      {t.deleteProject}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {view.project && (
            <p className="muted" style={{ marginTop: 8 }}>
              {t.folder}: <span className="mono">{view.project.project.repoPath}</span>
            </p>
          )}
          {view.project && !showForm && (
            <div style={{ marginTop: 10 }}>
              <Button kind="primary" onClick={() => go('requirements')}>
                {m().common.continue}
              </Button>
            </div>
          )}
        </Card>
      )}

      {showForm && (
        <Card>
          {practice && <Notice tone="warn">{t.practiceNote}</Notice>}
          <ErrorBox error={action.error} onDismiss={() => action.setError(null)} />
          <Field label={t.name}>
            <input type="text" value={name} placeholder={t.namePlaceholder} onChange={(e) => setName(e.target.value)} autoFocus />
          </Field>
          <p className="field-label">{t.repoChoice}</p>
          <Choice
            name="repo-mode"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'create', label: t.createNew, hint: t.createNewHint },
              { value: 'connect', label: t.useExisting, hint: t.useExistingHint },
            ]}
          />
          <div className="grid-2" style={{ marginTop: 14 }}>
            <Field label={t.owner}>
              <input type="text" value={owner} onChange={(e) => setOwner(e.target.value)} />
            </Field>
            <Field label={t.repoName}>
              <input
                type="text"
                value={repoTouched ? repoName : slug(name)}
                onChange={(e) => {
                  setRepoTouched(true);
                  setRepoName(e.target.value);
                }}
              />
            </Field>
          </div>
          {mode === 'create' && (
            <>
              <p className="field-label">{t.visibility}</p>
              <Choice
                name="visibility"
                value={visibility}
                onChange={setVisibility}
                options={[
                  { value: 'private', label: t.private },
                  { value: 'public', label: t.public },
                ]}
              />
            </>
          )}
          {(expert || mode === 'connect') && (
            <div style={{ marginTop: 14 }}>
              <Field label={t.baseBranch} hint={t.baseBranchHint}>
                <input type="text" value={baseBranch} onChange={(e) => setBaseBranch(e.target.value)} />
              </Field>
            </div>
          )}
          <div className="row" style={{ marginTop: 14 }}>
            <Button kind="primary" size="large" disabled={!name.trim() || !owner.trim()} onClick={review}>
              {mode === 'create' ? t.review : t.connect}
            </Button>
            {view.project && <Button onClick={() => setShowForm(false)}>{m().common.cancel}</Button>}
          </div>
        </Card>
      )}

      {preview && (
        <Modal
          title={preview.action === 'create' ? t.confirmTitle : t.connect}
          onClose={() => !creating && setPreview(null)}
          footer={
            <>
              <Button onClick={() => setPreview(null)} disabled={creating}>
                {m().common.cancel}
              </Button>
              <Button kind="primary" onClick={create} disabled={creating} busyLabel={t.creating}>
                {preview.action === 'create' ? t.confirmCreate : t.connect}
              </Button>
            </>
          }
        >
          {preview.action === 'create' && (
            <dl className="kv" style={{ marginBottom: 12 }}>
              <dt>{t.confirmOwner}</dt>
              <dd>
                <strong>{preview.owner}</strong>
              </dd>
              <dt>{t.confirmName}</dt>
              <dd>
                <strong>{preview.repoName}</strong>
              </dd>
              <dt>{t.confirmVisibility}</dt>
              <dd>
                <strong>{preview.visibility === 'private' ? t.private : t.public}</strong>
              </dd>
            </dl>
          )}
          <p>{t.confirmIntro}</p>
          <ul>{preview.steps.map((s, i) => <li key={i}>{s}</li>)}</ul>
          {creating && <p className="muted">{t.creating}</p>}
        </Modal>
      )}
    </div>
  );
}
