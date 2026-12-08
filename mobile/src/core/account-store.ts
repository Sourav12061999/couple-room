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

// pairId and partner are null for a room of your own, before pairing.
export type CreateRoom = (args: { token: string; pairId: string | null; me: RoomUser; partner: RoomUser | null; deviceId: string }) => RoomSession;

export interface AccountStoreOptions {
  api: WatchApi;
  store: SecureStore;
  createRoom: CreateRoom;
  newId: () => string;
  showDebugCode: boolean;
  now?: () => number;
}

const deviceKey = 'roomDevice';
// A sign-in code lasts ten minutes, so the email it was sent to is worth
// keeping for as long when the app is closed to look it up.
const codeLifetimeMs = 10 * 60_000;

export class AccountStore extends Observable {
  account: Account | null = null;
  room: RoomSession | null = null;
  pendingEmail: string | null = null;
  localCode: string | null = null;
  busy = false;
  restoring = true;
  error: string | null = null;

  private token: string | null = null;
  private entering: Promise<void> | null = null;
  private readonly api: WatchApi;
  private readonly store: SecureStore;
  private readonly createRoom: CreateRoom;
  private readonly newId: () => string;
  private readonly showDebugCode: boolean;
  private readonly now: () => number;
  private reconnecting = false;

  constructor(options: AccountStoreOptions) {
    super();
    this.api = options.api;
    this.store = options.store;
    this.createRoom = options.createRoom;
    this.newId = options.newId;
    this.showDebugCode = options.showDebugCode;
    this.now = options.now ?? Date.now;
  }

  private get sessionKey(): string { return `session:${this.api.base}`; }
  private get pendingKey(): string { return `pending:${this.api.base}`; }

  // A sign-in is saved on this device. Until the account loads, the app waits
  // for the connection instead of asking for the email again.
  get hasSession(): boolean { return this.token !== null; }

  // Home is the room: once the account loads, the app opens it.
  async restore(): Promise<void> {
    try {
      if (this.token === null) this.token = await this.saved(this.sessionKey);
      if (this.token === null) {
        await this.restorePendingEmail();
        return;
      }
      await this.refresh();
      if (this.account) await this.enterRoom();
    } finally {
      this.restoring = false;
      this.changed();
    }
  }

  // Tries again after a saved sign-in couldn't reach the server, such as a
  // launch with no signal. It stays quiet and never signs anyone out for being
  // offline; only the server saying the session ended does that.
  async reconnect(): Promise<void> {
    const token = this.token;
    if (!token || this.account || this.busy || this.reconnecting) return;
    this.reconnecting = true;
    try {
      const account = await this.api.request<Account>('v1/account', { token });
      if (this.token !== token || this.account) return;
      this.account = account;
      this.error = null;
      this.changed();
      await this.enterRoom();
    } catch (error) {
      if (error instanceof AuthRequiredError && this.token === token) {
        await this.removeSession();
        this.error = 'Your sign-in session ended. Enter your email to continue.';
        this.changed();
      }
    } finally {
      this.reconnecting = false;
    }
  }

  // Drops the sign-in on this device without asking the server, for when the
  // server can't be reached and there is no other way out of waiting.
  async forgetSession(): Promise<void> {
    await this.removeSession();
    this.error = null;
    this.changed();
  }

  // A store that fails to read, such as a Keystore that lost its key after a
  // restore, is the same as nothing saved: sign in again.
  private async saved(key: string): Promise<string | null> {
    try {
      return await this.store.read(key);
    } catch {
      return null;
    }
  }

  private async restorePendingEmail(): Promise<void> {
    const raw = await this.saved(this.pendingKey);
    if (!raw) return;
    try {
      const { email, at } = JSON.parse(raw) as { email?: unknown; at?: unknown };
      if (typeof email === 'string' && typeof at === 'number' && this.now() - at < codeLifetimeMs) this.pendingEmail = email;
      else await this.forget(this.pendingKey);
    } catch {
      await this.forget(this.pendingKey);
    }
  }

  private async forget(key: string): Promise<void> {
    try {
      await this.store.remove(key);
    } catch {
      // Nothing to clean up if the store can't be reached.
    }
  }

  async sendCode(email: string): Promise<void> {
    await this.perform(async () => {
      const cleaned = email.trim();
      const reply = await this.api.request<{ sent: boolean; debugCode?: string }>('v1/auth/code', { method: 'POST', body: { email: cleaned } });
      this.pendingEmail = cleaned;
      this.localCode = this.showDebugCode ? reply.debugCode ?? null : null;
      try {
        await this.store.write(this.pendingKey, JSON.stringify({ email: cleaned, at: this.now() }));
      } catch {
        // The code screen still works; it just won't survive closing the app.
      }
    });
  }

  changeEmail(): void {
    this.pendingEmail = null;
    this.localCode = null;
    this.error = null;
    this.changed();
    void this.forget(this.pendingKey);
  }

  async confirmCode(code: string): Promise<void> {
    const email = this.pendingEmail;
    if (!email) return;
    await this.perform(async () => {
      const signedIn = await this.api.request<{ token: string; user: RoomUser }>('v1/auth/verify', { method: 'POST', body: { email, code } });
      this.localCode = null;
      this.token = signedIn.token;
      try {
        await this.store.write(this.sessionKey, signedIn.token);
      } catch {
        // Signed in for now even if this device can't keep it for next time.
      }
      this.pendingEmail = null;
      await this.forget(this.pendingKey);
      await this.loadAccount(signedIn.token);
    });
    if (this.account) await this.enterRoom();
  }

  async refresh(): Promise<void> {
    const token = this.token;
    if (!token) return;
    await this.perform(() => this.loadAccount(token));
  }

  // A background check for invitations and a partner accepting, without the
  // busy state or error messages that a tapped refresh shows.
  async refreshQuietly(): Promise<void> {
    const token = this.token;
    if (!token || this.busy) return;
    try {
      await this.loadAccount(token);
      this.changed();
    } catch {
      // The next check or action reports a real problem.
    }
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

  // Opens the shared room, or a room of your own before your partner joins.
  enterRoom(): Promise<void> {
    this.entering ??= this.openRoom().finally(() => { this.entering = null; });
    return this.entering;
  }

  private async openRoom(): Promise<void> {
    const token = this.token;
    const account = this.account;
    if (!token || !account || this.room) return;
    let deviceId = await this.saved(deviceKey);
    if (!deviceId) {
      deviceId = this.newId();
      try {
        await this.store.write(deviceKey, deviceId);
      } catch {
        // This session uses the new ID; the next launch makes another.
      }
    }
    if (this.room || this.token !== token || this.account !== account) return;
    const paired = account.partner !== null && account.pairId !== null;
    const room = this.createRoom({
      token, pairId: paired ? account.pairId : null, me: account.user, partner: paired ? account.partner : null, deviceId,
    });
    room.onPaired = () => { void this.moveRoom(room); };
    room.onEnded = () => { void this.moveRoom(room); };
    this.room = room;
    room.open();
    this.changed();
  }

  // The pair changed (your partner accepted, or one of you ended it): leave
  // this room for the one that matches the account now.
  private async moveRoom(from: RoomSession): Promise<void> {
    if (this.room !== from) return;
    from.close();
    this.room = null;
    this.changed();
    const token = this.token;
    if (!token) return;
    try {
      this.account = await this.api.request<Account>('v1/account', { token });
    } catch (error) {
      if (error instanceof AuthRequiredError) {
        await this.removeSession();
        this.error = 'Your sign-in session ended. Enter your email to continue.';
        this.changed();
        return;
      }
      // enterRoom below opens the room again; its socket retries.
    }
    if (this.room === null) await this.enterRoom();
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
    const room = this.room;
    if (room && room.pairId !== this.account.pairId) void this.moveRoom(room);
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
