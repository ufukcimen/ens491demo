import { useState } from 'react';
import { m } from '../../../engine/src/messages/index.ts';
import { get, post, type ReviewData } from '../api.ts';
import type { ScreenProps } from '../App.tsx';
import { Button, Card, ErrorBox, ExternalLink, Modal, Notice, Output, StatusBadge, useAction, usePolling } from '../ui.tsx';

function Diff({ text }: { text: string }) {
  return (
    <div className="diff">
      {text.split('\n').map((line, i) => {
        const cls = line.startsWith('diff --git') ? 'file' : line.startsWith('@@') ? 'hunk' : line.startsWith('+') && !line.startsWith('+++') ? 'add' : line.startsWith('-') && !line.startsWith('---') ? 'del' : '';
        return (
          <div key={i} className={cls}>
            {line || ' '}
          </div>
        );
      })}
    </div>
  );
}

export function ReviewScreen({ view, refresh, go, expert, taskId }: ScreenProps & { taskId: string }) {
  const t = m().review;
  const { data: review, error, reload } = usePolling(() => get<ReviewData>(`/api/tasks/${taskId}/review`), 4000, [taskId]);
  const [showDiff, setShowDiff] = useState(expert);
  const [confirming, setConfirming] = useState(false);
  const [sendingBack, setSendingBack] = useState(false);
  const [note, setNote] = useState('');
  const [checked, setChecked] = useState<Record<number, boolean>>({});
  const [done, setDone] = useState<string | null>(null);
  const action = useAction();

  if (!review) return error ? <ErrorBox error={error} /> : <p className="muted">{m().common.working}</p>;
  const record = review.record;
  const verification = review.verification;
  const simulated = record?.tool === 'mock';
  const sprintId = view.status?.tasks.find((x) => x.id === taskId)?.sprintId;

  const approve = async () => {
    const ok = await action.run(async () => {
      // The explicit human decision: this request is only ever sent from this button.
      await post(`/api/tasks/${taskId}/merge`, { confirmed: true });
      await reload();
      await refresh();
    });
    setConfirming(false);
    if (ok) {
      setDone(t.approved);
      go('sprint', { sprintId });
    }
  };
  const sendBack = async () => {
    const ok = await action.run(async () => {
      await post(`/api/tasks/${taskId}/send-back`, { note });
      await reload();
      await refresh();
    });
    if (ok) {
      setSendingBack(false);
      go('sprint', { sprintId });
    }
  };

  return (
    <div className="narrow stack">
      <div>
        <Button kind="ghost" onClick={() => go('sprint', { sprintId })}>
          ← {t.back}
        </Button>
      </div>
      <div className="page-head">
        <div className="row">
          <h1>{t.title(taskId)}</h1>
          <StatusBadge status={review.status} plain={!expert} />
        </div>
        <p>{review.task.title}</p>
      </div>
      <ErrorBox error={action.error} onDismiss={() => action.setError(null)} />
      {done && <Notice tone="ok">{done}</Notice>}
      {record?.needsAttention && <Notice tone="warn">{record.needsAttention}</Notice>}
      {simulated && <Notice tone="warn">{t.simulated}</Notice>}
      {verification?.outsideOwnershipFiles && verification.outsideOwnershipFiles.length > 0 && (
        <Notice tone="warn">
          <div>
            <strong>{t.repairFiles}</strong>
            <ul>{verification.outsideOwnershipFiles.map((f) => <li key={f} className="mono">{f}</li>)}</ul>
          </div>
        </Notice>
      )}

      <Card title={t.summary}>
        <p className="summary-text">{review.summary ?? t.summaryMissing}</p>
      </Card>

      <Card title={t.checks} tone={verification ? (verification.passed ? 'ok' : 'bad') : 'plain'}>
        {verification ? (
          <>
            <p className="next-step">{verification.passed ? `✓ ${t.checksPassed}` : `✗ ${t.checksFailed}`}</p>
            <ul className="checklist">
              {verification.checks.map((c, i) => (
                <li key={i}>
                  <span className={c.passed ? 'check-ok' : 'check-bad'}>{c.passed ? '✓' : '✗'}</span>
                  <span>
                    {t.checkNames[c.name]}
                    {(expert || !c.passed) && <div className="muted">{c.detail}</div>}
                  </span>
                </li>
              ))}
            </ul>
            {expert && (
              <>
                <p className="muted">
                  {t.command}: <code>{verification.command}</code> · exit {verification.exitCode ?? '–'} · {(verification.durationMs / 1000).toFixed(1)} s
                </p>
                {verification.outputTail && (
                  <>
                    <div className="section-title">{t.output}</div>
                    <Output text={verification.outputTail} follow={false} maxHeight={220} />
                  </>
                )}
              </>
            )}
          </>
        ) : (
          <p className="muted">{m().common.notAvailable}</p>
        )}
      </Card>

      <Card title={t.humanChecks} tone={review.criteriaNeedingHuman.length ? 'warn' : 'plain'}>
        {review.criteriaNeedingHuman.length ? (
          <>
            <p className="muted">{t.humanChecksHint}</p>
            <ul className="checklist">
              {review.criteriaNeedingHuman.map((c, i) => (
                <li key={i}>
                  <input type="checkbox" checked={checked[i] ?? false} onChange={(e) => setChecked({ ...checked, [i]: e.target.checked })} id={`hc-${i}`} />
                  <label htmlFor={`hc-${i}`}>{c.text}</label>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p>{t.humanChecksNone}</p>
        )}
        {expert && verification && verification.criteria.some((c) => c.status === 'covered_by_checks') && (
          <>
            <div className="section-title">{t.covered}</div>
            <ul>
              {verification.criteria
                .filter((c) => c.status === 'covered_by_checks')
                .map((c, i) => (
                  <li key={i}>{c.text}</li>
                ))}
            </ul>
          </>
        )}
      </Card>

      <Card
        title={t.diff}
        actions={
          <div className="row">
            {review.prUrl && /^https?:/.test(review.prUrl) && <ExternalLink href={review.prUrl}>{t.openOnGitHub}</ExternalLink>}
            <Button size="small" onClick={() => setShowDiff(!showDiff)}>
              {showDiff ? t.hideDiff : t.showDiff}
            </Button>
          </div>
        }
      >
        {review.prUrl && !/^https?:/.test(review.prUrl) && <p className="muted">{t.prPractice}</p>}
        {expert && review.diffStat && <Output text={review.diffStat} follow={false} maxHeight={160} />}
        {showDiff && (review.diff ? <Diff text={review.diff} /> : <p className="muted">{t.diffEmpty}</p>)}
        {showDiff && review.diffTruncated && <p className="muted">{t.diffTruncated}</p>}
      </Card>

      {expert && record?.agentReport && (
        <Card title={t.agentReport}>
          <p className="pre-wrap muted">{record.agentReport}</p>
        </Card>
      )}

      {review.status === 'AWAITING_REVIEW' && (
        <Card tone="info">
          {!review.canMerge && (
            <Notice tone="bad">
              <div>
                <strong>{t.cannotMerge}</strong>
                <ul>{review.mergeBlockers.map((b, i) => <li key={i}>{b}</li>)}</ul>
              </div>
            </Notice>
          )}
          <div className="row">
            <Button kind="primary" size="large" disabled={!review.canMerge} onClick={() => setConfirming(true)}>
              {t.approve}
            </Button>
            <Button size="large" onClick={() => setSendingBack(true)}>
              {t.sendBack}
            </Button>
          </div>
          <p className="muted" style={{ marginTop: 10, marginBottom: 0 }}>
            {t.neverAuto}
          </p>
        </Card>
      )}

      {confirming && (
        <Modal
          title={t.approveTitle}
          onClose={() => setConfirming(false)}
          footer={
            <>
              <Button onClick={() => setConfirming(false)}>{m().common.cancel}</Button>
              <Button kind="primary" onClick={approve} busyLabel={t.approving}>
                {t.approveConfirm}
              </Button>
            </>
          }
        >
          <p>{t.approveBody}</p>
        </Modal>
      )}
      {sendingBack && (
        <Modal
          title={t.sendBackTitle}
          onClose={() => setSendingBack(false)}
          footer={
            <>
              <Button onClick={() => setSendingBack(false)}>{m().common.cancel}</Button>
              <Button kind="primary" onClick={sendBack} disabled={!note.trim()}>
                {t.sendBackConfirm}
              </Button>
            </>
          }
        >
          <p className="muted">{t.sendBackHint}</p>
          <ErrorBox error={action.error} />
          <textarea value={note} placeholder={t.sendBackPlaceholder} onChange={(e) => setNote(e.target.value)} autoFocus />
        </Modal>
      )}
    </div>
  );
}
