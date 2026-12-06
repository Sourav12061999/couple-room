import { AuthRequiredError, type WatchApi } from './api.ts';
import { Observable } from './observable.ts';
import type { Account, Invitation, RoomUser } from './protocol.ts';
import type { RoomSession } from './room-session.ts';

// Sign-in, pairing, and the entry point into the room. Mirrors
// apple/Sources/AccountModel.swift.

export interface SecureStore {
  read(key: string): Promise<string | null>;
  write(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export type CreateRoom = (args: { token: string; pairId: string; me: RoomUser; partner: RoomUser; deviceId: string }) => RoomSession;

export interface AccountStoreOptions {
  api: WatchApi;
  store: SecureStore;
  createRoom: CreateRoom;
  newId: () => string;
  showDebugCode: boolean;
}

const deviceKey = 'roomDevice';

export class AccountStore extends Observable {
  account: Account | null = null;
  room: RoomSession | null = null;
  pendingEmail: string | null = null;
  localCode: string | null = null;
  busy = false;
  restoring = true;
  error: string | null = null;

  private token: string | null = null;
  private readonly api: WatchApi;
  private readonly store: SecureStore;
  private readonly createRoom: CreateRoom;
  private readonly newId: () => string;
  private readonly showDebugCode: boolean;

  constructor(options: AccountStoreOptions) {
    super();
    this.api = options.api;
    this.store = options.store;
    this.createRoom = options.createRoom;
    this.newId = options.newId;
    this.showDebugCode = options.showDebugCode;
  }

  private get sessionKey(): string { return `session:${this.api.base}`; }

  async restore(): Promise<void> {
    try {
      if (this.token === null) this.token = await this.store.read(this.sessionKey);
      await this.refresh();
    } finally {
      this.restoring = false;
      this.changed();
    }
  }

  async sendCode(email: string): Promise<void> {
    await this.perform(async () => {
      const cleaned = email.trim();
      const reply = await this.api.request<{ sent: boolean; debugCode?: string }>('v1/auth/code', { method: 'POST', body: { email: cleaned } });
      this.pendingEmail = cleaned;
      this.localCode = this.showDebugCode ? reply.debugCode ?? null : null;
    });
  }

  changeEmail(): void {
    this.pendingEmail = null;
    this.localCode = null;
    this.error = null;
    this.changed();
  }

  async confirmCode(code: string): Promise<void> {
    const email = this.pendingEmail;
    if (!email) return;
    await this.perform(async () => {
      const signedIn = await this.api.request<{ token: string; user: RoomUser }>('v1/auth/verify', { method: 'POST', body: { email, code } });
      this.localCode = null;
      this.token = signedIn.token;
      await this.store.write(this.sessionKey, signedIn.token);
      this.pendingEmail = null;
      await this.loadAccount(signedIn.token);
    });
  }

  async refresh(): Promise<void> {
    const token = this.token;
    if (!token) return;
    await this.perform(() => this.loadAccount(token));
  }

  invite(email: string): Promise<void> {
    return this.accountMutation('v1/pair/invite', 'POST', { email: email.trim() });
  }

  answer(invitation: Invitation, accept: boolean): Promise<void> {
    return this.accountMutation(accept ? 'v1/pair/accept' : 'v1/pair/decline', 'POST', { id: invitation.id });
  }

  unpair(): Promise<void> {
    return this.accountMutation('v1/pair', 'DELETE');
  }

  async signOut(): Promise<void> {
    const token = this.token;
    if (!token) return;
    await this.perform(async () => {
      await this.api.request('v1/auth/sign-out', { method: 'POST', token });
      await this.removeSession();
    });
  }

  async deleteAccount(): Promise<void> {
    const token = this.token;
    if (!token) return;
    await this.perform(async () => {
      await this.api.request('v1/account', { method: 'DELETE', token });
      await this.removeSession();
    });
  }

  async enterRoom(): Promise<void> {
    const token = this.token;
    const account = this.account;
    if (!token || !account?.partner || !account.pairId || this.room) return;
    let deviceId = await this.store.read(deviceKey);
    if (!deviceId) {
      deviceId = this.newId();
      await this.store.write(deviceKey, deviceId);
    }
    if (this.room) return;
    const room = this.createRoom({ token, pairId: account.pairId, me: account.user, partner: account.partner, deviceId });
    this.room = room;
    room.open();
    this.changed();
  }

  async leaveRoom(): Promise<void> {
    const current = this.room;
    if (!current) return;
    if (!(await current.prepareToLeave()) || this.room !== current) return;
    current.close();
    this.room = null;
    this.changed();
    await this.refresh();
  }

  private async loadAccount(token: string): Promise<void> {
    this.account = await this.api.request<Account>('v1/account', { token });
  }

  private async accountMutation(path: string, method: string, body?: Record<string, string>): Promise<void> {
    const token = this.token;
    if (!token) return;
    await this.perform(async () => {
      await this.api.request(path, { method, token, body });
      await this.loadAccount(token);
    });
  }

  private async removeSession(): Promise<void> {
    this.room?.close();
    this.room = null;
    this.account = null;
    this.token = null;
    await this.store.remove(this.sessionKey);
  }

  private async perform(action: () => Promise<void>): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.error = null;
    this.changed();
    try {
      await action();
    } catch (error) {
      if (error instanceof AuthRequiredError) {
        if (this.token !== null) {
          await this.removeSession();
          this.error = 'Your sign-in session ended. Enter your email to continue.';
        } else {
          this.error = 'That code didn’t work. Check it or request a new code.';
        }
      } else {
        this.error = error instanceof Error && error.message ? error.message : 'Something went wrong. Try again.';
      }
    } finally {
      this.busy = false;
      this.changed();
    }
  }
}
