/** Small shared building blocks of the UI. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { m } from '../../engine/src/messages/index.ts';
import { ApiError, type TaskStatus, type ValidationIssue } from './api.ts';

export function Button(props: {
  children: ReactNode;
  onClick?: () => unknown;
  kind?: 'primary' | 'secondary' | 'danger' | 'ghost';
  disabled?: boolean;
  title?: string;
  size?: 'normal' | 'small' | 'large';
  busyLabel?: string;
}) {
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);
  const click = async () => {
    if (!props.onClick || busy) return;
    const result = props.onClick();
    if (result instanceof Promise) {
      setBusy(true);
      try {
        await result;
      } finally {
        if (alive.current) setBusy(false);
      }
    }
  };
  return (
    <button className={`btn btn-${props.kind ?? 'secondary'} btn-${props.size ?? 'normal'}`} disabled={props.disabled || busy} title={props.title} onClick={click}>
      {busy ? (props.busyLabel ?? m().common.working) : props.children}
    </button>
  );
}

export function Card(props: { title?: ReactNode; children: ReactNode; tone?: 'plain' | 'info' | 'warn' | 'ok' | 'bad'; actions?: ReactNode; className?: string }) {
  return (
    <section className={`card card-${props.tone ?? 'plain'} ${props.className ?? ''}`}>
      {(props.title || props.actions) && (
        <header className="card-head">
          {props.title && <h3>{props.title}</h3>}
          {props.actions && <div className="card-actions">{props.actions}</div>}
        </header>
      )}
      {props.children}
    </section>
  );
}

export function StatusBadge(props: { status: TaskStatus; plain?: boolean }) {
  return <span className={`badge status-${props.status}`}>{props.plain ? m().statusPlain[props.status] : m().status[props.status]}</span>;
}

export function Pill(props: { tone: 'ok' | 'warn' | 'bad' | 'info' | 'muted'; children: ReactNode; title?: string }) {
  return (
    <span className={`pill pill-${props.tone}`} title={props.title}>
      {props.children}
    </span>
  );
}

export function Modal(props: { title: string; children: ReactNode; onClose: () => void; footer?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && props.onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props.onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className={`modal ${props.wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={props.title}>
        <header className="modal-head">
          <h3>{props.title}</h3>
          <button className="icon-btn" onClick={props.onClose} aria-label={m().common.close}>
            ×
          </button>
        </header>
        <div className="modal-body">{props.children}</div>
        {props.footer && <footer className="modal-foot">{props.footer}</footer>}
      </div>
    </div>
  );
}

export function ExternalLink(props: { href: string; children: ReactNode }) {
  // practice:// addresses are not real links.
  if (!/^https?:\/\//.test(props.href)) return <span className="muted">{props.children}</span>;
  return (
    <a href={props.href} target="_blank" rel="noreferrer noopener">
      {props.children} ↗
    </a>
  );
}

export function ErrorBox(props: { error: unknown; onDismiss?: () => void }) {
  if (!props.error) return null;
  const e = props.error;
  const message = e instanceof Error ? e.message : String(e);
  const issues: ValidationIssue[] | null = e instanceof ApiError ? e.issues : null;
  return (
    <div className="notice notice-bad" role="alert">
      <div className="notice-body">
        {issues?.length ? (
          <>
            <strong>{message.split('\n')[0]}</strong>
            <ul>
              {issues.map((i, n) => (
                <li key={n}>{i.message}</li>
              ))}
            </ul>
          </>
        ) : (
          <span className="pre-wrap">{message}</span>
        )}
      </div>
      {props.onDismiss && (
        <button className="icon-btn" onClick={props.onDismiss} aria-label={m().common.close}>
          ×
        </button>
      )}
    </div>
  );
}

export function Notice(props: { tone: 'info' | 'ok' | 'warn' | 'bad'; children: ReactNode }) {
  return <div className={`notice notice-${props.tone}`}>{props.children}</div>;
}

export function Output(props: { text: string; maxHeight?: number; follow?: boolean }) {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (props.follow !== false && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [props.text, props.follow]);
  return (
    <pre ref={ref} className="output" style={{ maxHeight: props.maxHeight ?? 260 }}>
      {/* Addresses in tool output (sign-in pages) are clickable. */}
      {(props.text || ' ').split(/(https?:\/\/[^\s"'<>)]+)/g).map((part, i) =>
        i % 2 === 1 ? (
          <a key={i} href={part} target="_blank" rel="noreferrer noopener">
            {part}
          </a>
        ) : (
          part
        ),
      )}
    </pre>
  );
}

export function Field(props: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{props.label}</span>
      {props.children}
      {props.hint && <span className="field-hint">{props.hint}</span>}
    </label>
  );
}

export function Choice<T extends string>(props: { value: T; onChange: (v: T) => void; options: { value: T; label: string; hint?: string }[]; name: string }) {
  return (
    <div className="choice" role="radiogroup">
      {props.options.map((o) => (
        <label key={o.value} className={`choice-item ${props.value === o.value ? 'is-selected' : ''}`}>
          <input type="radio" name={props.name} checked={props.value === o.value} onChange={() => props.onChange(o.value)} />
          <span>
            <strong>{o.label}</strong>
            {o.hint && <small>{o.hint}</small>}
          </span>
        </label>
      ))}
    </div>
  );
}

export function Segmented<T extends string>(props: { value: T; onChange: (v: T) => void; options: { value: T; label: string; title?: string }[] }) {
  return (
    <div className="segmented" role="tablist">
      {props.options.map((o) => (
        <button key={o.value} role="tab" aria-label={o.label} aria-selected={props.value === o.value} className={props.value === o.value ? 'is-active' : ''} title={o.title} onClick={() => props.onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Runs an async action and keeps its error for display. */
export function useAction() {
  const [error, setError] = useState<unknown>(null);
  const run = async (fn: () => Promise<unknown>): Promise<boolean> => {
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(e);
      return false;
    }
  };
  return { error, setError, run };
}

/** Calls `load` now and then every `ms` milliseconds while mounted. */
export function usePolling<T>(load: () => Promise<T>, ms: number, deps: unknown[]): { data: T | null; error: unknown; reload: () => Promise<void> } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  const reload = async () => {
    try {
      setData(await loadRef.current());
      setError(null);
    } catch (e) {
      setError(e);
    }
  };
  useEffect(() => {
    let alive = true;
    setData(null);
    const tick = async () => {
      try {
        const d = await loadRef.current();
        if (alive) {
          setData(d);
          setError(null);
        }
      } catch (e) {
        if (alive) setError(e);
      }
    };
    void tick();
    const timer = setInterval(tick, ms);
    return () => {
      alive = false;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, error, reload };
}
