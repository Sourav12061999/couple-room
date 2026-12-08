import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { Database, type SQLQueryBindings } from "bun:sqlite";
import { accountRoute, getPair, getRoomAccess, getSession, soloRoomId, type AccountEnv } from "../worker/accounts";

const schema = await Bun.file(new URL("../migrations/0001_accounts.sql", import.meta.url)).text();
const minute = 60_000;
const day = 24 * 60 * minute;
type Revoke = NonNullable<Parameters<typeof accountRoute>[2]>;

class Statement {
  constructor(
    private db: Database,
    private query: string,
    private bindings: SQLQueryBindings[] = [],
  ) {}

  bind(...bindings: SQLQueryBindings[]) {
    return new Statement(this.db, this.query, bindings);
  }

  execute() {
    const results = this.db.query(this.query).all(...this.bindings);
    const { changes } = this.db.query<{ changes: number }, []>("SELECT changes() AS changes").get()!;
    return { results, meta: { changes }, success: true };
  }

  async first() {
    return this.execute().results[0] ?? null;
  }

  async all() {
    return this.execute();
  }

  async run() {
    return this.execute();
  }
}

let db: Database;
let env: AccountEnv;
let now: number;
let restoreTime: () => void;

beforeEach(() => {
  db = new Database(":memory:", { strict: true });
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(schema);

  env = {
    DB: {
      prepare: (query: string) => new Statement(db, query),
      batch: async (statements: Statement[]) => db.transaction(() => statements.map((query) => query.execute()))(),
    } as unknown as AccountEnv["DB"],
    OTP_SECRET: "local-only-secret-for-account-tests",
    APP_ENV: "local",
  };
  now = 1_796_551_200_000;
  const time = spyOn(Date, "now").mockImplementation(() => now);
  restoreTime = () => time.mockRestore();
});

afterEach(() => {
  restoreTime();
  db.close();
});

function request(method: string, path: string, data?: object, token?: string, origin = "http://127.0.0.1:8787") {
  const headers = new Headers();
  if (data) headers.set("content-type", "application/json");
  if (token) headers.set("authorization", `Bearer ${token}`);
  return new Request(`${origin}${path}`, { method, headers, body: data ? JSON.stringify(data) : undefined });
}

async function call(
  method: string, path: string, data?: object, token?: string, revoke?: Revoke,
) {
  return await accountRoute(request(method, path, data, token), env, revoke)
    ?? new Response(null, { status: 404 });
}

async function issueCode(email: string): Promise<string> {
  const response = await call("POST", "/v1/auth/code", { email });
  expect(response.status).toBe(200);
  const { debugCode } = await response.json() as { debugCode: string };
  expect(debugCode).toMatch(/^\d{6}$/);
  return debugCode;
}

async function signIn(email: string) {
  const code = await issueCode(email);
  const response = await call("POST", "/v1/auth/verify", { email, code });
  expect(response.status).toBe(200);
  return await response.json() as { token: string; user: { id: string; email: string } };
}

async function invite(token: string, email: string) {
  const response = await call("POST", "/v1/pair/invite", { email }, token);
  expect(response.status).toBe(200);
  const { id } = await response.json() as { id: string };
  expect(id).toBeTruthy();
  return id;
}

async function pair() {
  const alice = await signIn("alice@example.com");
  const bob = await signIn("bob@example.com");
  const id = await invite(alice.token, bob.user.email);
  const response = await call("POST", "/v1/pair/accept", { id }, bob.token);
  expect(response.status).toBe(200);
  const paired = await getPair(env, alice.user.id);
  expect(paired).toBeTruthy();
  return { alice, bob, pairId: paired!.id };
}

test("concurrent verifications consume an email challenge only once", async () => {
  const email = "alice@example.com";
  const code = await issueCode(" Alice@Example.COM ");
  const attempts = await Promise.all([
    call("POST", "/v1/auth/verify", { email, code }),
    call("POST", "/v1/auth/verify", { email, code }),
  ]);
  expect(attempts.map((reply) => reply.status).sort()).toEqual([200, 401]);

  const { token, user } = await attempts.find((reply) => reply.ok)!.json() as {
    token: string;
    user: { id: string; email: string };
  };
  expect(user.email).toBe(email);
  const session = await getSession(request("GET", "/v1/account", undefined, token), env);
  expect(session).toMatchObject(user);
  expect(session!.expiresAt).toBeGreaterThan(now);
  expect(JSON.stringify(db.query("SELECT * FROM sessions").all())).not.toContain(token);
});

test("a challenge stops accepting guesses after five failures", async () => {
  const email = "bob@example.com";
  const code = await issueCode(email);
  expect(JSON.stringify(db.query("SELECT code_digest FROM login_challenges").all()))
    .not.toContain(`"${code}"`);
  const wrong = code === "123456" ? "654321" : "123456";
  for (let attempt = 0; attempt < 5; attempt++) {
    const reply = await call("POST", "/v1/auth/verify", { email, code: wrong });
    expect(reply.status).toBe(401);
  }
  expect((await call("POST", "/v1/auth/verify", { email, code })).status).toBe(401);
});

test("code requests apply the resend window across concurrent calls and case variants", async () => {
  const email = "carol@example.com";
  const simultaneous = await Promise.all([
    call("POST", "/v1/auth/code", { email: "CAROL@example.com" }),
    call("POST", "/v1/auth/code", { email }),
  ]);
  expect(simultaneous.map((reply) => reply.status).sort()).toEqual([200, 429]);
  for (let sent = 1; sent < 5; sent++) {
    now += minute;
    await issueCode(email);
  }
  now += minute;
  expect((await call("POST", "/v1/auth/code", { email })).status).toBe(429);
  now += 60 * minute;
  await issueCode(email);
});

test("expired codes cannot create a session and expired sessions fail authorization", async () => {
  const email = "alice@example.com";
  const code = await issueCode(email);
  now += 11 * minute;
  expect((await call("POST", "/v1/auth/verify", { email, code })).status).toBe(401);
  const { token } = await signIn(email);
  now += 91 * day;
  expect((await call("GET", "/v1/account", undefined, token)).status).toBe(401);
});

test("a session stays signed in while it is used, and ends after months of not being used", async () => {
  const { token } = await signIn("alice@example.com");
  const stored = () => db.query<{ expires_at: number }, []>("SELECT expires_at FROM sessions").get()!.expires_at;
  const first = stored();

  // Used within the day: nothing is written.
  now += 6 * 60 * minute;
  expect((await call("GET", "/v1/account", undefined, token)).status).toBe(200);
  expect(stored()).toBe(first);

  // Used every few weeks, it never runs out, well past the first 90 days.
  for (let visit = 0; visit < 6; visit += 1) {
    now += 40 * day;
    expect((await call("GET", "/v1/account", undefined, token)).status).toBe(200);
    expect(stored()).toBe(now + 90 * day);
  }

  // Left alone for longer than a session lasts, it ends.
  now += 91 * day;
  expect((await call("GET", "/v1/account", undefined, token)).status).toBe(401);
});

test("the room accepts a session that has been renewed past its first expiry", async () => {
  const { token, user } = await signIn("alice@example.com");
  const session = await getSession(request("GET", "/v1/account", undefined, token), env);
  now += 60 * day;
  await getSession(request("GET", "/v1/account", undefined, token), env);
  now += 60 * day;
  // 120 days after sign-in: past the first 90, but renewed at day 60.
  expect(await getRoomAccess(env, user.id, session!.sessionId)).not.toBeNull();
});

test("a production code is delivered through the Email Sending binding", async () => {
  let message: { from: string; to?: string; text?: string } | undefined;
  const target = "bob@example.com";
  env.APP_ENV = "production";
  env.EMAIL_FROM = "signin@watch.example.com";
  env.EMAIL = {
    async send(value) {
      message = value as typeof message;
      return { messageId: "message-1" };
    },
  };
  const response = await call("POST", "/v1/auth/code", { email: target });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ sent: true });
  expect(message).toMatchObject({ from: env.EMAIL_FROM, to: target });
  const code = message?.text?.match(/\b\d{6}\b/)?.[0];
  expect((await call("POST", "/v1/auth/verify", { email: target, code })).status).toBe(200);
});

test("Cloudflare REST can deliver the code when the binding is absent", async () => {
  env.APP_ENV = "production";
  env.EMAIL_FROM = "signin@watch.example.com";
  env.CF_ACCOUNT_ID = "local-test-account";
  env.CF_EMAIL_TOKEN = "local-test-token";
  const email = "bob@example.com";
  let code: string | undefined;
  const network = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const outgoing = new Request(input, init);
    expect(outgoing.url).toBe("https://api.cloudflare.com/client/v4/accounts/local-test-account/email/sending/send");
    expect(outgoing.headers.get("authorization")).toBe("Bearer local-test-token");
    const message = await outgoing.json() as { from: string; to: string; text: string };
    expect(message).toMatchObject({ from: env.EMAIL_FROM, to: email });
    code = message.text.match(/\b\d{6}\b/)?.[0];
    return Response.json({
      success: true,
      errors: [],
      messages: [],
      result: {
        message_id: "message-1", delivered: [], queued: [email], permanent_bounces: [], suppressed_recipients: [],
      },
    });
  });
  try {
    const response = await call("POST", "/v1/auth/code", { email });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ sent: true });
    expect((await call("POST", "/v1/auth/verify", { email, code })).status).toBe(200);
  } finally {
    network.mockRestore();
  }
});

test("failed email delivery invalidates the challenge", async () => {
  const email = "bob@example.com";
  let code: string | undefined;
  env.APP_ENV = "production";
  env.EMAIL_FROM = "signin@watch.example.com";
  env.EMAIL = {
    async send(value) {
      const message = value as { text?: string };
      code = message.text?.match(/\b\d{6}\b/)?.[0];
      throw new Error("email service unavailable");
    },
  };
  const response = await call("POST", "/v1/auth/code", { email });
  expect(response.status).toBe(503);
  expect(code).toMatch(/^\d{6}$/);
  expect((await call("POST", "/v1/auth/verify", { email, code })).status).toBe(401);
});

test("forwarded loopback headers cannot expose debug codes from a remote URL", async () => {
  const remote = request("POST", "/v1/auth/code", { email: "alice@example.com" }, undefined, "https://watch.example.com");
  remote.headers.set("x-forwarded-host", "localhost");
  remote.headers.set("host", "localhost");
  const response = await accountRoute(remote, env) ?? new Response(null, { status: 404 });
  expect(response.status).toBe(503);
  expect(await response.json()).not.toHaveProperty("debugCode");
});

test("an invitation is visible to and accepted only by the verified recipient", async () => {
  const alice = await signIn("alice@example.com");
  const id = await invite(alice.token, " BOB@example.com ");
  const bob = await signIn("bob@example.com");
  const carol = await signIn("carol@example.com");

  const stranger = await call("GET", "/v1/account", undefined, carol.token);
  expect(await stranger.json()).toMatchObject({ invitations: [] });
  expect((await call("POST", "/v1/pair/accept", { id }, carol.token)).status).toBe(404);

  const inbox = await call("GET", "/v1/account", undefined, bob.token);
  expect(await inbox.json()).toMatchObject({
    user: bob.user, pairId: null, partner: null,
    invitations: [{ id, email: alice.user.email, direction: "incoming", expiresAt: expect.any(Number) }],
  });
  expect((await call("POST", "/v1/pair/accept", { id }, bob.token)).status).toBe(200);
  const paired = await call("GET", "/v1/account", undefined, alice.token);
  expect(await paired.json()).toMatchObject({
    user: alice.user, pairId: expect.any(String), partner: bob.user, invitations: [],
  });
  expect(await getPair(env, carol.user.id)).toBeNull();
});

test("simultaneous accepts across competing invitations leave one two-person pair", async () => {
  const alice = await signIn("alice@example.com");
  const bob = await signIn("bob@example.com");
  const carol = await signIn("carol@example.com");
  const toBob = await invite(alice.token, bob.user.email);
  const toCarol = await invite(alice.token, carol.user.email);
  const replies = await Promise.all([
    call("POST", "/v1/pair/accept", { id: toBob }, bob.token),
    call("POST", "/v1/pair/accept", { id: toCarol }, carol.token),
  ]);
  expect(replies.filter((reply) => reply.ok)).toHaveLength(1);
  const winner = replies[0].ok ? bob : carol;
  const loser = replies[0].ok ? carol : bob;
  const chosen = await getPair(env, alice.user.id);
  expect(chosen?.members).toHaveLength(2);
  expect(chosen?.members).toContainEqual(alice.user);
  expect(chosen?.members).toContainEqual(winner.user);
  expect(await getPair(env, winner.user.id)).toEqual(chosen);
  expect(await getPair(env, loser.user.id)).toBeNull();
});

test("self invitations are rejected and recipients can decline", async () => {
  const alice = await signIn("alice@example.com");
  const bob = await signIn("bob@example.com");
  expect((await call("POST", "/v1/pair/invite", { email: " ALICE@example.com " }, alice.token)).status).toBe(400);
  const id = await invite(alice.token, bob.user.email);
  expect(await invite(alice.token, bob.user.email)).toBe(id);
  expect((await call("POST", "/v1/pair/decline", { id }, alice.token)).status).toBe(404);
  expect((await call("POST", "/v1/pair/decline", { id }, bob.token)).status).toBe(200);
  expect((await call("POST", "/v1/pair/accept", { id }, bob.token)).status).toBe(404);
});

test("sign-out removes only the current credential and revokes that session in its room", async () => {
  const { alice, bob, pairId } = await pair();
  now += minute;
  const another = await signIn(alice.user.email);
  const session = await getSession(request("GET", "/v1/account", undefined, alice.token), env);
  const revocations: unknown[] = [];
  const result = await call("POST", "/v1/auth/sign-out", undefined, alice.token, async (id, options) => {
    revocations.push({ id, ...options });
  });
  expect(result.status).toBe(200);
  expect(revocations).toEqual([{ id: pairId, userId: alice.user.id, sessionId: session!.sessionId }]);
  const expired = await call("GET", "/v1/account", undefined, alice.token);
  expect(expired.status).toBe(401);
  const stillPaired = await call("GET", "/v1/account", undefined, another.token);
  expect(await stillPaired.json()).toMatchObject({ partner: bob.user, pairId });
});

test("room membership can be resolved only for a currently valid session", async () => {
  const { alice, pairId } = await pair();
  const session = await getSession(request("GET", "/v1/account", undefined, alice.token), env);
  expect((await getPair(env, alice.user.id, session!.sessionId))?.id).toBe(pairId);
  expect((await call("POST", "/v1/auth/sign-out", undefined, alice.token)).status).toBe(200);
  expect(await getPair(env, alice.user.id, session!.sessionId)).toBeNull();
  expect((await getPair(env, alice.user.id))?.id).toBe(pairId);
});

test("unpair can be retried when closing the room fails", async () => {
  const { alice, bob, pairId } = await pair();
  const failed = await call("DELETE", "/v1/pair", undefined, alice.token, async () => {
    throw new Error("room unavailable");
  });
  expect(failed.status).toBe(503);
  expect((await getPair(env, bob.user.id))?.id).toBe(pairId);
  const revocations: unknown[] = [];
  const result = await call("DELETE", "/v1/pair", undefined, alice.token, async (id, options) => {
    revocations.push({ id, ...options });
  });
  expect(result.status).toBe(200);
  expect(revocations).toEqual([{ id: pairId }]);
  expect(await getPair(env, alice.user.id)).toBeNull();
  expect(await getPair(env, bob.user.id)).toBeNull();
});

test("deleting a paired account closes the room and clears all of that account's credentials", async () => {
  const { alice, bob, pairId } = await pair();
  now += minute;
  const otherSession = await signIn(alice.user.email);
  now += minute;
  const pendingCode = await issueCode(alice.user.email);
  const revocations: unknown[] = [];
  const result = await call("DELETE", "/v1/account", undefined, alice.token, async (id, options) => {
    revocations.push({ id, ...options });
  });
  expect(result.status).toBe(200);
  expect(revocations).toEqual([{ id: pairId }]);
  expect((await call("GET", "/v1/account", undefined, otherSession.token)).status).toBe(401);
  expect((await call("POST", "/v1/auth/verify", { email: alice.user.email, code: pendingCode })).status).toBe(401);
  expect(await getPair(env, bob.user.id)).toBeNull();
  const recreated = await signIn(alice.user.email);
  expect(recreated.user.id).not.toBe(alice.user.id);
});

test("deleting an unpaired account removes incoming and outgoing invitations", async () => {
  const alice = await signIn("alice@example.com");
  const bob = await signIn("bob@example.com");
  await invite(alice.token, bob.user.email);
  await invite(bob.token, alice.user.email);
  expect((await call("DELETE", "/v1/account", undefined, alice.token)).status).toBe(200);
  const recreated = await signIn(alice.user.email);
  for (const token of [recreated.token, bob.token]) {
    const response = await call("GET", "/v1/account", undefined, token);
    expect(await response.json()).toMatchObject({ invitations: [] });
  }
});

test("an unpaired session gets a room of its own, and pairing moves both partners into the shared room", async () => {
  const alice = await signIn("alice@example.com");
  const bob = await signIn("bob@example.com");
  const session = await getSession(request("GET", "/v1/account", undefined, alice.token), env);
  expect(await getRoomAccess(env, alice.user.id, session!.sessionId)).toEqual({
    id: soloRoomId(alice.user.id), members: [alice.user], solo: true,
  });

  const id = await invite(alice.token, bob.user.email);
  const revocations: unknown[] = [];
  const accepted = await call("POST", "/v1/pair/accept", { id }, bob.token, async (room, options) => {
    revocations.push({ room, ...options });
  });
  expect(accepted.status).toBe(200);
  expect(revocations).toHaveLength(2);
  expect(revocations).toContainEqual({ room: soloRoomId(alice.user.id), reason: "paired" });
  expect(revocations).toContainEqual({ room: soloRoomId(bob.user.id), reason: "paired" });

  const shared = await getRoomAccess(env, alice.user.id, session!.sessionId);
  expect(shared).toMatchObject({ id: (await getPair(env, alice.user.id))!.id, solo: false });
  expect(shared!.members).toHaveLength(2);
});

test("signing out while unpaired closes that session in your own room without blocking on it", async () => {
  const alice = await signIn("alice@example.com");
  const session = await getSession(request("GET", "/v1/account", undefined, alice.token), env);
  const revocations: unknown[] = [];
  const result = await call("POST", "/v1/auth/sign-out", undefined, alice.token, async (room, options) => {
    revocations.push({ room, ...options });
    throw new Error("room unavailable");
  });
  expect(result.status).toBe(200);
  expect(revocations).toEqual([{ room: soloRoomId(alice.user.id), userId: alice.user.id, sessionId: session!.sessionId }]);
  expect(await getRoomAccess(env, alice.user.id, session!.sessionId)).toBeNull();
});
