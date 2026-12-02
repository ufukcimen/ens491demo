import { useEffect, useState } from 'react';
import { m } from '../../../engine/src/messages/index.ts';
import { get, put, type CostEstimate, type DoctorReport, type Settings } from '../api.ts';
import type { ScreenProps } from '../App.tsx';
import { Button, Card, ErrorBox, ExternalLink, Field, Notice, Pill, useAction } from '../ui.tsx';

type Tool = 'claude' | 'codex';
const ROLES = ['requirements', 'decomposition', 'sprintPlanning', 'coding'] as const;

export function SettingsScreen({ view, refresh, go }: ScreenProps) {
  const t = m().settings;
  const s = view.settings;
  const action = useAction();
  const [savedAt, setSavedAt] = useState(0);
  const [estimate, setEstimate] = useState<CostEstimate | null>(null);
  const [doctor, setDoctor] = useState<DoctorReport | null>(null);
  const checkTools = () => get<DoctorReport>('/api/doctor').then(setDoctor, () => undefined);
  useEffect(() => {
    void checkTools();
  }, [s.practiceMode, s.codingTool, s.billing.claude, s.billing.codex]);
  const project = view.project?.project ?? null;
  const [baseBranch, setBaseBranch] = useState(project?.baseBranch ?? '');
  const [verification, setVerification] = useState(project?.verificationCommand ?? '');
  const [allowed, setAllowed] = useState((project?.alwaysAllowedFiles ?? []).join(', '));
  const [startCommand, setStartCommand] = useState(project?.startCommand ?? '');

  useEffect(() => {
    get<CostEstimate>('/api/estimate').then(setEstimate, () => undefined);
  }, [s.codingTool, s.models[s.codingTool].coding, s.billing[s.codingTool], s.budgetUsdPerTask]);

  const save = (patch: object) =>
    action.run(async () => {
      await put('/api/settings', patch);
      await refresh();
      setSavedAt(Date.now());
    });
  const num = (key: keyof Settings, nullable = false) => (
    <NumberInput
      value={s[key] as number | null}
      nullable={nullable}
      onCommit={(v) => save({ [key]: v })}
    />
  );
  const tools: Tool[] = ['claude', 'codex'];

  return (
    <div className="narrow stack">
      <div className="page-head">
        <h1>{t.title}</h1>
      </div>
      <ErrorBox error={action.error} onDismiss={() => action.setError(null)} />
      {Date.now() - savedAt < 3000 && <Notice tone="ok">{t.saved}</Notice>}

      <Card title={t.sections.general}>
        <div className="grid-2">
          <Field label={t.uiMode} hint={s.uiMode === 'guided' ? m().mode.guidedHint : m().mode.expertHint}>
            <select value={s.uiMode} onChange={(e) => save({ uiMode: e.target.value })}>
              <option value="guided">{m().mode.guided}</option>
              <option value="expert">{m().mode.expert}</option>
            </select>
          </Field>
          <Field label={t.practiceMode} hint={m().app.practiceBadgeHint}>
            <select value={String(s.practiceMode)} onChange={(e) => save({ practiceMode: e.target.value === 'true' })}>
              <option value="false">{m().common.no}</option>
              <option value="true">{m().common.yes}</option>
            </select>
          </Field>
        </div>
        <Field label={t.workspaceDir}>
          <TextInput value={s.workspaceDir} onCommit={(v) => save({ workspaceDir: v })} />
        </Field>
        <label className="row">
          <input type="checkbox" checked={s.aiSummaries} onChange={(e) => save({ aiSummaries: e.target.checked })} /> {t.aiSummaries}
        </label>
        <p className="muted" style={{ marginTop: 10, marginBottom: 0 }}>
          {t.neverAutoMerge}
        </p>
      </Card>

      <Card
        title={t.sections.tool}
        actions={
          <Button size="small" onClick={() => go('setup')}>
            {m().nav.setup}
          </Button>
        }
      >
        <div className="grid-2">
          <Field label={t.codingTool}>
            <select value={s.codingTool} onChange={(e) => save({ codingTool: e.target.value })}>
              {tools.map((id) => (
                <option key={id} value={id}>
                  {view.config.tools[id].displayName}
                </option>
              ))}
            </select>
          </Field>
          {tools.map((id) => (
            <Field key={id} label={t.billing(view.config.tools[id].displayName)}>
              <select value={s.billing[id]} onChange={(e) => save({ billing: { [id]: e.target.value } })}>
                <option value="subscription">{t.billingOptions.subscription}</option>
                <option value="api">{t.billingOptions.api}</option>
              </select>
            </Field>
          ))}
        </div>
        <Notice tone="info">{m().setup.billingActive(view.config.tools[s.codingTool].displayName, t.billingOptions[s.billing[s.codingTool]])}</Notice>
        {estimate && (
          <p className="muted">
            {m().setup.apiGuide.perTask}: ${estimate.perTaskUsd[0]} – ${estimate.perTaskUsd[1]} · {m().setup.apiGuide.perSprint}: ${estimate.perSprintUsd[0]} – ${estimate.perSprintUsd[1]} ({m().common.estimate}
            {estimate.billingMode === 'subscription' ? ', API-equivalent' : ''}).{' '}
            {estimate.basis === 'recorded_usage' ? m().setup.apiGuide.basisRecorded(estimate.recordedTasks, estimate.lastChecked) : m().setup.apiGuide.basisTypical(estimate.lastChecked)}{' '}
            <ExternalLink href={estimate.pricingUrl}>{m().setup.apiGuide.pricingLink}</ExternalLink>
          </p>
        )}
      </Card>

      <Card title={t.sections.models}>
        <table className="table">
          <thead>
            <tr>
              <th />
              {tools.map((id) => (
                <th key={id}>
                  {view.config.tools[id].displayName} {id === s.codingTool && <Pill tone="info">{m().setup.selected}</Pill>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ROLES.map((role) => (
              <tr key={role}>
                <td>{t.modelRole[role]}</td>
                {tools.map((id) => (
                  <td key={id}>
                    <select value={s.models[id][role]} onChange={(e) => save({ models: { [id]: { [role]: e.target.value } } })}>
                      {view.config.models[id].models.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.label}
                        </option>
                      ))}
                    </select>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted" style={{ marginTop: 8, marginBottom: 0 }}>
          {t.modelsNote(view.config.models.lastChecked)}
        </p>
      </Card>

      <Card title={t.sections.limits}>
        <div className="grid-2">
          <Field label={t.concurrency}>{num('concurrency')}</Field>
          <Field label={t.retryLimit}>{num('retryLimit')}</Field>
          <Field label={t.timeoutMinutes}>{num('timeoutMinutes')}</Field>
          <Field label={t.planningTimeoutMinutes}>{num('planningTimeoutMinutes')}</Field>
          <Field label={t.maxTurns}>{num('maxTurns')}</Field>
          <Field label={t.repairAttempts}>{num('repairAttempts')}</Field>
          <Field label={t.budgetUsdPerTask}>{num('budgetUsdPerTask', true)}</Field>
          <Field label={t.tokenBudgetPerTask}>{num('tokenBudgetPerTask', true)}</Field>
        </div>
      </Card>

      <Card title={t.sections.project}>
        {project ? (
          <>
            <p className="muted">
              {project.name} · <span className="mono">{project.repo.owner}/{project.repo.name}</span> · {m().stage[project.stage]}
            </p>
            <div className="grid-2">
              <Field label={t.baseBranch}>
                <input type="text" value={baseBranch} onChange={(e) => setBaseBranch(e.target.value)} />
              </Field>
              <Field label={t.verificationCommand} hint={view.project?.taskPlan ? t.verificationFromPlan(view.project.taskPlan.verificationCommand) : undefined}>
                <input type="text" className="mono" value={verification} onChange={(e) => setVerification(e.target.value)} />
              </Field>
            </div>
            <Field label={t.alwaysAllowed}>
              <input type="text" className="mono" value={allowed} onChange={(e) => setAllowed(e.target.value)} />
            </Field>
            <Field label={t.startCommand}>
              <input type="text" className="mono" value={startCommand} onChange={(e) => setStartCommand(e.target.value)} />
            </Field>
            <Button
              onClick={() =>
                action.run(async () => {
                  await put('/api/project-settings', { baseBranch, verificationCommand: verification.trim() || null, startCommand: startCommand.trim() || null, alwaysAllowedFiles: allowed.split(',').map((x) => x.trim()).filter(Boolean) });
                  await refresh();
                  setSavedAt(Date.now());
                })
              }
            >
              {m().common.save}
            </Button>
          </>
        ) : (
          <p className="muted">{t.noProject}</p>
        )}
      </Card>

      <Card
        title={t.sections.tools}
        actions={
          <div className="row">
            <Button size="small" onClick={checkTools}>
              {m().common.checkAgain}
            </Button>
            <Button size="small" onClick={() => go('setup')}>
              {t.openSetup}
            </Button>
          </div>
        }
      >
        {doctor ? (
          <table className="table status-table">
            <tbody>
              {doctor.tools.map((tool) => (
                <tr key={tool.id}>
                  <td>{tool.displayName}</td>
                  <td>
                    <Pill tone={tool.state === 'ready' ? 'ok' : tool.state === 'not_logged_in' ? 'warn' : 'bad'}>{m().setup.state[tool.state]}</Pill>
                  </td>
                  <td>
                    {tool.detail}
                    {tool.version && <div className="muted mono">{tool.version}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">{m().common.working}</p>
        )}
        <p className="muted" style={{ marginTop: 8, marginBottom: 0 }}>
          {t.toolsHint}
        </p>
      </Card>

      <Card
        title={t.sections.secrets}
        actions={
          <Button size="small" onClick={() => go('setup')}>
            {m().common.edit}
          </Button>
        }
      >
        <table className="table">
          <tbody>
            {(Object.keys(t.secretNames) as (keyof typeof t.secretNames)[]).map((name) => (
              <tr key={name}>
                <td>{t.secretNames[name]}</td>
                <td>{view.secrets[name] ? <Pill tone="ok">{t.secretStored}</Pill> : <Pill tone="muted">{t.secretMissing}</Pill>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted" style={{ marginTop: 8, marginBottom: 0 }}>
          {t.secretWhere(view.secretStore)}
        </p>
      </Card>
    </div>
  );
}

function NumberInput(props: { value: number | null; nullable: boolean; onCommit: (v: number | null) => void }) {
  const [text, setText] = useState(props.value === null ? '' : String(props.value));
  useEffect(() => setText(props.value === null ? '' : String(props.value)), [props.value]);
  const commit = () => {
    const v = text.trim() === '' ? null : Number(text);
    if (v === null && !props.nullable) return setText(String(props.value));
    if (v !== null && Number.isNaN(v)) return setText(props.value === null ? '' : String(props.value));
    if (v !== props.value) props.onCommit(v);
  };
  return <input type="number" value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />;
}

function TextInput(props: { value: string; onCommit: (v: string) => void }) {
  const [text, setText] = useState(props.value);
  useEffect(() => setText(props.value), [props.value]);
  const commit = () => text.trim() && text !== props.value && props.onCommit(text.trim());
  return <input type="text" className="mono" value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />;
}
