import { Background, Controls, Handle, MarkerType, Position, ReactFlow, useReactFlow, type Edge, type Node, type NodeProps } from '@xyflow/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { blockReasonText, m } from '../../../engine/src/messages/index.ts';
import type { GraphNode } from '../../../engine/src/types.ts';
import { get, post, type AppView, type CostEstimate, type SprintGraph, type TaskDetail } from '../api.ts';
import type { ScreenProps } from '../App.tsx';
import { Button, Card, Choice, ErrorBox, ExternalLink, Field, Modal, Notice, Output, StatusBadge, useAction, usePolling } from '../ui.tsx';

const LOCKED = new Set(['PENDING', 'BLOCKED']);

type TaskNodeData = { node: GraphNode; selected: boolean; expert: boolean };

function TaskNode({ data }: NodeProps<Node<TaskNodeData>>) {
  const { node, selected, expert } = data;
  const locked = LOCKED.has(node.status);
  const reasons = node.blockReasons.map(blockReasonText);
  return (
    <div className={`tnode st-${node.status} ${locked ? 'is-locked' : ''} ${selected ? 'is-selected' : ''}`} title={locked ? `${m().sprint.lockedWhy}\n${reasons.map((r) => `• ${r}`).join('\n')}` : node.title}>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <div className="tnode-top">
        <span className="task-id">
          {locked ? '🔒 ' : ''}
          {node.id}
        </span>
        <StatusBadge status={node.status} plain={!expert} />
      </div>
      <div className="tnode-title">{node.title}</div>
      {locked && reasons[0] && (
        <div className="tnode-why">
          {reasons[0]}
          {reasons.length > 1 ? ` (+${reasons.length - 1})` : ''}
        </div>
      )}
      {expert && (node.branch || node.prNumber) && (
        <div className="tnode-meta">
          {node.branch ?? ''}
          {node.prNumber ? ` · PR #${node.prNumber}` : ''}
        </div>
      )}
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
}

const nodeTypes = { task: TaskNode };
const FIT = { padding: 0.18, maxZoom: 1.1 };

/** Keeps the whole graph in view when its box changes size (window resized, side panel opened) or tasks change. */
function AutoFit({ box, count }: { box: React.RefObject<HTMLDivElement | null>; count: number }) {
  const flow = useReactFlow();
  useEffect(() => {
    if (!box.current) return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => void flow.fitView(FIT));
    });
    observer.observe(box.current);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [flow, box]);
  useEffect(() => {
    void flow.fitView(FIT);
  }, [flow, count]);
  return null;
}

function GraphView({ graph, selected, expert, onPick }: { graph: SprintGraph; selected: string | null; expert: boolean; onPick: (node: GraphNode) => void }) {
  const { nodes, edges } = useMemo(() => {
    const columns = new Map<number, GraphNode[]>();
    for (const n of graph.nodes) columns.set(n.wave, [...(columns.get(n.wave) ?? []), n]);
    const nodes: Node<TaskNodeData>[] = graph.nodes.map((n) => {
      const column = columns.get(n.wave)!;
      const index = column.indexOf(n);
      return {
        id: n.id,
        type: 'task',
        position: { x: n.wave * 290, y: (index - (column.length - 1) / 2) * 150 },
        data: { node: n, selected: selected === n.id, expert },
        draggable: false,
        connectable: false,
      };
    });
    const status = new Map(graph.nodes.map((n) => [n.id, n.status]));
    const edges: Edge[] = graph.edges.map((e) => ({
      id: `${e.from}-${e.to}`,
      source: e.from,
      target: e.to,
      markerEnd: { type: MarkerType.ArrowClosed },
      animated: status.get(e.from) === 'RUNNING' || status.get(e.from) === 'VERIFYING',
      style: { stroke: status.get(e.from) === 'MERGED' ? '#1d8a4e' : '#9aa4b5', strokeWidth: 1.6 },
    }));
    return { nodes, edges };
  }, [graph, selected, expert]);

  const box = useRef<HTMLDivElement>(null);
  return (
    <div className="graph-wrap" ref={box}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        fitView
        fitViewOptions={FIT}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        zoomOnScroll={false}
        proOptions={{ hideAttribution: true }}
        onNodeClick={(_, node) => {
          const n = (node.data as TaskNodeData).node;
          if (!LOCKED.has(n.status)) onPick(n); // locked tasks are not clickable; the node itself says why
        }}
      >
        <AutoFit box={box} count={graph.nodes.length} />
        <Background gap={22} color="#e6e9ef" />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}

export function SprintScreen({ view, refresh, go, expert, sprintId, onSprint }: ScreenProps & { sprintId: string | null; onSprint: (id: string) => void }) {
  const t = m().sprint;
  const status = view.status;
  const sprints = status?.sprints ?? [];
  const defaultSprint = sprints.find((s) => s.status === 'active')?.id ?? sprints.find((s) => s.status !== 'done')?.id ?? sprints[sprints.length - 1]?.id ?? null;
  const active = sprintId && sprints.some((s) => s.id === sprintId) ? sprintId : defaultSprint;
  const [selected, setSelected] = useState<string | null>(null);
  const [starting, setStarting] = useState<GraphNode | null>(null);
  const [runAllAsk, setRunAllAsk] = useState<CostEstimate | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const action = useAction();
  const { data: graph, reload } = usePolling(() => (active ? get<SprintGraph>(`/api/sprints/${active}/graph`) : Promise.resolve(null)), 1500, [active]);

  useEffect(() => setSelected(null), [active]);

  if (!status || !active) return <Notice tone="info">{m().settings.noProject}</Notice>;
  const sprint = sprints.find((s) => s.id === active)!;
  const settings = view.settings;
  const practiceProject = view.project?.project.repo.host === 'practice';
  const apiBilling = !practiceProject && settings.billing[settings.codingTool] === 'api';
  const after = async () => void (await reload(), await refresh());

  const doRunAll = () =>
    action.run(async () => {
      setRunAllAsk(null);
      const r = await post<{ started: string[]; notStarted: { taskId: string; reason: string }[] }>(`/api/sprints/${active}/run-all`);
      setMessage(r.started.length ? t.runAllStarted(r.started.length) : r.notStarted[0] ? `${r.notStarted[0].taskId}: ${r.notStarted[0].reason}` : t.runAllNone);
      await after();
    });
  const runAll = async () => {
    setMessage(null);
    const ready = graph?.progress.ready ?? 0;
    if (apiBilling && ready > 0) return setRunAllAsk(await get<CostEstimate>(`/api/estimate?sprint=${active}&tasks=${ready}`));
    await doRunAll();
  };
  const sync = () =>
    action.run(async () => {
      const r = await post<{ changes: { taskId: string; note: string }[]; unlocked: string[]; problems: { taskId: string | null; message: string }[]; localCopy: { updated: boolean; skipped: string | null } }>(`/api/sprints/${active}/sync`);
      const parts = [
        ...r.changes.map((c) => `${c.taskId}: ${c.note}`),
        ...(r.unlocked.length ? [t.syncUnlocked(r.unlocked)] : []),
        ...r.problems.map((p) => `${p.taskId ?? ''} ${p.message}`),
        ...(r.localCopy.updated ? [t.localCopyUpdated] : r.localCopy.skipped ? [t.localCopySkipped(r.localCopy.skipped)] : []),
      ];
      setMessage(parts.length ? parts.join(' ') : t.syncNothing);
      await after();
    });
  const startSprint = (id: string) =>
    action.run(async () => {
      await post(`/api/sprints/${id}/start`);
      onSprint(id);
      await after();
    });

  const nodes = graph?.nodes ?? [];
  const review = nodes.find((n) => n.status === 'AWAITING_REVIEW');
  const failed = nodes.find((n) => n.status === 'FAILED');
  const p = graph?.progress;
  const nextSprint = sprints[sprints.findIndex((s) => s.id === active) + 1];
  const allDone = sprints.every((s) => s.status === 'done');

  let next: { text: string; button?: { label: string; onClick: () => void | Promise<void> } } | null = null;
  if (allDone) next = { text: t.allDone };
  else if (sprint.status === 'not_started') next = sprint.canStart ? { text: t.startSprintHint, button: { label: t.startSprint(active), onClick: () => void startSprint(active) } } : { text: t.waitsForPrevious };
  else if (sprint.status === 'done') next = nextSprint?.canStart ? { text: t.nextStep.startNext, button: { label: t.startSprint(nextSprint.id), onClick: () => void startSprint(nextSprint.id) } } : { text: t.done };
  else if (review) next = { text: t.nextStep.review(review.id), button: { label: m().sprint.panel.review, onClick: () => go('review', { taskId: review.id }) } };
  else if (failed) next = { text: t.nextStep.attention(failed.id), button: { label: m().common.show, onClick: () => setSelected(failed.id) } };
  else if (p && p.ready > 0) next = { text: t.nextStep.run, button: { label: t.runAll, onClick: runAll } };
  else if (p && p.running > 0) next = { text: t.nextStep.wait };
  else if (p && p.assignedToDeveloper > 0) next = { text: t.nextStep.developer, button: { label: t.sync, onClick: () => void sync() } };

  return (
    <div className="stack">
      <div className="row-between">
        <div className="sprint-tabs">
          {sprints.map((s) => (
            <button key={s.id} className={`sprint-tab ${s.id === active ? 'is-active' : ''}`} onClick={() => onSprint(s.id)}>
              {m().plan.sprint(s.id)} {s.status === 'done' ? '✓' : s.status === 'active' ? '•' : ''}
            </button>
          ))}
        </div>
        <div className="row">
          <Button onClick={sync} busyLabel={t.syncing} disabled={sprint.status === 'not_started'}>
            {expert ? t.syncExpert : t.sync}
          </Button>
          <Button kind={next?.button?.label === t.runAll ? 'secondary' : 'primary'} onClick={runAll} disabled={!p || p.ready === 0} title={p?.ready ? undefined : t.runAllNone}>
            {t.runAll}
          </Button>
        </div>
      </div>

      <Card tone={sprint.status === 'done' ? 'ok' : failed ? 'bad' : 'info'}>
        <p className="muted" style={{ marginBottom: 4 }}>
          {t.goal}: {sprint.goal}
        </p>
        {p && <p style={{ fontSize: 16, marginBottom: next ? 10 : 0 }}>{t.progress(p)}</p>}
        {view.canOpenProject && sprints.some((s) => s.status === 'done') && <OpenProject view={view} refresh={refresh} />}
        {allDone && (
          <div className="row" style={{ marginBottom: 12 }}>
            <Button onClick={() => go('changes')} title={m().changes.buttonHint}>
              ↻ {m().changes.button}
            </Button>
            <span className="muted">{m().changes.buttonHint}</span>
          </div>
        )}
        {(sprint.status === 'done' || allDone) && view.project && (
          <div style={{ marginBottom: 10 }}>
            <span className="muted">{t.projectFolder}</span> <code>{view.project.project.repoPath}</code>
            {view.project.project.repo.host === 'practice' && <div className="muted">{t.projectFolderPractice}</div>}
          </div>
        )}
        {next && (
          <div className="row">
            <span className="next-step">{next.text}</span>
            {next.button && (
              <Button kind="primary" onClick={next.button.onClick}>
                {next.button.label}
              </Button>
            )}
          </div>
        )}
      </Card>

      <ErrorBox error={action.error} onDismiss={() => action.setError(null)} />
      {message && <Notice tone="info">{message}</Notice>}
      {status.attention
        .filter((a) => nodes.some((n) => n.id === a.taskId))
        .map((a) => (
          <Notice key={a.taskId} tone="warn">
            <span>
              <strong>{a.taskId}:</strong> {a.message}
            </span>
          </Notice>
        ))}

      <div className={`sprint-layout ${selected ? '' : 'no-panel'}`}>
        <div className="stack">
          {graph ? (
            <GraphView
              graph={graph}
              selected={selected}
              expert={expert}
              onPick={(n) => {
                setSelected(n.id);
                if (n.status === 'READY') setStarting(n);
              }}
            />
          ) : (
            <div className="graph-wrap" />
          )}
          <p className="muted">{t.graphHint}</p>
        </div>
        {selected && <TaskPanel key={selected} taskId={selected} view={view} expert={expert} onClose={() => setSelected(null)} onChanged={after} onReview={() => go('review', { taskId: selected })} onStart={(n) => setStarting(n)} graph={graph} />}
      </div>

      {starting && (
        <StartDialog
          node={starting}
          view={view}
          expert={expert}
          apiBilling={apiBilling}
          onClose={() => setStarting(null)}
          onStarted={async () => {
            setStarting(null);
            await after();
          }}
        />
      )}

      {runAllAsk && (
        <Modal
          title={t.costTitle}
          onClose={() => setRunAllAsk(null)}
          footer={
            <>
              <Button onClick={() => setRunAllAsk(null)}>{m().common.cancel}</Button>
              <Button kind="primary" onClick={doRunAll}>
                {t.costConfirm}
              </Button>
            </>
          }
        >
          <CostNotice estimate={runAllAsk} tasks={p?.ready ?? 1} />
        </Modal>
      )}
    </div>
  );
}

/** Starts the finished project on this computer and opens it in a new browser tab. */
function OpenProject({ view, refresh }: { view: AppView; refresh: ScreenProps['refresh'] }) {
  const t = m().sprint;
  const action = useAction();
  const app = view.runningApp;
  const [blocked, setBlocked] = useState(false);
  const open = async () => {
    // The tab is opened during the click itself; opened later, the browser would block it as a pop-up.
    const tab = window.open('', '_blank');
    setBlocked(false);
    const ok = await action.run(async () => {
      const info = await post<{ url: string }>('/api/project/app/start');
      if (tab) tab.location.href = info.url;
      else setBlocked(true);
      await refresh();
    });
    if (!ok) tab?.close();
  };
  const stop = () => action.run(async () => void (await post('/api/project/app/stop'), await refresh()));
  return (
    <div style={{ marginBottom: 12 }}>
      <div className="row">
        <Button kind="primary" size="large" onClick={open} busyLabel={t.openStarting} title={t.openProjectHint}>
          {t.openProject} ↗
        </Button>
        {app ? (
          <>
            <span>
              {t.openRunning('')} <ExternalLink href={app.url}>{app.url}</ExternalLink>
            </span>
            <Button size="small" onClick={stop}>
              {t.stopProject}
            </Button>
          </>
        ) : (
          <span className="muted">{t.openProjectHint}</span>
        )}
      </div>
      {blocked && app && <Notice tone="info">{t.openBlocked}</Notice>}
      <ErrorBox error={action.error} onDismiss={() => action.setError(null)} />
    </div>
  );
}

function CostNotice({ estimate, tasks }: { estimate: CostEstimate; tasks: number }) {
  const t = m().sprint;
  const g = m().setup.apiGuide;
  return (
    <>
      <p>{t.costBody(Math.round(estimate.perTaskUsd[0] * tasks * 100) / 100, Math.round(estimate.perTaskUsd[1] * tasks * 100) / 100, tasks)}</p>
      <p>{t.costBudget(estimate.budgetUsdPerTask)}</p>
      <p className="muted">
        {estimate.basis === 'recorded_usage' ? g.basisRecorded(estimate.recordedTasks, estimate.lastChecked) : g.basisTypical(estimate.lastChecked)} <ExternalLink href={estimate.pricingUrl}>{g.pricingLink}</ExternalLink>
      </p>
    </>
  );
}

function StartDialog(props: { node: GraphNode; view: AppView; expert: boolean; apiBilling: boolean; onClose: () => void; onStarted: () => Promise<void> }) {
  const t = m().sprint;
  const { view } = props;
  const practice = view.project?.project.repo.host === 'practice';
  const [assignee, setAssignee] = useState<'ai' | 'developer'>('ai');
  const [runner, setRunner] = useState<string>(practice ? 'mock' : view.settings.codingTool);
  const [model, setModel] = useState<string>('');
  const [simulate, setSimulate] = useState('success');
  const [estimate, setEstimate] = useState<CostEstimate | null>(null);
  const action = useAction();
  const tool = runner === 'claude' || runner === 'codex' ? runner : null;
  const billed = assignee === 'ai' && tool !== null && view.settings.billing[tool] === 'api';

  useEffect(() => {
    if (billed) get<CostEstimate>('/api/estimate').then(setEstimate, () => undefined);
  }, [billed]);

  const start = () =>
    action.run(async () => {
      await post(`/api/tasks/${props.node.id}/start`, {
        assignee,
        ...(assignee === 'ai' && props.expert ? { runner, ...(model ? { model } : {}), ...(runner === 'mock' && simulate !== 'success' ? { simulate } : {}) } : {}),
      });
      await props.onStarted();
    });

  return (
    <Modal
      title={t.whoTitle(props.node.id)}
      onClose={props.onClose}
      footer={
        <>
          <Button onClick={props.onClose}>{m().common.cancel}</Button>
          <Button kind="primary" onClick={start}>
            {billed ? t.costConfirm : t.start}
          </Button>
        </>
      }
    >
      <p className="muted">{props.node.title}</p>
      <ErrorBox error={action.error} />
      <Choice
        name="assignee"
        value={assignee}
        onChange={setAssignee}
        options={[
          { value: 'ai', label: t.whoAi, hint: t.whoAiHint },
          { value: 'developer', label: t.whoDeveloper, hint: t.whoDeveloperHint },
        ]}
      />
      {props.expert && assignee === 'ai' && (
        <div className="grid-2" style={{ marginTop: 14 }}>
          <Field label={t.runner}>
            <select value={runner} onChange={(e) => (setRunner(e.target.value), setModel(''))} disabled={practice}>
              {!practice && <option value="claude">{view.config.tools.claude.displayName}</option>}
              {!practice && <option value="codex">{view.config.tools.codex.displayName}</option>}
              <option value="mock">Simulated agent (no AI)</option>
            </select>
          </Field>
          {tool ? (
            <Field label={t.model}>
              <select value={model || view.settings.models[tool].coding} onChange={(e) => setModel(e.target.value)}>
                {view.config.models[tool].models.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.label}
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <Field label={t.simulate}>
              <select value={simulate} onChange={(e) => setSimulate(e.target.value)}>
                {Object.entries(t.simulateOptions).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>
      )}
      {billed && estimate && (
        <Notice tone="warn">
          <div>
            <strong>{t.costTitle}</strong>
            <CostNotice estimate={estimate} tasks={1} />
          </div>
        </Notice>
      )}
    </Modal>
  );
}

function TaskPanel(props: { taskId: string; view: AppView; expert: boolean; graph: SprintGraph | null; onClose: () => void; onChanged: () => Promise<void>; onReview: () => void; onStart: (n: GraphNode) => void }) {
  const t = m().sprint.panel;
  const { expert } = props;
  const { data, reload } = usePolling(() => get<TaskDetail>(`/api/tasks/${props.taskId}`), 1500, [props.taskId]);
  const [tab, setTab] = useState<'stdout' | 'events' | 'stderr' | 'verification'>('stdout');
  const [note, setNote] = useState<string | null>(null);
  const action = useAction();
  const record = data?.record ?? null;
  const live = record?.status === 'RUNNING' || record?.status === 'VERIFYING';
  const { data: log } = usePolling(() => (expert && record?.logs ? get<{ text: string }>(`/api/tasks/${props.taskId}/logs?which=${tab}`) : Promise.resolve(null)), live ? 1500 : 6000, [props.taskId, tab, expert, record?.attempt, record?.status]);

  if (!data) return <Card className="panel">{m().common.working}</Card>;
  const { task, view } = data;
  const act = (path: string, body?: object, done?: string) =>
    action.run(async () => {
      await post(`/api/tasks/${task.id}/${path}`, body);
      if (done) setNote(done);
      await reload();
      await props.onChanged();
    });
  const graphNode = props.graph?.nodes.find((n) => n.id === task.id);
  const failure = record?.failure ? m().failure[record.failure.kind] : null;
  const billing = record?.billingMode ? t.billingNames[record.billingMode] : null;

  return (
    <Card
      className="panel"
      title={
        <>
          <span className="task-id">{task.id}</span>
          {task.title}
        </>
      }
      actions={
        <button className="icon-btn" onClick={props.onClose} aria-label={m().common.close}>
          ×
        </button>
      }
    >
      <ErrorBox error={action.error} onDismiss={() => action.setError(null)} />
      {note && <Notice tone="ok">{note}</Notice>}
      {view.status === 'FAILED' && failure && record?.failure && (
        <Card tone="bad" className="failure-card">
          <h4>{failure.title}</h4>
          <p>{failure.explain}</p>
          {(expert || record.failure.kind === 'sent_back' || record.failure.kind === 'publish_failed') && <p className="muted">{record.failure.message}</p>}
          <div className="section-title">{m().failureChoices.heading}</div>
          <div className="stack" style={{ gap: 8 }}>
            {record.failure.kind === 'publish_failed' && (
              <Button kind="primary" onClick={() => act('publish')}>
                {m().failureChoices.publish}
              </Button>
            )}
            <div>
              <Button kind={record.failure.kind === 'publish_failed' ? 'secondary' : 'primary'} onClick={() => act('retry')} disabled={!view.canRetry} title={view.canRetry ? m().failureChoices.retryHint : view.blockReasons.map((r) => r.message).join(' ')}>
                {m().failureChoices.retry}
              </Button>{' '}
              <span className="muted">{view.canRetry ? m().failureChoices.retriesLeft(data.retriesLeft) : view.blockReasons.map(blockReasonText)[0]}</span>
            </div>
            <div>
              <Button onClick={() => act('retry', { repair: true })} disabled={!view.canRetry} title={m().failureChoices.repairHint}>
                {m().failureChoices.repair}
              </Button>
              <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>
                {m().failureChoices.repairHint}
              </div>
            </div>
            <div>
              <Button onClick={() => act('start', { assignee: 'developer' })} title={m().failureChoices.handOverHint}>
                {m().failureChoices.handOver}
              </Button>
            </div>
            <div>
              <Button kind="ghost" onClick={props.onClose} title={m().failureChoices.skipHint}>
                {m().failureChoices.skip}
              </Button>
              {expert && (record.worktree || record.branch) && (
                <Button kind="ghost" onClick={() => act('cleanup', undefined, t.cleanupDone)}>
                  {t.cleanup}
                </Button>
              )}
            </div>
          </div>
        </Card>
      )}

      <dl className="kv">
        <dt>{t.status}</dt>
        <dd>
          <StatusBadge status={view.status} plain={!expert} />
        </dd>
        <dt>{t.assignee}</dt>
        <dd>{record?.assignee === 'ai' ? t.ai : record?.assignee === 'developer' ? t.developer : t.nobody}</dd>
        {record?.pr && (
          <>
            <dt>{expert ? t.pr : t.prPlain}</dt>
            <dd>
              <ExternalLink href={record.pr.url}>#{record.pr.number}</ExternalLink>
            </dd>
          </>
        )}
        {expert && record && (
          <>
            <dt>{t.attempt}</dt>
            <dd>{record.attempt}</dd>
            {record.tool && (
              <>
                <dt>{t.tool}</dt>
                <dd>
                  {record.tool}
                  {record.model ? ` · ${record.model}` : ''}
                </dd>
              </>
            )}
            {billing && (
              <>
                <dt>{t.billing}</dt>
                <dd>{billing}</dd>
              </>
            )}
            {record.branch && (
              <>
                <dt>{t.branch}</dt>
                <dd className="mono">{record.branch}</dd>
              </>
            )}
            {record.worktree && (
              <>
                <dt>{t.worktree}</dt>
                <dd className="mono">{record.worktree}</dd>
              </>
            )}
            {record.usage && (
              <>
                <dt>{t.usage}</dt>
                <dd>
                  {t.tokens(record.usage.inputTokens, record.usage.outputTokens)}
                  <br />
                  {record.usage.costUsd !== null ? t.cost(record.usage.costUsd, record.usage.costSource ?? 'estimated') : ''} {record.billingMode === 'subscription' ? t.costIncluded : ''}
                </dd>
              </>
            )}
            {record.startedAt && (
              <>
                <dt>{t.started}</dt>
                <dd>{new Date(record.startedAt).toLocaleTimeString()}</dd>
              </>
            )}
            {record.finishedAt && (
              <>
                <dt>{t.finished}</dt>
                <dd>{new Date(record.finishedAt).toLocaleTimeString()}</dd>
              </>
            )}
          </>
        )}
      </dl>

      {view.blockReasons.length > 0 && view.status !== 'FAILED' && (
        <>
          <div className="section-title">{m().sprint.lockedWhy}</div>
          <ul>{view.blockReasons.map((r, i) => <li key={i}>{expert ? r.message : blockReasonText(r)}</li>)}</ul>
        </>
      )}

      {record?.needsAttention && <Notice tone="warn">{record.needsAttention}</Notice>}

      {view.status === 'READY' && graphNode && (
        <div style={{ marginTop: 12 }}>
          <Button kind="primary" onClick={() => props.onStart(graphNode)}>
            {m().sprint.start}
          </Button>
        </div>
      )}

      {view.status === 'ASSIGNED_TO_DEVELOPER' && (
        <>
          <Notice tone="info">{expert ? t.developerHowTo(record?.branch ?? `task/${task.id}`, data.baseBranch) : t.developerPlain}</Notice>
          <Button kind="danger" size="small" onClick={() => act('cancel')}>
            {t.cancelAssign}
          </Button>
        </>
      )}

      {live && (
        <div style={{ marginTop: 12 }}>
          <Button kind="danger" onClick={() => act('cancel')}>
            {t.cancel}
          </Button>
        </div>
      )}

      {view.status === 'AWAITING_REVIEW' && (
        <div style={{ marginTop: 12 }}>
          <Button kind="primary" size="large" onClick={props.onReview}>
            {t.review}
          </Button>
        </div>
      )}
      {view.status === 'MERGED' && (
        <div style={{ marginTop: 12 }} className="row">
          <Button onClick={props.onReview}>{m().review.summary}</Button>
          {expert && record?.worktree && (
            <Button size="small" onClick={() => act('cleanup', undefined, t.cleanupDone)}>
              {t.cleanup}
            </Button>
          )}
        </div>
      )}

      {record?.verification && (
        <>
          <div className="section-title">{t.verification}</div>
          <ul className="checklist">
            {record.verification.checks.map((c, i) => (
              <li key={i}>
                <span className={c.passed ? 'check-ok' : 'check-bad'}>{c.passed ? '✓' : '✗'}</span>
                <span>
                  {m().review.checkNames[c.name]}
                  {(expert || !c.passed) && <div className="muted">{c.detail}</div>}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}

      {expert && record?.logs && (
        <>
          <div className="section-title">{t.logs}</div>
          <div className="tabs">
            {(['stdout', 'events', 'stderr', 'verification'] as const).map((k) => (
              <button key={k} className={tab === k ? 'is-active' : ''} onClick={() => setTab(k)}>
                {t.logTabs[k]}
              </button>
            ))}
          </div>
          <Output text={log?.text || t.logEmpty} maxHeight={300} />
          <p className="muted mono" style={{ fontSize: 11.5, marginTop: 6 }}>
            {record.logs.dir}
          </p>
        </>
      )}

      {expert && record && record.history.length > 0 && (
        <>
          <div className="section-title">{t.history}</div>
          <ul>
            {record.history.map((h) => (
              <li key={h.attempt}>
                #{h.attempt} {h.assignee ?? ''} {h.tool ?? ''}: {m().status[h.outcome]}
                {h.failure ? ` (${m().failure[h.failure.kind].title})` : ''}
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}
