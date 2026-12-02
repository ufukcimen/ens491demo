/**
 * Credential storage. Secrets live only on this machine, outside the
 * repository and outside the state files:
 *   - macOS: the login keychain (through /usr/bin/security)
 *   - Linux: the desktop keyring (through secret-tool), when available
 *   - otherwise: `<home>/secrets.json`, readable by the owner only (mode 0600)
 * Values are never returned to the UI and never written to logs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { UserError } from './errors.ts';
import { exec, resolveExecutable } from './util/exec.ts';
import { readJsonIfExists, writeJsonAtomic } from './util/fs.ts';

export const SECRET_NAMES = ['github-token', 'anthropic-api-key', 'openai-api-key'] as const;
export type SecretName = (typeof SECRET_NAMES)[number];

export interface SecretStore {
  readonly kind: string;
  get(name: SecretName): Promise<string | null>;
  set(name: SecretName, value: string): Promise<void>;
  delete(name: SecretName): Promise<void>;
}

export function isSecretName(name: string): name is SecretName {
  return (SECRET_NAMES as readonly string[]).includes(name);
}

/** Tokens and API keys are printable ASCII without spaces or quotes. Anything else is a paste mistake. */
export function normaliseSecret(value: string): string {
  const v = value.trim();
  if (!v) throw new UserError('EMPTY_SECRET', 'The value is empty.');
  if (!/^[\x21-\x7E]+$/.test(v) || /["'\\`]/.test(v)) {
    throw new UserError('INVALID_SECRET', 'The value contains spaces or characters that cannot be part of a token or key. Paste only the token itself.');
  }
  if (v.length > 512) throw new UserError('INVALID_SECRET', 'The value is too long to be a token or key.');
  return v;
}

export class MemorySecretStore implements SecretStore {
  readonly kind = 'memory';
  private readonly values = new Map<SecretName, string>();
  constructor(initial: Partial<Record<SecretName, string>> = {}) {
    for (const [k, v] of Object.entries(initial)) if (v) this.values.set(k as SecretName, v);
  }
  async get(name: SecretName) {
    return this.values.get(name) ?? null;
  }
  async set(name: SecretName, value: string) {
    this.values.set(name, normaliseSecret(value));
  }
  async delete(name: SecretName) {
    this.values.delete(name);
  }
}

export class FileSecretStore implements SecretStore {
  readonly kind = 'file';
  readonly file: string;
  constructor(homeDir: string) {
    this.file = path.join(homeDir, 'secrets.json');
  }
  private read(): Partial<Record<SecretName, string>> {
    return readJsonIfExists<Partial<Record<SecretName, string>>>(this.file) ?? {};
  }
  async get(name: SecretName) {
    return this.read()[name] ?? null;
  }
  async set(name: SecretName, value: string) {
    const data = this.read();
    data[name] = normaliseSecret(value);
    writeJsonAtomic(this.file, data, 0o600);
  }
  async delete(name: SecretName) {
    const data = this.read();
    if (!(name in data)) return;
    delete data[name];
    if (Object.keys(data).length === 0) fs.rmSync(this.file, { force: true });
    else writeJsonAtomic(this.file, data, 0o600);
  }
}

const SERVICE = 'ai-delivery-platform';

/** macOS keychain through the `security` tool. The secret is passed on stdin, never as an argument. */
export class MacKeychainStore implements SecretStore {
  readonly kind = 'keychain';
  constructor(
    private readonly securityPath: string,
    private readonly account: string,
  ) {}
  async get(name: SecretName) {
    const r = await exec(this.securityPath, ['find-generic-password', '-a', this.account, '-s', `${SERVICE}:${name}`, '-w'], { timeoutMs: 10_000 });
    if (r.code !== 0) return null;
    const v = r.stdout.replace(/\r?\n$/, '');
    return v || null;
  }
  async set(name: SecretName, value: string) {
    const v = normaliseSecret(value);
    // `security -i` reads commands from stdin, which keeps the secret out of the process list.
    const r = await exec(this.securityPath, ['-i'], {
      input: `add-generic-password -U -a "${this.account}" -s "${SERVICE}:${name}" -w "${v}"\n`,
      timeoutMs: 10_000,
    });
    if (r.code !== 0 || (await this.get(name)) !== v) throw new Error('keychain write failed');
  }
  async delete(name: SecretName) {
    await exec(this.securityPath, ['delete-generic-password', '-a', this.account, '-s', `${SERVICE}:${name}`], { timeoutMs: 10_000 });
  }
}

/** Linux desktop keyring through `secret-tool` (libsecret). The secret is passed on stdin. */
export class SecretToolStore implements SecretStore {
  readonly kind = 'keyring';
  constructor(private readonly toolPath: string) {}
  async get(name: SecretName) {
    const r = await exec(this.toolPath, ['lookup', 'service', SERVICE, 'name', name], { timeoutMs: 10_000 });
    return r.code === 0 && r.stdout ? r.stdout.replace(/\r?\n$/, '') : null;
  }
  async set(name: SecretName, value: string) {
    const v = normaliseSecret(value);
    const r = await exec(this.toolPath, ['store', '--label', `${SERVICE} ${name}`, 'service', SERVICE, 'name', name], { input: v, timeoutMs: 10_000 });
    if (r.code !== 0) throw new Error('keyring write failed');
  }
  async delete(name: SecretName) {
    await exec(this.toolPath, ['clear', 'service', SERVICE, 'name', name], { timeoutMs: 10_000 });
  }
}

/** Uses the OS store when it works and falls back to the owner-only file when it does not. */
export class FallbackSecretStore implements SecretStore {
  constructor(
    private readonly primary: SecretStore,
    private readonly fallback: SecretStore,
  ) {}
  get kind() {
    return `${this.primary.kind}+${this.fallback.kind}`;
  }
  async get(name: SecretName) {
    return (await this.primary.get(name).catch(() => null)) ?? (await this.fallback.get(name));
  }
  async set(name: SecretName, value: string) {
    try {
      await this.primary.set(name, value);
      await this.fallback.delete(name);
    } catch (e) {
      if (e instanceof UserError) throw e;
      await this.fallback.set(name, value);
    }
  }
  async delete(name: SecretName) {
    await this.primary.delete(name).catch(() => undefined);
    await this.fallback.delete(name);
  }
}

export function createSecretStore(homeDir: string, env: NodeJS.ProcessEnv = process.env): SecretStore {
  const file = new FileSecretStore(homeDir);
  const mode = env.AIDP_SECRET_STORE ?? 'auto';
  if (mode === 'file') return file;
  if (process.platform === 'darwin') {
    const security = resolveExecutable('/usr/bin/security', env) ?? resolveExecutable('security', env);
    if (security) return new FallbackSecretStore(new MacKeychainStore(security, env.USER ?? 'aidp'), file);
  }
  if (process.platform === 'linux') {
    const tool = resolveExecutable('secret-tool', env);
    if (tool) return new FallbackSecretStore(new SecretToolStore(tool), file);
  }
  return file;
}

export async function storedSecretValues(store: SecretStore): Promise<string[]> {
  const out: string[] = [];
  for (const name of SECRET_NAMES) {
    const v = await store.get(name).catch(() => null);
    if (v) out.push(v);
  }
  return out;
}

export async function secretPresence(store: SecretStore): Promise<Record<SecretName, boolean>> {
  const out = {} as Record<SecretName, boolean>;
  for (const name of SECRET_NAMES) out[name] = (await store.get(name).catch(() => null)) !== null;
  return out;
}
