/**
 * Credential storage. Secrets live only on this machine, outside the
 * repository and outside the state files:
 *   - macOS: the login keychain (through /usr/bin/security)
 *   - Linux: the desktop keyring (through secret-tool), when available
 *   - Windows: `<home>/secrets.dpapi.json`, encrypted by Windows for the signed-in user
 *   - otherwise: `<home>/secrets.json`, readable by the owner only (mode 0600)
 * Values are never returned to the UI and never written to logs.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UserError } from './errors.ts';
import { exec, resolveExecutable } from './util/exec.ts';
import { readJsonIfExists, writeJsonAtomic } from './util/fs.ts';
import { isWindows, systemProgram } from './util/windows.ts';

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
    if (isWindows) await restrictToCurrentUser(this.file);
  }
  async delete(name: SecretName) {
    const data = this.read();
    if (!(name in data)) return;
    delete data[name];
    if (Object.keys(data).length === 0) fs.rmSync(this.file, { force: true });
    else {
      writeJsonAtomic(this.file, data, 0o600);
      if (isWindows) await restrictToCurrentUser(this.file);
    }
  }
}

/** The Windows counterpart of mode 0600: inherited access is removed and only the current user keeps access. */
async function restrictToCurrentUser(file: string): Promise<void> {
  const r = await exec(systemProgram('icacls.exe'), [file, '/inheritance:r', '/grant:r', `${os.userInfo().username}:F`], { timeoutMs: 10_000 });
  if (r.code !== 0) {
    fs.rmSync(file, { force: true });
    throw new UserError('SECRET_STORE_FAILED', `The credential was not saved: access to ${file} could not be limited to your Windows account.`);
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

/**
 * Windows: each value is encrypted by Windows itself (DPAPI) so that only the
 * signed-in user on this computer can read it, and stored in a file. Windows
 * offers this to scripts through PowerShell; the value travels on stdin and
 * stdout, never as an argument.
 */
export class DpapiSecretStore implements SecretStore {
  readonly kind = 'Windows data protection';
  readonly file: string;
  /** Starting PowerShell takes up to a second, so a value is decrypted once per run of the app. */
  private readonly decrypted = new Map<string, string>();
  constructor(
    homeDir: string,
    private readonly powershellPath: string,
  ) {
    this.file = path.join(homeDir, 'secrets.dpapi.json');
  }
  private read(): Partial<Record<SecretName, string>> {
    return readJsonIfExists<Partial<Record<SecretName, string>>>(this.file) ?? {};
  }
  private async convert(direction: 'Protect' | 'Unprotect', value: string): Promise<string> {
    const [decode, encode] =
      direction === 'Protect'
        ? ['[Text.Encoding]::UTF8.GetBytes($text)', '[Convert]::ToBase64String($out)']
        : ['[Convert]::FromBase64String($text)', '[Text.Encoding]::UTF8.GetString($out)'];
    const script = [
      "$ErrorActionPreference = 'Stop'",
      // Not Add-Type: started from PowerShell 7, Windows PowerShell can fail to find its own commands.
      "[void][Reflection.Assembly]::LoadWithPartialName('System.Security')",
      '$text = [Console]::In.ReadToEnd().Trim()',
      `$out = [Security.Cryptography.ProtectedData]::${direction}(${decode}, $null, 'CurrentUser')`,
      `[Console]::Out.Write(${encode})`,
    ].join('; ');
    const r = await exec(this.powershellPath, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { input: value, timeoutMs: 30_000 });
    const out = r.stdout.trim();
    if (r.code !== 0 || !out) throw new Error(`Windows data protection failed (${direction})`);
    return out;
  }
  async get(name: SecretName) {
    const blob = this.read()[name];
    if (!blob) return null;
    const known = this.decrypted.get(blob);
    if (known) return known;
    const value = await this.convert('Unprotect', blob);
    this.decrypted.set(blob, value);
    return value;
  }
  async set(name: SecretName, value: string) {
    const v = normaliseSecret(value);
    const blob = await this.convert('Protect', v);
    // Reading it back proves it can be used later, before any older copy is dropped.
    if ((await this.convert('Unprotect', blob)) !== v) throw new Error('Windows data protection returned a different value');
    writeJsonAtomic(this.file, { ...this.read(), [name]: blob });
    this.decrypted.set(blob, v);
  }
  async delete(name: SecretName) {
    const data = this.read();
    if (!(name in data)) return;
    delete data[name];
    this.decrypted.clear();
    if (Object.keys(data).length === 0) fs.rmSync(this.file, { force: true });
    else writeJsonAtomic(this.file, data);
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
  if (isWindows) {
    const powershell = systemProgram('WindowsPowerShell', 'v1.0', 'powershell.exe');
    if (fs.existsSync(powershell)) return new FallbackSecretStore(new DpapiSecretStore(homeDir, powershell), file);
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
