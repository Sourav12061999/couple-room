export interface AccountEnv {
  DB: D1Database;
  OTP_SECRET: string;
  APP_ENV?: string;
  EMAIL?: SendEmail;
  EMAIL_FROM?: string;
  CF_ACCOUNT_ID?: string;
  CF_EMAIL_TOKEN?: string;
}

interface User {
  id: string;
  email: string;
}
interface Session extends User {
  sessionId: string;
  expiresAt: number;
}
interface Pair {
  id: string;
  members: [User, User];
}

// Closes access to a room: one session (sign-out), the whole room (unpair or
// account deletion), or, with reason "paired", a room of your own that you
// leave for the room you now share with your partner.
type RevokeRoom = (roomId: string, options: { userId?: string; sessionId?: string; reason?: "paired" }) => Promise<void>;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const CODE_LIFETIME = 10 * MINUTE;
const RESEND_WINDOW = 60 * MINUTE;
const SEND_LIMIT = 5;
const ATTEMPT_LIMIT = 5;
// A session lasts this long from its last use, not from sign-in: using the app
// extends it, at most once a day, so only someone away for months signs in again.
const SESSION_LIFETIME = 90 * DAY;
const SESSION_RENEW_AFTER = DAY;
const INVITATION_LIFETIME = 7 * DAY;
const INVITATION_LIMIT = 16;
const MAX_BODY_BYTES = 4096;
const encoder = new TextEncoder();

function json(body: object, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

function error(status: number, code: string, message: string): Response {
  return json({ error: message, code }, status);
}

function unauthorized() {
  return error(401, "unauthorized", "Sign in to continue.");
}

function invitationUnavailable() {
  return error(404, "invitation_unavailable", "This invitation is no longer available.");
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const bytes = new Uint8Array(MAX_BODY_BYTES);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.byteLength > bytes.byteLength) {
        await reader.cancel();
        return null;
      }
      bytes.set(value, length);
      length += value.byteLength;
    }
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes.subarray(0, length));
    const data: unknown = JSON.parse(text);
    return data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : null;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length > 254) return null;
  const [local, domain, extra] = email.split("@");
  if (!local || !domain || extra !== undefined || local.length > 64) return null;
  const localPart = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
  const host = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  return localPart.test(local) && host.test(domain) ? email : null;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fromHex(hex: string) {
  return Uint8Array.from(hex.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));
}

async function codeKey(secret: string): Promise<CryptoKey> {
  return await crypto.subtle.importKey("raw", encoder.encode(secret), {
    name: "HMAC",
    hash: "SHA-256",
  }, false, ["sign", "verify"]);
}

function codeMessage(email: string, nonce: string, code: string) {
  return encoder.encode(`${email}\n${nonce}\n${code}`);
}

function generateCode(): string {
  const value = new Uint32Array(1);
  do {
    crypto.getRandomValues(value);
  } while (value[0] >= 4_294_000_000);
  return String(value[0] % 1_000_000).padStart(6, "0");
}

async function hashToken(token: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(token))));
}

function localCodeDelivery(request: Request, env: AccountEnv): boolean {
  const host = new URL(request.url).hostname;
  return env.APP_ENV === "local" && (host === "localhost" || host === "127.0.0.1" || host === "[::1]");
}

async function sendCode(env: AccountEnv, email: string, code: string): Promise<void> {
  const from = env.EMAIL_FROM;
  if (!from) throw new Error("Missing email sender");
  const message = {
    from,
    to: email,
    subject: "Your Couple Room sign-in code",
    text: `Your sign-in code is ${code}. It expires in 10 minutes and can only be used once.`,
  };

  if (env.EMAIL) {
    await env.EMAIL.send(message);
    return;
  }
  if (!env.CF_ACCOUNT_ID || !env.CF_EMAIL_TOKEN) throw new Error("Missing email credentials");

  const account = encodeURIComponent(env.CF_ACCOUNT_ID);
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/email/sending/send`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.CF_EMAIL_TOKEN}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(message),
  });
  if (!response.ok) throw new Error("Email request failed");
  const payload = await response.json() as {
    success: boolean;
    result?: { delivered?: string[]; queued?: string[] };
  };
  if (!payload.success || !(payload.result?.delivered?.includes(email) || payload.result?.queued?.includes(email))) {
    throw new Error("Email service did not accept the message");
  }
}

async function requestCode(request: Request, env: AccountEnv): Promise<Response> {
  const email = normalizeEmail((await readBody(request))?.email);
  if (!email) return error(400, "invalid_email", "Enter a valid email address.");
  if (!env.OTP_SECRET?.trim()) return error(503, "auth_unavailable", "Sign-in is temporarily unavailable.");

  const local = localCodeDelivery(request, env);
  if (!local && (!env.EMAIL_FROM || (!env.EMAIL && !(env.CF_ACCOUNT_ID && env.CF_EMAIL_TOKEN)))) {
    return error(503, "email_unavailable", "Email delivery is temporarily unavailable.");
  }

  const code = generateCode();
  const nonce = crypto.randomUUID();
  const key = await codeKey(env.OTP_SECRET);
  const digest = toHex(new Uint8Array(await crypto.subtle.sign("HMAC", key, codeMessage(email, nonce, code))));
  const now = Date.now();
  const issued = await env.DB.prepare(`
    INSERT INTO login_challenges (
      email, nonce, code_digest, expires_at, attempts, last_sent_at, window_start, send_count
    ) VALUES (?1, ?2, ?3, ?4, 0, ?5, ?5, 1)
    ON CONFLICT(email) DO UPDATE SET
      nonce = excluded.nonce,
      code_digest = excluded.code_digest,
      expires_at = excluded.expires_at,
      attempts = 0,
      last_sent_at = excluded.last_sent_at,
      window_start = CASE WHEN login_challenges.window_start <= ?6 THEN ?5 ELSE login_challenges.window_start END,
      send_count = CASE WHEN login_challenges.window_start <= ?6 THEN 1 ELSE login_challenges.send_count + 1 END,
      redeemed_session_id = NULL
    WHERE login_challenges.last_sent_at <= ?7
      AND (login_challenges.window_start <= ?6 OR login_challenges.send_count < ?8)
    RETURNING email
  `).bind(email, nonce, digest, now + CODE_LIFETIME, now, now - RESEND_WINDOW, now - MINUTE, SEND_LIMIT).first();

  if (!issued) return error(429, "resend_limited", "Wait before requesting another code.");
  if (local) return json({ sent: true, debugCode: code });

  try {
    await sendCode(env, email, code);
    return json({ sent: true });
  } catch (cause) {
    // Log only the provider's error code and message, never the address or the sign-in code.
    const { code: errorCode, message } = cause as { code?: string; message?: string };
    console.error("email_send_failed", errorCode, message);
    await env.DB.prepare("UPDATE login_challenges SET code_digest = NULL WHERE email = ? AND nonce = ?")
      .bind(email, nonce).run();
    return error(503, "email_unavailable", "Email delivery is temporarily unavailable.");
  }
}

async function verifyCode(request: Request, env: AccountEnv): Promise<Response> {
  const body = await readBody(request);
  const email = normalizeEmail(body?.email);
  const code = body?.code;
  if (!email || typeof code !== "string" || !/^\d{6}$/.test(code)) {
    return error(400, "invalid_request", "Enter your email address and six-digit code.");
  }
  if (!env.OTP_SECRET?.trim()) return error(503, "auth_unavailable", "Sign-in is temporarily unavailable.");

  const invalid = () => error(401, "invalid_code", "The code is invalid or expired.");
  const challenge = await env.DB.prepare(`
    SELECT nonce, code_digest AS digest FROM login_challenges
    WHERE email = ? AND code_digest IS NOT NULL AND expires_at > ? AND attempts < ?
  `).bind(email, Date.now(), ATTEMPT_LIMIT).first<{ nonce: string; digest: string }>();

  if (!challenge) return invalid();
  const key = await codeKey(env.OTP_SECRET);
  const valid = await crypto.subtle.verify("HMAC", key, fromHex(challenge.digest), codeMessage(email, challenge.nonce, code));

  const available = "email = ? AND nonce = ? AND code_digest IS NOT NULL AND expires_at > ? AND attempts < ?";
  if (!valid) {
    await env.DB.prepare(`UPDATE login_challenges SET attempts = attempts + 1 WHERE ${available}`)
      .bind(email, challenge.nonce, Date.now(), ATTEMPT_LIMIT).run();
    return invalid();
  }

  const sessionId = crypto.randomUUID();
  const token = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await hashToken(token);
  const now = Date.now();
  // Every statement is gated on the session that won the guarded challenge update.
  const [, , session] = await env.DB.batch<{ id: string }>([
    env.DB.prepare(`UPDATE login_challenges SET code_digest = NULL, redeemed_session_id = ? WHERE ${available}`)
      .bind(sessionId, email, challenge.nonce, now, ATTEMPT_LIMIT),
    env.DB.prepare(`
      INSERT INTO users (id, email)
      SELECT ?, email FROM login_challenges WHERE email = ? AND redeemed_session_id = ?
      ON CONFLICT(email) DO NOTHING
    `).bind(crypto.randomUUID(), email, sessionId),
    env.DB.prepare(`
      INSERT INTO sessions (id, user_id, token_digest, expires_at)
      SELECT ?1, users.id, ?2, ?3
      FROM login_challenges JOIN users USING (email)
      WHERE email = ?4 AND redeemed_session_id = ?1
      RETURNING user_id AS id
    `).bind(sessionId, digest, now + SESSION_LIFETIME, email),
  ]);
  const user = session.results[0];
  if (!user) return invalid();
  return json({ token, user: { id: user.id, email } });
}

export async function getSession(request: Request, env: AccountEnv): Promise<Session | null> {
  const auth = request.headers.get("authorization");
  const token = auth?.match(/^Bearer ([a-f0-9]{64})$/i)?.[1];
  if (!token) return null;
  const digest = await hashToken(token);
  const now = Date.now();
  const session = await env.DB.prepare(`
    SELECT users.id, users.email, sessions.id AS sessionId, sessions.expires_at AS expiresAt
    FROM sessions JOIN users ON sessions.user_id = users.id
    WHERE sessions.token_digest = ? AND sessions.expires_at > ?
  `).bind(digest, now).first<Session>();
  if (!session || session.expiresAt - now > SESSION_LIFETIME - SESSION_RENEW_AFTER) return session;
  // Signed in and in use: keep the sign-in going. A failed renewal never signs anyone out.
  const expiresAt = now + SESSION_LIFETIME;
  try {
    await env.DB.prepare("UPDATE sessions SET expires_at = ? WHERE id = ? AND expires_at > ?").bind(expiresAt, session.sessionId, now).run();
    return { ...session, expiresAt };
  } catch {
    return session;
  }
}

interface PairMember extends User {
  pairId: string;
}

function selectPairMembers(env: AccountEnv, userId: string, sessionId?: string) {
  return env.DB.prepare(`
    SELECT users.id, users.email, member.pair_id AS pairId
    FROM pair_memberships AS own
    JOIN pair_memberships AS member ON member.pair_id = own.pair_id
    JOIN users ON users.id = member.user_id
    WHERE own.user_id = ?1
      AND (?2 IS NULL OR EXISTS (SELECT 1 FROM sessions WHERE id = ?2 AND user_id = ?1 AND expires_at > ?3))
    ORDER BY users.id
  `).bind(userId, sessionId ?? null, Date.now());
}

function makePair(rows: PairMember[]): Pair | null {
  const [first, second] = rows;
  if (!first || !second || rows.length !== 2) return null;
  return {
    id: first.pairId,
    members: [{ id: first.id, email: first.email }, { id: second.id, email: second.email }],
  };
}

export async function getPair(env: AccountEnv, userId: string, sessionId?: string): Promise<Pair | null> {
  return makePair((await selectPairMembers(env, userId, sessionId).all<PairMember>()).results);
}

// Before pairing, each person has a room of their own, so nobody has to wait
// for their partner to sign up before choosing and watching a film.
export function soloRoomId(userId: string): string {
  return `solo:${userId}`;
}

export interface RoomAccess {
  id: string;
  members: User[];
  solo: boolean;
}

// The room a session may enter: the pair's room, or a room of your own while
// unpaired. Null when the session is no longer valid.
export async function getRoomAccess(env: AccountEnv, userId: string, sessionId: string): Promise<RoomAccess | null> {
  const pair = await getPair(env, userId, sessionId);
  if (pair) return { id: pair.id, members: pair.members, solo: false };
  const user = await env.DB.prepare(`
    SELECT users.id, users.email FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE sessions.id = ? AND sessions.user_id = ? AND sessions.expires_at > ?
  `).bind(sessionId, userId, Date.now()).first<User>();
  return user ? { id: soloRoomId(user.id), members: [{ id: user.id, email: user.email }], solo: true } : null;
}

async function accountDetails(_request: Request, env: AccountEnv, session: Session): Promise<Response> {
  const [members, invitations] = await env.DB.batch([
    selectPairMembers(env, session.id),
    env.DB.prepare(`
      SELECT invitation.id,
        CASE WHEN invitation.sender_id = ?1 THEN recipient_email ELSE sender.email END AS email,
        CASE WHEN invitation.sender_id = ?1 THEN 'outgoing' ELSE 'incoming' END AS direction,
        invitation.expires_at AS expiresAt
      FROM partner_invitations AS invitation JOIN users AS sender ON sender.id = invitation.sender_id
      WHERE (invitation.sender_id = ?1 OR recipient_email = ?2) AND invitation.expires_at > ?3
      ORDER BY invitation.expires_at DESC, invitation.id
    `).bind(session.id, session.email, Date.now()),
  ]);
  const pair = makePair(members.results as PairMember[]);
  return json({
    user: { id: session.id, email: session.email },
    partner: pair?.members.find((member) => member.id !== session.id) ?? null,
    pairId: pair?.id ?? null,
    invitations: invitations.results,
  });
}

async function createInvitation(request: Request, env: AccountEnv, session: Session): Promise<Response> {
  const email = normalizeEmail((await readBody(request))?.email);
  if (!email) return error(400, "invalid_email", "Enter a valid email address.");
  if (email === session.email) return error(400, "self_invite", "Enter your partner's email address.");

  const now = Date.now();
  const invitation = await env.DB.prepare(`
    INSERT INTO partner_invitations (id, sender_id, recipient_email, expires_at)
    SELECT ?1, ?2, ?3, ?4
    WHERE EXISTS (SELECT 1 FROM sessions WHERE id = ?5 AND user_id = ?2 AND expires_at > ?6)
      AND NOT EXISTS (
        SELECT 1 FROM pair_memberships JOIN users ON users.id = user_id WHERE user_id = ?2 OR users.email = ?3
      )
      AND (
        (SELECT COUNT(*) FROM partner_invitations WHERE sender_id = ?2 AND expires_at > ?6) < ?7
        OR EXISTS (
          SELECT 1 FROM partner_invitations WHERE sender_id = ?2 AND recipient_email = ?3 AND expires_at > ?6
        )
      )
    ON CONFLICT(sender_id, recipient_email) DO UPDATE SET
      id = CASE WHEN partner_invitations.expires_at <= ?6 THEN excluded.id ELSE partner_invitations.id END,
      expires_at = CASE WHEN partner_invitations.expires_at <= ?6 THEN excluded.expires_at ELSE partner_invitations.expires_at END
    RETURNING id
  `).bind(crypto.randomUUID(), session.id, email, now + INVITATION_LIFETIME, session.sessionId, now, INVITATION_LIMIT)
    .first<{ id: string }>();

  if (!invitation) return error(409, "invite_unavailable", "Unable to invite this email address right now.");
  return json(invitation);
}

async function invitationId(request: Request): Promise<string | null> {
  const id = (await readBody(request))?.id;
  return typeof id === "string" && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/.test(id) ? id : null;
}

async function acceptInvitation(request: Request, env: AccountEnv, session: Session, revoke?: RevokeRoom): Promise<Response> {
  const id = await invitationId(request);
  if (!id) return error(400, "invalid_invitation", "Select an invitation to accept.");

  const pairId = crypto.randomUUID();
  const [created] = await env.DB.batch([
    env.DB.prepare(`
      INSERT INTO pairs (id)
      SELECT ?1 FROM partner_invitations
      WHERE id = ?2 AND recipient_email = ?3 AND expires_at > ?4 AND sender_id <> ?5
        AND EXISTS (SELECT 1 FROM sessions WHERE id = ?6 AND user_id = ?5 AND expires_at > ?4)
        AND NOT EXISTS (SELECT 1 FROM pair_memberships WHERE user_id IN (partner_invitations.sender_id, ?5))
      RETURNING id
    `).bind(pairId, id, session.email, Date.now(), session.id, session.sessionId),
    env.DB.prepare(`
      INSERT INTO pair_memberships (user_id, pair_id)
      SELECT sender_id, pairs.id FROM pairs JOIN partner_invitations ON partner_invitations.id = ?2 WHERE pairs.id = ?1
      UNION ALL SELECT ?3, id FROM pairs WHERE id = ?1
    `).bind(pairId, id, session.id),
    env.DB.prepare(`
      DELETE FROM partner_invitations
      WHERE sender_id IN (SELECT user_id FROM pair_memberships WHERE pair_id = ?1)
         OR recipient_email IN (
           SELECT email FROM users JOIN pair_memberships ON users.id = user_id WHERE pair_id = ?1
         )
    `).bind(pairId),
  ]);

  if (!created.results.length) return invitationUnavailable();
  // Move both partners out of their own rooms and into the shared one. The
  // rooms also notice on their next check, so this is best effort.
  if (revoke) {
    const pair = await getPair(env, session.id);
    await Promise.allSettled((pair?.members ?? []).map(({ id }) => revoke(soloRoomId(id), { reason: "paired" })));
  }
  return json({ ok: true });
}

async function declineInvitation(request: Request, env: AccountEnv, session: Session): Promise<Response> {
  const id = await invitationId(request);
  if (!id) return error(400, "invalid_invitation", "Select an invitation to decline.");
  const declined = await env.DB.prepare(`
    DELETE FROM partner_invitations
    WHERE id = ?1 AND recipient_email = ?2 AND expires_at > ?3
      AND EXISTS (SELECT 1 FROM sessions WHERE id = ?4 AND user_id = ?5 AND expires_at > ?3)
    RETURNING id
  `).bind(id, session.email, Date.now(), session.sessionId, session.id).first();
  return declined ? json({ ok: true }) : invitationUnavailable();
}

type RoomAction = "sign-out" | "unpair" | "delete-account";
const activeSession = "id = ?1 AND user_id = ?2 AND expires_at > ?3";
const samePair = "(SELECT pair_id FROM pair_memberships WHERE user_id = ?2) IS ?4";
const roomChanges: Record<RoomAction, string> = {
  "sign-out": `DELETE FROM sessions WHERE ${activeSession} AND ${samePair} RETURNING id`,
  "unpair": `DELETE FROM pairs WHERE id = ?4 AND ${samePair}
    AND EXISTS (SELECT 1 FROM sessions WHERE ${activeSession}) RETURNING id`,
  "delete-account": `DELETE FROM users WHERE id = ?2 AND ${samePair}
    AND EXISTS (SELECT 1 FROM sessions WHERE ${activeSession}) RETURNING id`,
};

async function changeRoomAccess(
  action: RoomAction, env: AccountEnv, session: Session, revoke?: RevokeRoom,
): Promise<Response> {
  const now = Date.now();
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await env.DB.prepare(`
      SELECT pair_id AS pairId FROM sessions
      LEFT JOIN pair_memberships USING (user_id)
      WHERE ${activeSession}
    `).bind(session.sessionId, session.id, now).first<{ pairId: string | null }>();

    if (!current) return unauthorized();
    if (action === "unpair" && !current.pairId) return json({ ok: true });

    // Close live access before changing D1 so a failed room request remains retryable.
    const scope = action === "sign-out" ? { userId: session.id, sessionId: session.sessionId } : {};
    if (current.pairId && revoke) {
      try {
        await revoke(current.pairId, scope);
      } catch {
        return error(503, "room_unavailable", "Unable to close room access. Please retry.");
      }
    } else if (revoke) {
      // A room of your own also drops the session on its next check, so a
      // failure here doesn't block signing out.
      await revoke(soloRoomId(session.id), scope).catch(() => undefined);
    }

    // The guard prevents a change during revocation from silently removing another room.
    const deleted = await env.DB.prepare(roomChanges[action])
      .bind(session.sessionId, session.id, now, current.pairId).first();
    if (deleted) return json({ ok: true });
    if (action === "unpair") break;
  }

  return error(409, "account_changed", "Your account changed. Refresh and try again.");
}

type AuthorizedRoute = (request: Request, env: AccountEnv, session: Session, revoke?: RevokeRoom) => Promise<Response>;
const authorizedRoutes: Readonly<Record<string, AuthorizedRoute>> = {
  "GET /v1/account": accountDetails,
  "POST /v1/pair/invite": createInvitation,
  "POST /v1/pair/accept": acceptInvitation,
  "POST /v1/pair/decline": declineInvitation,
  "POST /v1/auth/sign-out": (_request, env, session, revoke) => changeRoomAccess("sign-out", env, session, revoke),
  "DELETE /v1/pair": (_request, env, session, revoke) => changeRoomAccess("unpair", env, session, revoke),
  "DELETE /v1/account": (_request, env, session, revoke) => changeRoomAccess("delete-account", env, session, revoke),
};

export async function accountRoute(request: Request, env: AccountEnv, revoke?: RevokeRoom): Promise<Response | undefined> {
  const route = `${request.method} ${new URL(request.url).pathname}`;
  if (route === "POST /v1/auth/code") return await requestCode(request, env);
  if (route === "POST /v1/auth/verify") return await verifyCode(request, env);

  const handler = authorizedRoutes[route];
  if (!handler) return undefined;
  const session = await getSession(request, env);
  if (!session) return unauthorized();
  return await handler(request, env, session, revoke);
}
