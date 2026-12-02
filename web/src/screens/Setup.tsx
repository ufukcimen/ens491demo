import { useEffect, useState } from 'react';
import { m } from '../../../engine/src/messages/index.ts';
import { del, get, post, put, runJob, type AppView, type CostEstimate, type DoctorReport, type ToolStatus } from '../api.ts';
import type { ScreenProps } from '../App.tsx';
import { Button, Card, Choice, ErrorBox, ExternalLink, Field, Modal, Notice, Output, Pill, useAction } from '../ui.tsx';

type ToolId = 'claude' | 'codex';

interface InstallPlan {
  tool: string;
  displayName: string;
  command: string | null;
  docsUrl: string;
  lastChecked: string;
  manualSteps: string[];
}

const stateTone = { ready: 'ok', not_logged_in: 'warn', not_installed: 'bad' } as const;

export function SetupScreen({ view, refresh, go, expert }: ScreenProps) {
  const t = m().setup;
  const [doctor, setDoctor] = useState<DoctorReport | null>(null);
  const [checking, setChecking] = useState(false);
  const action = useAction();
  const settings = view.settings;
  const tool = settings.codingTool;
  const practice = settings.practiceMode;

  const check = async () => {
    setChecking(true);
    try {
      setDoctor(await get<DoctorReport>('/api/doctor'));
    } catch (e) {
      action.setError(e);
    } finally {
      setChecking(false);
    }
  };
  useEffect(() => {
    void check();
    // Re-check whenever a choice that affects readiness changes.
  }, [practice, tool, settings.billing.claude, settings.billing.codex]);

  const save = (patch: object) => action.run(async () => void (await put('/api/settings', patch), await refresh()));
  const status = (id: ToolStatus['id']) => doctor?.tools.find((x) => x.id === id) ?? null;

  return (
    <div className="narrow stack">
      <div className="page-head">
        <h1>{t.title}</h1>
        <p>{t.intro}</p>
      </div>
      <ErrorBox error={action.error} onDismiss={() => action.setError(null)} />

      <Card title={t.step1}>
        <Choice
          name="practice"
          value={practice ? 'practice' : 'real'}
          onChange={(v) => save({ practiceMode: v === 'practice' })}
          options={[
            { value: 'practice', label: t.practiceOn, hint: t.practiceOnHint },
            { value: 'real', label: t.practiceOff, hint: t.practiceOffHint },
          ]}
        />
        {view.project && (view.project.project.repo.host === 'practice') !== practice && (
          <Notice tone="warn">{t.appliesToNew(view.project.project.name, view.project.project.repo.host)}</Notice>
        )}
      </Card>

      {!practice && (
        <>
          <Card title={t.step2}>
            <p className="muted">{t.toolHint}</p>
            <div className="grid-2">
              {(['claude', 'codex'] as ToolId[]).map((id) => {
                const s = status(id);
                return (
                  <label key={id} className={`choice-item ${tool === id ? 'is-selected' : ''}`}>
                    <input type="radio" name="tool" checked={tool === id} onChange={() => save({ codingTool: id })} />
                    <span>
                      <strong>{view.config.tools[id].displayName}</strong>
                      <small>
                        {s ? <Pill tone={stateTone[s.state]}>{t.state[s.state]}</Pill> : m().common.working} {s?.version ?? ''}
                      </small>
                    </span>
                  </label>
                );
              })}
            </div>
          </Card>

          <Card title={t.step3}>
            <Choice
              name="billing"
              value={settings.billing[tool]}
              onChange={(v) => save({ billing: { [tool]: v } })}
              options={[
                { value: 'subscription', label: t.billingSubscription, hint: t.billingSubscriptionHint },
                { value: 'api', label: t.billingApi, hint: t.billingApiHint },
              ]}
            />
            <Notice tone="info">{t.billingActive(view.config.tools[tool].displayName, m().settings.billingOptions[settings.billing[tool]])}</Notice>
            {settings.billing[tool] === 'subscription' ? (
              <SubscriptionGuide view={view} tool={tool} status={status(tool)} onChanged={check} />
            ) : (
              <ApiKeyGuide view={view} tool={tool} onChanged={async () => void (await refresh(), await check())} />
            )}
          </Card>
        </>
      )}

      <Card
        title={practice ? t.statusHeading : t.step4}
        actions={
          <Button size="small" onClick={check} disabled={checking}>
            {checking ? m().common.working : m().common.checkAgain}
          </Button>
        }
      >
        <ToolTable view={view} doctor={doctor} onChanged={check} practice={practice} />
        <p className="muted" style={{ marginTop: 10 }}>
          {t.commandsChecked(view.config.toolsLastChecked)}
        </p>
      </Card>

      {!practice && (
        <Card title={t.step5}>
          <GitHubAccess view={view} github={status('github')} onChanged={async () => void (await refresh(), await check())} />
        </Card>
      )}

      <Card tone={doctor?.ready ? 'ok' : 'warn'}>
        {doctor?.ready ? (
          <p className="next-step">{t.allReady}</p>
        ) : (
          <>
            <strong>{t.notReady}</strong>
            <ul>{doctor?.problems.map((p, i) => <li key={i}>{p}</li>)}</ul>
          </>
        )}
        <div className="row" style={{ marginTop: 8 }}>
          <Button
            kind="primary"
            size="large"
            disabled={!doctor?.ready && !expert}
            onClick={async () => {
              await save({ setupComplete: true });
              // Always the Project screen: there the user picks an existing project or creates a new one.
              go('project');
            }}
          >
            {t.finish}
          </Button>
          <span className="muted">{t.secretsNote}</span>
        </div>
      </Card>
    </div>
  );
}

function SubscriptionGuide({ view, tool, status, onChanged }: { view: AppView; tool: ToolId; status: ToolStatus | null; onChanged: () => Promise<void> }) {
  const g = m().setup.subscriptionGuide;
  const sub = view.config.pricing.subscriptions[tool];
  const name = view.config.tools[tool].displayName;
  const [output, setOutput] = useState('');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const login = async () => {
    setRunning(true);
    setResult(null);
    try {
      setResult(await runJob(`/api/tools/${tool}/login`, {}, setOutput));
    } catch (e) {
      setResult({ ok: false, message: e instanceof Error ? e.message : String(e) });
    } finally {
      setRunning(false);
      await onChanged();
    }
  };
  return (
    <div style={{ marginTop: 10 }}>
      <h4>{g.heading(name)}</h4>
      <p className="section-title">{g.plans}</p>
      <div className="plans">
        {sub.plans.map((p) => (
          <span key={p.name} style={{ display: 'contents' }}>
            <span>{p.name}</span>
            <span>{p.price}</span>
          </span>
        ))}
      </div>
      {sub.notIncluded && <p className="muted">{sub.notIncluded}</p>}
      <p>
        <ExternalLink href={sub.subscribeUrl}>{g.subscribe}</ExternalLink> <span className="muted">({m().common.officialPage}, {view.config.pricing.lastChecked})</span>
      </p>
      <p className="section-title">{g.limits}</p>
      <ul>
        <li>{sub.limitsNote}</li>
        <li>{g.parallelWarning}</li>
        <li>
          <ExternalLink href={sub.usageUrl}>{g.checkUsage}</ExternalLink>
        </li>
      </ul>
      <p>{g.loginStep}</p>
      <div className="row">
        <Button kind={status?.state === 'ready' ? 'secondary' : 'primary'} onClick={login} disabled={running || !status || status.state === 'not_installed'}>
          {g.loginButton(name)}
        </Button>
        {status?.state === 'not_installed' && <span className="muted">{g.installFirst}</span>}
        {status?.state === 'ready' && <Pill tone="ok">{g.loginDone}</Pill>}
        {running && <span className="muted">{g.loginRunning}</span>}
      </div>
      {(running || output) && <Output text={output} maxHeight={180} />}
      {result && <Notice tone={result.ok ? 'ok' : 'bad'}>{result.message}</Notice>}
    </div>
  );
}

function ApiKeyGuide({ view, tool, onChanged }: { view: AppView; tool: ToolId; onChanged: () => Promise<void> }) {
  const g = m().setup.apiGuide;
  const providerId = view.config.pricing.subscriptions[tool].provider;
  const provider = view.config.pricing.providers[providerId];
  const secretName = providerId === 'anthropic' ? 'anthropic-api-key' : 'openai-api-key';
  const stored = view.secrets[secretName];
  const [value, setValue] = useState('');
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [estimate, setEstimate] = useState<CostEstimate | null>(null);
  const action = useAction();
  useEffect(() => {
    get<CostEstimate>('/api/estimate').then(setEstimate, () => undefined);
  }, [tool, view.settings.models[tool].coding]);

  const saveAndTest = () =>
    action.run(async () => {
      setResult(null);
      await post(`/api/secrets/${secretName}`, { value });
      setValue('');
      setResult(await post(`/api/api-key/${tool}/test`));
      await onChanged();
    });
  return (
    <div style={{ marginTop: 10 }}>
      <h4>{g.heading(provider.displayName)}</h4>
      <ol>
        <li>
          <ExternalLink href={provider.apiKeysUrl}>{g.create}</ExternalLink>
        </li>
        <li>{g.paste}</li>
      </ol>
      <div className="row">
        <input type="password" autoComplete="off" placeholder={stored ? '••••••••••••' : g.placeholder} value={value} onChange={(e) => setValue(e.target.value)} style={{ flex: 1, minWidth: 220 }} />
        <Button kind="primary" onClick={saveAndTest} disabled={!value.trim()} busyLabel={g.testing}>
          {g.saveAndTest}
        </Button>
        {stored && (
          <Button kind="danger" onClick={() => action.run(async () => void (await del(`/api/secrets/${secretName}`), setResult(null), await onChanged()))}>
            {g.removeKey}
          </Button>
        )}
      </div>
      {stored && !result && <p className="muted">{g.stored}</p>}
      {result && <Notice tone={result.ok ? 'ok' : 'bad'}>{result.message}</Notice>}
      <ErrorBox error={action.error} />
      <Notice tone="warn">
        <span>
          {g.perUse} <ExternalLink href={provider.spendLimitUrl}>{g.spendLimit}</ExternalLink>
        </span>
      </Notice>
      {estimate && (
        <>
          <p className="section-title">
            {g.costHeading} ({m().common.estimate})
          </p>
          <dl className="kv">
            <dt>{g.perTask}</dt>
            <dd>
              ${estimate.perTaskUsd[0]} – ${estimate.perTaskUsd[1]}
            </dd>
            <dt>{g.perSprint}</dt>
            <dd>
              ${estimate.perSprintUsd[0]} – ${estimate.perSprintUsd[1]}
            </dd>
          </dl>
          <p className="muted">
            {estimate.basis === 'recorded_usage' ? g.basisRecorded(estimate.recordedTasks, estimate.lastChecked) : g.basisTypical(estimate.lastChecked)}{' '}
            <ExternalLink href={estimate.pricingUrl}>{g.pricingLink}</ExternalLink>. {g.budget(estimate.budgetUsdPerTask)}
          </p>
        </>
      )}
    </div>
  );
}

function ToolTable({ view, doctor, onChanged, practice }: { view: AppView; doctor: DoctorReport | null; onChanged: () => Promise<void>; practice: boolean }) {
  const t = m().setup;
  if (!doctor) return <p className="muted">{m().common.working}</p>;
  const needed = (id: string) => (practice ? ['git', 'node'].includes(id) : ['git', 'node', 'github', view.settings.codingTool].includes(id));
  return (
    <table className="table status-table">
      <tbody>
        {doctor.tools.map((tool) => (
          <tr key={tool.id} style={{ opacity: needed(tool.id) ? 1 : 0.6 }}>
            <td>{tool.displayName}</td>
            <td>
              <Pill tone={stateTone[tool.state]}>{t.state[tool.state]}</Pill>
            </td>
            <td>
              <div>{tool.detail}</div>
              {tool.version && <div className="muted mono">{tool.version}</div>}
            </td>
            <td>{tool.state === 'not_installed' && (tool.id === 'claude' || tool.id === 'codex') && <InstallButton tool={tool.id} onChanged={onChanged} />}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Shows the exact install command first; runs it only after the user confirms. */
function InstallButton({ tool, onChanged, label }: { tool: 'claude' | 'codex' | 'gh'; onChanged: () => Promise<void>; label?: string }) {
  const t = m().setup;
  const [plan, setPlan] = useState<InstallPlan | null>(null);
  const [output, setOutput] = useState('');
  const [phase, setPhase] = useState<'confirm' | 'running' | 'done'>('confirm');
  const [outcome, setOutcome] = useState<{ status: string; version: string | null; error: string | null; manualSteps: string[] } | null>(null);
  const action = useAction();

  const open = () =>
    action.run(async () => {
      setOutput('');
      setOutcome(null);
      setPhase('confirm');
      setPlan(await get<InstallPlan>(`/api/tools/${tool}/install-plan`));
    });
  const install = async () => {
    if (!plan) return;
    setPhase('running');
    try {
      setOutcome(await runJob(`/api/tools/${plan.tool}/install`, { confirmed: true }, setOutput));
    } catch (e) {
      setOutcome({ status: 'failed', version: null, error: e instanceof Error ? e.message : String(e), manualSteps: plan.manualSteps });
    }
    setPhase('done');
    await onChanged();
  };

  return (
    <>
      <Button size="small" kind="primary" onClick={open}>
        {label ?? t.install}
      </Button>
      <ErrorBox error={action.error} />
      {plan && (
        <Modal
          title={t.installTitle(plan.displayName)}
          onClose={() => phase !== 'running' && setPlan(null)}
          wide
          footer={
            phase === 'confirm' ? (
              <>
                <Button onClick={() => setPlan(null)}>{m().common.cancel}</Button>
                {plan.command && (
                  <Button kind="primary" onClick={install}>
                    {t.installConfirm}
                  </Button>
                )}
              </>
            ) : phase === 'done' ? (
              <Button kind="primary" onClick={() => setPlan(null)}>
                {m().common.close}
              </Button>
            ) : undefined
          }
        >
          {plan.command ? (
            <>
              <p>{t.installExplain}</p>
              <p className="section-title">{t.installCommandLabel}</p>
              <Output text={plan.command} follow={false} />
              <p className="muted" style={{ marginTop: 8 }}>
                {t.commandsChecked(plan.lastChecked)} <ExternalLink href={plan.docsUrl}>{m().common.officialPage}</ExternalLink>
              </p>
            </>
          ) : (
            <>
              <p>{t.installUnsupported}</p>
              <ul>{plan.manualSteps.map((s, i) => <li key={i}>{s}</li>)}</ul>
            </>
          )}
          {phase !== 'confirm' && <Output text={output} maxHeight={240} />}
          {phase === 'running' && <p className="muted">{t.installRunning}</p>}
          {outcome?.status === 'installed' && <Notice tone="ok">{t.installDone(outcome.version ?? '')}</Notice>}
          {outcome && outcome.status !== 'installed' && (
            <Notice tone="bad">
              <div>
                <strong>{t.installFailed}</strong> {outcome.error}
                <p style={{ marginTop: 8 }}>{t.installManual}</p>
                <ul>{outcome.manualSteps.map((s, i) => <li key={i}>{s}</li>)}</ul>
              </div>
            </Notice>
          )}
        </Modal>
      )}
    </>
  );
}

function GitHubAccess({ view, github, onChanged }: { view: AppView; github: ToolStatus | null; onChanged: () => Promise<void> }) {
  const t = m().setup;
  const gh = view.config.github;
  const [token, setToken] = useState('');
  const [report, setReport] = useState<{ ok: boolean; login: string | null; missing: string[]; message: string } | null>(null);
  const [output, setOutput] = useState('');
  const [running, setRunning] = useState(false);
  const action = useAction();
  const hasCli = github?.path !== null && github?.path !== undefined;

  const validate = async () => setReport(await post('/api/github/validate'));
  const cliLogin = async () => {
    setRunning(true);
    try {
      await runJob('/api/tools/gh/login', {}, setOutput);
      await validate();
    } catch (e) {
      action.setError(e);
    } finally {
      setRunning(false);
      await onChanged();
    }
  };
  const saveToken = () =>
    action.run(async () => {
      await post('/api/secrets/github-token', { value: token });
      setToken('');
      await validate();
      await onChanged();
    });

  return (
    <div className="stack">
      <p>{t.githubIntro}</p>
      {github?.state === 'ready' && <Notice tone="ok">{github.detail}</Notice>}
      <ErrorBox error={action.error} onDismiss={() => action.setError(null)} />

      <div>
        <h4>{t.githubCli}</h4>
        <p className="muted">{hasCli ? t.githubCliHint : t.githubCliMissing}</p>
        {hasCli ? (
          <Button onClick={cliLogin} disabled={running}>
            {t.githubCliButton}
          </Button>
        ) : (
          <InstallButton tool="gh" onChanged={onChanged} label={`${m().setup.install}: ${view.config.tools.gh.displayName}`} />
        )}
        {(running || output) && <Output text={output} maxHeight={160} />}
      </div>

      <div>
        <h4>{t.githubToken}</h4>
        <p className="muted">{t.githubTokenHint}</p>
        <p>
          <ExternalLink href={gh.tokenPages.fineGrained}>{t.githubTokenCreateFine}</ExternalLink> · <ExternalLink href={gh.tokenPages.classic}>{t.githubTokenCreateClassic}</ExternalLink>
        </p>
        <p className="section-title">{t.githubTokenNeeds}</p>
        <table className="table">
          <tbody>
            {gh.fineGrainedPermissions.map((p) => (
              <tr key={p.permission}>
                <td>
                  <strong>{p.permission}</strong>
                </td>
                <td>{p.level}</td>
                <td className="muted">{p.why}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted">{t.githubTokenClassicNeeds(gh.classicScopes.join(', '))}</p>
        <div className="row">
          <input type="password" autoComplete="off" placeholder={view.secrets['github-token'] ? '••••••••••••' : t.githubTokenPlaceholder} value={token} onChange={(e) => setToken(e.target.value)} style={{ flex: 1, minWidth: 220 }} />
          <Button kind="primary" onClick={saveToken} disabled={!token.trim()}>
            {t.githubSaveAndCheck}
          </Button>
          {view.secrets['github-token'] && (
            <Button kind="danger" onClick={() => action.run(async () => void (await del('/api/secrets/github-token'), setReport(null), await onChanged()))}>
              {t.githubRemove}
            </Button>
          )}
        </div>
        {report &&
          (report.ok ? (
            <Notice tone="ok">{t.githubOk(report.login ?? '')}</Notice>
          ) : (
            <Notice tone="bad">
              <div>
                <strong>{t.githubMissing}</strong>
                <ul>{(report.missing.length ? report.missing : [report.message]).map((x, i) => <li key={i}>{x}</li>)}</ul>
              </div>
            </Notice>
          ))}
      </div>
    </div>
  );
}
