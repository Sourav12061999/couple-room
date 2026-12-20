import { describe, expect, test } from 'bun:test';
import { enabledProviders } from '../worker/providers';
import { applyCommand, createRoom, presence, positionAt, publicRoom, reconcilePresence, type RoomCommand, type RoomState } from '../worker/room-state';

const members: [{ id: string; email: string }, { id: string; email: string }] = [
  { id: 'one', email: 'one@example.com' },
  { id: 'two', email: 'two@example.com' },
];
const now = 10_000;
const api = 'https://api.example.com';
const providers = enabledProviders({ TEST_MEDIA_ENABLED: 'true' });
const sampleUrl = `${api}/sample/watch/sync-test`;
const sampleId = 'sample:sync-test';

function onlineRoom() {
  return presence(presence(createRoom(members, now), 'one', true, now), 'two', true, now);
}

function attempt(room: RoomState, who: string, command: RoomCommand, at = now, instance = who) {
  return applyCommand(room, who, command, at, providers, api, instance);
}

function act(room: RoomState, who: string, command: RoomCommand, at = now, instance = who) {
  const result = attempt(room, who, command, at, instance);
  expect(result.error).toBeUndefined();
  return result.state;
}

function opened(room: RoomState, who = 'one', provider = 'sample', instance = who) {
  return act(room, who, { type: 'open', revision: room.revision, activity: 'watch', provider }, now, instance);
}

function choose(room: RoomState, who = 'one', url = sampleUrl, positionMs = 0, instance = who) {
  return act(room, who, { type: 'select', revision: room.revision, url, title: 'Sync test', positionMs }, now, instance);
}

function selected() {
  return choose(opened(onlineRoom()));
}

function ready(room: RoomState, who: string, at = now, positionMs = 0) {
  return act(room, who, { type: 'player', generation: room.generation, status: 'ready', positionMs }, at);
}

describe('private watch room', () => {
  test('only the browsing lead can select or begin sharing, and control can be passed', () => {
    const room = opened(onlineRoom());
    expect(attempt(room, 'two', { type: 'shareStart', revision: room.revision }).error).toBeDefined();
    expect(attempt(room, 'two', { type: 'select', revision: room.revision, url: sampleUrl, title: 'Sync test', positionMs: 0 }).error).toBeDefined();
    const changed = act(room, 'one', { type: 'pass', revision: room.revision });
    expect(changed.leaderId).toBe('two');
    expect(act(changed, 'two', { type: 'shareStart', revision: changed.revision }).share.status).toBe('starting');
  });

  test('a selected video stays unavailable until the matching share stops on both devices', () => {
    let room = opened(onlineRoom());
    room = act(room, 'one', { type: 'shareStart', revision: room.revision });
    const shareId = room.share.id;
    room = choose(room);
    expect(room.phase).toBe('closingShare');
    expect(room.item).toBeNull();
    room = act(room, 'two', { type: 'shareStopped', shareId });
    room = act(room, 'one', { type: 'shareStopped', shareId: shareId - 1 });
    expect(room.item).toBeNull();
    room = act(room, 'one', { type: 'shareStopped', shareId });
    expect(room.item?.id).toBe(sampleId);
    expect(room.share.status).toBe('off');
    expect(room.timeline.playing).toBe(false);
  });

  test('a replacement device cannot confirm that the capture owner stopped sharing', () => {
    let room = opened(onlineRoom(), 'one', 'sample', 'original-app');
    room = act(room, 'one', { type: 'shareStart', revision: room.revision }, now, 'original-app');
    const shareId = room.share.id;
    room = choose(room, 'one', sampleUrl, 0, 'original-app');
    room = act(room, 'two', { type: 'shareStopped', shareId });
    const replacement = attempt(room, 'one', { type: 'shareStopped', shareId }, now, 'another-app');
    expect(replacement.state.item).toBeNull();
    expect(replacement.state.share.acknowledged).toEqual(['two']);
    expect(act(room, 'one', { type: 'shareStopped', shareId }, now, 'original-app').item?.id).toBe(sampleId);
  });

  test('two ready players start on a future clock and buffering holds at a common point', () => {
    let room = ready(selected(), 'one');
    expect(room.timeline.playing).toBe(false);
    room = ready(room, 'two');
    expect(room.timeline).toMatchObject({ playing: true, anchorMs: now + 900, positionMs: 0 });
    const at = now + 2_900;
    expect(positionAt(room, at)).toBe(2_000);
    room = act(room, 'two', { type: 'player', generation: room.generation, status: 'buffering', positionMs: 1_600 }, at);
    expect(room.timeline).toMatchObject({ playing: false, positionMs: 1_600, intent: true });
    const waiting = room;
    expect(ready(waiting, 'two', at + 1_000, 1_600).timeline.playing).toBe(false);
    room = ready(ready(waiting, 'one', at + 1_000, 1_600), 'two', at + 1_000, 1_600);
    expect(room.timeline).toMatchObject({ playing: true, positionMs: 1_600, anchorMs: at + 1_900 });
  });

  test('a user pause stays in effect across a disconnect and reconnect', () => {
    let room = ready(ready(selected(), 'one'), 'two');
    room = act(room, 'one', { type: 'pause', revision: room.revision }, now + 1_900);
    room = presence(room, 'two', false, now + 2_000);
    room = presence(room, 'two', true, now + 2_100);
    room = ready(ready(room, 'one', now + 2_200, 1_000), 'two', now + 2_200, 1_000);
    expect(room.timeline).toMatchObject({ playing: false, positionMs: 1_000, intent: false });
  });

  test('a delayed buffering event from before an intentional pause cannot block a resume', () => {
    let room = ready(ready(selected(), 'one'), 'two');
    const previousGeneration = room.generation;
    const at = now + 2_900;
    room = act(room, 'one', { type: 'pause', revision: room.revision }, at);
    room = ready(ready(room, 'one', at, 2_000), 'two', at, 2_000);
    room = act(room, 'two', { type: 'player', generation: previousGeneration, status: 'buffering', positionMs: 2_000 }, at);
    expect(act(room, 'one', { type: 'play', revision: room.revision }, at).timeline.playing).toBe(true);
  });

  test('ignores readiness from an old generation after a seek', () => {
    let room = ready(ready(selected(), 'one'), 'two');
    const generation = room.generation;
    room = act(room, 'one', { type: 'seek', revision: room.revision, positionMs: 30_000 });
    room = act(room, 'two', { type: 'player', generation, status: 'ready', positionMs: 0 });
    room = ready(room, 'one', now, 30_000);
    expect(room.timeline.playing).toBe(false);
    expect(ready(room, 'two', now, 30_000).timeline).toMatchObject({ playing: true, positionMs: 30_000 });
  });

  test('a region denial holds both players until the lead picks a title again', () => {
    let room = ready(selected(), 'one');
    room = act(room, 'two', { type: 'player', generation: room.generation, status: 'blocked', reason: 'region', positionMs: 0 });
    expect(room.players.two).toMatchObject({ status: 'blocked', reason: 'region' });
    expect(room.timeline.playing).toBe(false);
    room = act(room, 'one', { type: 'return', revision: room.revision });
    expect(room).toMatchObject({ phase: 'lobby', provider: null, item: null });
    expect(room.players.two.status).toBe('idle');
  });

  test('a chooser who drops while their share stops has stopped it, so their partner finishes the choice', () => {
    let room = opened(onlineRoom());
    room = act(room, 'one', { type: 'shareStart', revision: room.revision });
    const shareId = room.share.id;
    room = act(room, 'one', { type: 'shareLive', shareId });
    room = choose(room);
    room = presence(room, 'one', false, now + 1_000);
    expect(room.item).toBeNull();
    expect(room.share).toMatchObject({ status: 'stopping', acknowledged: ['one'] });
    room = presence(room, 'one', true, now + 2_000);
    room = act(room, 'two', { type: 'shareStopped', shareId });
    expect(room).toMatchObject({ phase: 'playback', share: { status: 'off' } });
    expect(room.item?.id).toBe(sampleId);
  });

  test('a partner who drops mid-share leaves the chooser free to carry on', () => {
    let room = opened(onlineRoom());
    room = act(room, 'one', { type: 'shareStart', revision: room.revision });
    const shareId = room.share.id;
    room = act(room, 'one', { type: 'shareLive', shareId });
    room = presence(room, 'two', false, now + 1_000);
    expect(room.phase).toBe('closingShare');
    room = act(room, 'one', { type: 'shareStopped', shareId });
    expect(room).toMatchObject({ phase: 'browsing', leaderId: 'one', provider: 'sample', share: { status: 'off' } });
    expect(choose(room).phase).toBe('playback');
    expect(act(room, 'one', { type: 'return', revision: room.revision }).phase).toBe('lobby');
  });

  test('a chooser whose app restarts mid-share gets the room back on the new app', () => {
    let room = opened(onlineRoom(), 'one', 'sample', 'app-1');
    room = act(room, 'one', { type: 'shareStart', revision: room.revision }, now, 'app-1');
    const shareId = room.share.id;
    room = act(room, 'one', { type: 'shareLive', shareId }, now, 'app-1');
    room = presence(presence(room, 'one', false, now + 1_000), 'one', true, now + 1_500);
    room = act(room, 'two', { type: 'shareStopped', shareId });
    expect(room).toMatchObject({ phase: 'browsing', leaderId: 'one', share: { status: 'off' } });
    expect(choose(room, 'one', sampleUrl, 0, 'app-2').item?.id).toBe(sampleId);
  });

  test('both dropping mid-share ends it', () => {
    let room = opened(onlineRoom());
    room = act(room, 'one', { type: 'shareStart', revision: room.revision });
    room = presence(presence(room, 'two', false, now + 1_000), 'one', false, now + 1_000);
    expect(room).toMatchObject({ phase: 'browsing', share: { status: 'off', acknowledged: [] } });
  });

  test('a room of your own lets one person choose and watch a film', () => {
    let room = opened(presence(createRoom([members[0]], now), 'one', true, now));
    expect(attempt(room, 'one', { type: 'pass', revision: room.revision }).error).toBeDefined();
    expect(attempt(room, 'one', { type: 'shareStart', revision: room.revision }).error).toBeDefined();
    room = choose(room);
    room = ready(room, 'one');
    expect(room.timeline).toMatchObject({ playing: true, anchorMs: now + 900 });
    room = act(room, 'one', { type: 'chat', text: 'saving you a seat' });
    expect(room.messages).toHaveLength(1);
  });

  test('a partner who has not arrived does not hold up the film', () => {
    let room = opened(presence(createRoom(members, now), 'one', true, now));
    room = choose(room);
    room = ready(room, 'one');
    expect(room.timeline.playing).toBe(true);
  });

  test('a partner joining mid-film holds both at the same moment, then starts them together', () => {
    let room = opened(presence(createRoom(members, now), 'one', true, now));
    room = choose(room);
    room = ready(room, 'one');
    const joined = now + 10_900;
    room = presence(room, 'two', true, joined);
    expect(room.timeline).toMatchObject({ playing: false, intent: true, positionMs: 10_000 });
    expect(room.players.one.status).toBe('loading');
    room = ready(room, 'one', joined + 500, 10_000);
    expect(room.timeline.playing).toBe(false);
    room = ready(room, 'two', joined + 500, 10_000);
    expect(room.timeline).toMatchObject({ playing: true, positionMs: 10_000, anchorMs: joined + 1_400 });
  });

  test('a partner who drops out mid-film holds it until they return or someone keeps watching', () => {
    let room = ready(ready(selected(), 'one'), 'two');
    const dropped = now + 5_900;
    room = presence(room, 'two', false, dropped);
    expect(room.awaiting).toEqual(['two']);
    room = ready(room, 'one', dropped + 200, 5_000);
    expect(room.timeline).toMatchObject({ playing: false, intent: true, positionMs: 5_000 });

    const kept = act(room, 'one', { type: 'play', revision: room.revision }, dropped + 300);
    expect(kept.awaiting).toEqual([]);
    expect(kept.timeline).toMatchObject({ playing: true, positionMs: 5_000 });

    const back = presence(room, 'two', true, dropped + 2_000);
    expect(back.awaiting).toEqual([]);
    const together = ready(ready(back, 'one', dropped + 2_100, 5_000), 'two', dropped + 2_100, 5_000);
    expect(together.timeline).toMatchObject({ playing: true, positionMs: 5_000 });
  });

  test('rooms saved before awaiting existed still start', () => {
    const { awaiting: _awaiting, ...saved } = selected();
    const room = ready(ready(saved as RoomState, 'one'), 'two');
    expect(room.timeline.playing).toBe(true);
  });

  test('recovering without live sockets drops persisted readiness and holds playback', () => {
    const playing = ready(ready(selected(), 'one'), 'two');
    const restarted = reconcilePresence(playing, [], now + 2_900);
    expect(restarted.timeline).toMatchObject({ playing: false, positionMs: 2_000, intent: true });
    expect(Object.values(restarted.players).every((member) => !member.online)).toBe(true);
    const returning = presence(restarted, 'one', true, now + 4_000);
    expect(ready(returning, 'one', now + 4_000, 2_000).timeline.playing).toBe(false);
  });
});

describe('lobby and services', () => {
  test('lobby opens a provider for anyone and makes them lead', () => {
    const room = onlineRoom();
    expect(room).toMatchObject({ phase: 'lobby', provider: null, item: null });
    const opened = act(room, 'two', { type: 'open', revision: room.revision, activity: 'watch', provider: 'youtube' });
    expect(opened).toMatchObject({ phase: 'browsing', provider: 'youtube', leaderId: 'two' });
    expect(attempt(opened, 'one', { type: 'open', revision: opened.revision, activity: 'watch', provider: 'prime' }).error).toBeDefined();
    expect(attempt(room, 'one', { type: 'open', revision: room.revision, activity: 'watch', provider: 'hotstar' }).error).toBeDefined();
  });

  test('a partner can take over choosing when the chooser is away', () => {
    let room = opened(onlineRoom(), 'one', 'youtube');
    room = presence(room, 'one', false, now + 1_000);
    room = act(room, 'two', { type: 'open', revision: room.revision, activity: 'watch', provider: 'crunchyroll' }, now + 1_100);
    expect(room).toMatchObject({ leaderId: 'two', provider: 'crunchyroll', phase: 'browsing' });
  });

  test('hello records the device and drops unknown services', () => {
    let room = onlineRoom();
    room = act(room, 'two', { type: 'hello', platform: 'android', providers: ['youtube', 'prime', 'hotstar'] });
    expect(room.devices.two).toEqual({ platform: 'android', providers: ['youtube', 'prime'] });
  });

  test('open rejects a provider an online partner’s device can’t play', () => {
    let room = onlineRoom();
    room = act(room, 'two', { type: 'hello', platform: 'android', providers: ['youtube', 'crunchyroll', 'prime', 'sample'] });
    const netflix = attempt(room, 'one', { type: 'open', revision: room.revision, activity: 'watch', provider: 'netflix' });
    expect(netflix.error).toBe('Netflix plays on Mac for now, so Two can’t watch it on their phone.');
    expect(opened(room, 'one', 'youtube').provider).toBe('youtube');
    const away = presence(room, 'two', false, now + 1_000);
    expect(opened(away, 'one', 'netflix').provider).toBe('netflix');
  });

  test('select validates host and watch pattern', () => {
    const room = opened(onlineRoom(), 'one', 'youtube');
    const home = attempt(room, 'one', { type: 'select', revision: room.revision, url: 'https://www.youtube.com/', title: 'Home', positionMs: 0 });
    expect(home.error).toBe('That page isn’t a title on YouTube.');
    const forged = attempt(room, 'one', { type: 'select', revision: room.revision, url: 'https://evil.example/watch?v=dQw4w9WgXcQ', title: 'x', positionMs: 0 });
    expect(forged.error).toBe('That page isn’t a title on YouTube.');
    const url = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
    const chosen = act(room, 'one', { type: 'select', revision: room.revision, url, title: '  Never gonna  ', positionMs: 42_000 });
    expect(chosen.item).toEqual({ id: 'youtube:dQw4w9WgXcQ', provider: 'youtube', title: 'Never gonna', url, durationMs: 0 });
    expect(chosen).toMatchObject({ phase: 'playback', provider: 'youtube' });
    expect(chosen.timeline).toMatchObject({ positionMs: 42_000, playing: false, intent: true });
  });

  test('select during a live share stops the share then loads', () => {
    let room = opened(onlineRoom());
    room = act(room, 'one', { type: 'shareStart', revision: room.revision });
    const shareId = room.share.id;
    room = act(room, 'one', { type: 'shareLive', shareId });
    room = choose(room, 'one', sampleUrl, 3_000);
    expect(room).toMatchObject({ phase: 'closingShare', item: null });
    room = act(act(room, 'two', { type: 'shareStopped', shareId }), 'one', { type: 'shareStopped', shareId });
    expect(room).toMatchObject({ phase: 'playback', share: { status: 'off' } });
    expect(room.item?.id).toBe(sampleId);
    expect(room.timeline.positionMs).toBe(3_000);
  });

  test('return from browsing with a share goes to lobby after both stop', () => {
    let room = opened(onlineRoom());
    room = act(room, 'one', { type: 'shareStart', revision: room.revision });
    const shareId = room.share.id;
    room = act(room, 'one', { type: 'return', revision: room.revision });
    expect(room.phase).toBe('closingShare');
    room = act(act(room, 'two', { type: 'shareStopped', shareId }), 'one', { type: 'shareStopped', shareId });
    expect(room).toMatchObject({ phase: 'lobby', provider: null, item: null, share: { status: 'off' } });
    const quiet = act(opened(onlineRoom()), 'one', { type: 'return', revision: 1 + onlineRoom().revision });
    expect(quiet).toMatchObject({ phase: 'lobby', provider: null });
  });

  test('pass during a share hands over after it stops', () => {
    let room = opened(onlineRoom());
    room = act(room, 'one', { type: 'shareStart', revision: room.revision });
    const shareId = room.share.id;
    room = act(room, 'one', { type: 'pass', revision: room.revision });
    expect(room).toMatchObject({ phase: 'closingShare', leaderId: 'one' });
    room = act(act(room, 'two', { type: 'shareStopped', shareId }), 'one', { type: 'shareStopped', shareId });
    expect(room).toMatchObject({ phase: 'browsing', leaderId: 'two', provider: 'sample' });
  });

  test('shareHidden only from the owner', () => {
    let room = opened(onlineRoom(), 'one', 'sample', 'app-1');
    room = act(room, 'one', { type: 'shareStart', revision: room.revision }, now, 'app-1');
    const shareId = room.share.id;
    expect(attempt(room, 'one', { type: 'shareHidden', shareId, hidden: true }, now, 'app-2').state).toBe(room);
    expect(attempt(room, 'two', { type: 'shareHidden', shareId, hidden: true }).state).toBe(room);
    room = act(room, 'one', { type: 'shareHidden', shareId, hidden: true }, now, 'app-1');
    expect(room.share.hidden).toBe(true);
    room = act(room, 'one', { type: 'shareStop', shareId }, now, 'app-1');
    room = act(act(room, 'two', { type: 'shareStopped', shareId }), 'one', { type: 'shareStopped', shareId }, now, 'app-1');
    expect(room.share).toMatchObject({ status: 'off', hidden: false });
  });

  test('player durationMs fills an unknown duration', () => {
    let room = selected();
    expect(room.item?.durationMs).toBe(0);
    room = act(room, 'one', { type: 'player', generation: room.generation, status: 'ready', positionMs: 0, durationMs: 5_400_000 });
    expect(room.item?.durationMs).toBe(5_400_000);
    room = act(room, 'two', { type: 'player', generation: room.generation, status: 'ready', positionMs: 0, durationMs: 5_300_000 });
    expect(room.item?.durationMs).toBe(5_400_000);
    expect(room.timeline.playing).toBe(true);
  });

  test('an ad holds the film and is reported as the reason', () => {
    let room = ready(ready(selected(), 'one'), 'two');
    room = act(room, 'two', { type: 'player', generation: room.generation, status: 'buffering', reason: 'ad', positionMs: 1_000 }, now + 1_900);
    expect(room.timeline).toMatchObject({ playing: false, intent: true, positionMs: 1_000 });
  });

  test('a signed-out partner is blocked with the signin reason', () => {
    let room = selected();
    room = act(room, 'two', { type: 'player', generation: room.generation, status: 'blocked', reason: 'signin', positionMs: 0 });
    expect(room.players.two).toMatchObject({ status: 'blocked', reason: 'signin' });
  });

  test('a choice isn’t refused because the room changed a moment before', () => {
    let room = opened(onlineRoom());
    room = act(room, 'one', { type: 'shareStart', revision: room.revision });
    const stale = room.revision;
    room = act(room, 'one', { type: 'shareLive', shareId: room.share.id });
    const chosen = act(room, 'one', { type: 'select', revision: stale, url: sampleUrl, title: 'Sync test', positionMs: 0 });
    expect(chosen.phase).toBe('closingShare');
  });

  test('a partner who can’t play the service doesn’t hold the film', () => {
    let room = presence(createRoom(members, now), 'one', true, now);
    room = opened(room, 'one', 'netflix');
    room = choose(room, 'one', 'https://www.netflix.com/watch/81234567');
    room = ready(room, 'one');
    expect(room.timeline.playing).toBe(true);
    room = presence(room, 'two', true, now + 5_900);
    room = act(room, 'two', { type: 'hello', platform: 'android', providers: ['youtube', 'sample'] }, now + 5_900);
    room = act(room, 'two', { type: 'player', generation: room.generation, status: 'blocked', reason: 'unavailable', positionMs: 0 }, now + 6_000);
    room = ready(room, 'one', now + 6_000, 5_000);
    expect(room.timeline).toMatchObject({ playing: true, positionMs: 5_000 });
  });

  test('choosing and handing over check the partner’s device', () => {
    let room = opened(presence(createRoom(members, now), 'one', true, now), 'one', 'netflix');
    room = presence(room, 'two', true, now + 1_000);
    room = act(room, 'two', { type: 'hello', platform: 'android', providers: ['youtube', 'sample'] });
    const why = 'Netflix plays on Mac for now, so Two can’t watch it on their phone.';
    expect(attempt(room, 'one', { type: 'select', revision: room.revision, url: 'https://www.netflix.com/watch/81234567', title: 'x', positionMs: 0 }).error).toBe(why);
    expect(attempt(room, 'one', { type: 'pass', revision: room.revision }).error).toBe(why);
  });

  test('while watching, either of you can move you both on to another title on the service', () => {
    let room = opened(onlineRoom(), 'one', 'youtube');
    room = act(room, 'one', { type: 'select', revision: room.revision, url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'First', positionMs: 0 });
    room = ready(ready(room, 'one'), 'two');
    const generation = room.generation;
    const next = 'https://www.youtube.com/watch?v=9bZkp7q19f0';
    const moved = act(room, 'two', { type: 'select', revision: room.revision, url: next, title: 'Next', positionMs: 0 }, now + 60_000);
    expect(moved).toMatchObject({ phase: 'playback', leaderId: 'one', item: { id: 'youtube:9bZkp7q19f0', url: next, title: 'Next' } });
    expect(moved.timeline).toMatchObject({ positionMs: 0, playing: false, intent: true });
    expect(moved.generation).toBeGreaterThan(generation);
    expect(attempt(moved, 'one', { type: 'select', revision: moved.revision, url: next, title: 'Next', positionMs: 0 }).state).toBe(moved);
    expect(attempt(moved, 'one', { type: 'select', revision: moved.revision, url: sampleUrl, title: 'x', positionMs: 0 }).error).toBe('That page isn’t a title on YouTube.');
  });

  test('legacy browsing room migrates to lobby', () => {
    const { provider: _provider, devices: _devices, after: _after, ...rest } = onlineRoom();
    const legacy = { ...rest, phase: 'browsing', pendingItem: null, share: { id: 0, status: 'off', acknowledged: [], ownerInstance: null } } as unknown as RoomState;
    const moved = presence(legacy, 'one', false, now + 1_000);
    expect(moved).toMatchObject({ phase: 'lobby', provider: null, devices: {}, after: null });
    expect('pendingItem' in moved).toBe(false);
    const oldFilm = { ...rest, phase: 'playback', item: { id: 'sync-test', provider: 'test', title: 'Sync test', durationMs: 90_000, mediaPath: '/media/sync-test.mp4' } } as unknown as RoomState;
    expect(presence(oldFilm, 'two', false, now + 1_000)).toMatchObject({ phase: 'lobby', item: null });
  });
});


describe('picking a film together', () => {
  const pick = (room: RoomState, who: string, n: number, picked = true) =>
    act(room, who, { type: 'pick', id: `title-${n}`, title: `Film ${n}`, kind: n % 2 ? 'movie' : 'series', poster: null, picked });
  const ids = (room: RoomState, who: string) => room.picks[who].map(({ id }) => id);

  test('each of you picks what you would watch, and the same pick from both is a match', () => {
    let room = pick(pick(onlineRoom(), 'one', 1), 'one', 2);
    expect(ids(room, 'one')).toEqual(['title-1', 'title-2']);
    expect(room.match).toBeNull();
    room = pick(room, 'two', 3);
    expect(room.match).toBeNull();
    room = pick(room, 'two', 2);
    expect(room.match).toEqual({ id: 'title-2', title: 'Film 2', kind: 'series', poster: null });
  });

  test('picking the same film twice is one pick, and taking it back removes the match', () => {
    let room = pick(pick(onlineRoom(), 'one', 1), 'one', 1);
    expect(room.picks.one).toHaveLength(1);
    room = pick(room, 'two', 1);
    expect(room.match?.id).toBe('title-1');
    room = pick(room, 'two', 1, false);
    expect(room.picks.two).toEqual([]);
    expect(room.match).toBeNull();
  });

  test('when a match is taken back, another film you both picked becomes the match', () => {
    let room = onlineRoom();
    for (const n of [1, 2]) room = pick(pick(room, 'one', n), 'two', n);
    expect(room.match?.id).toBe('title-2');
    room = pick(room, 'one', 2, false);
    expect(room.match?.id).toBe('title-1');
  });

  test('a poster is kept only if it is an https address', () => {
    const room = act(onlineRoom(), 'one', { type: 'pick', id: 'a', title: 'A', kind: 'movie', poster: 'https://img.example.com/a.jpg', picked: true });
    expect(room.picks.one[0].poster).toBe('https://img.example.com/a.jpg');
    const plain = act(onlineRoom(), 'one', { type: 'pick', id: 'a', title: 'A', kind: 'movie', poster: 'javascript:alert(1)', picked: true });
    expect(plain.picks.one[0].poster).toBeNull();
  });

  test('picks are made from the room, for catalog titles, a few at a time', () => {
    const room = onlineRoom();
    const browsing = opened(room, 'one', 'youtube');
    expect(attempt(browsing, 'two', { type: 'pick', id: 'a', title: 'A', kind: 'movie', poster: null, picked: true }).error).toBe('Go back to the room to pick films.');
    expect(attempt(room, 'one', { type: 'pick', id: 'not a catalog id!', title: 'A', kind: 'movie', poster: null, picked: true }).error).toBe('That title isn’t available to pick.');
    expect(attempt(room, 'one', { type: 'pick', id: 'a', title: '   ', kind: 'movie', poster: null, picked: true }).error).toBe('That title isn’t available to pick.');
    let full = room;
    for (let n = 0; n < 40; n += 1) full = pick(full, 'one', n);
    expect(attempt(full, 'one', { type: 'pick', id: 'one-more', title: 'x', kind: 'movie', poster: null, picked: true }).error).toBe('You have picked a lot already. Take one back first.');
  });

  test('starting the film you matched on takes it off both of your lists', () => {
    let room = onlineRoom();
    for (const n of [1, 2]) room = pick(room, 'one', n);
    room = pick(room, 'two', 2);
    room = act(room, 'two', { type: 'choose', provider: 'sample', url: sampleUrl, title: 'Film 2', positionMs: 0, titleId: 'title-2' });
    expect(room.item?.id).toBe(sampleId);
    expect(room.match).toBeNull();
    expect(ids(room, 'one')).toEqual(['title-1']);
    expect(room.picks.two).toEqual([]);
  });

  test('a choice that is turned down leaves the picks alone', () => {
    let room = pick(pick(onlineRoom(), 'one', 1), 'two', 1);
    const refused = attempt(room, 'two', { type: 'choose', provider: 'youtube', url: sampleUrl, title: 'x', positionMs: 0, titleId: 'title-1' });
    expect(refused.error).toBeDefined();
    expect(refused.state.match?.id).toBe('title-1');
  });

  test('rooms saved before picks existed still open', () => {
    const { picks: _picks, match: _match, ratings: _ratings, finished: _finished, ...old } = onlineRoom();
    const room = presence(old as unknown as RoomState, 'one', false, now + 1_000);
    expect(room).toMatchObject({ picks: {}, match: null, ratings: {}, finished: false });
  });
});

describe('after the film', () => {
  function finishedRoom() {
    let room = selected();
    room = act(room, 'one', { type: 'player', generation: room.generation, status: 'ready', positionMs: 0, durationMs: 60_000 });
    room = act(room, 'two', { type: 'player', generation: room.generation, status: 'ready', positionMs: 0 });
    const end = now + 900 + 60_000;
    room = act(room, 'one', { type: 'player', generation: room.generation, status: 'ended', positionMs: 60_000 }, end);
    return act(room, 'two', { type: 'player', generation: room.generation, status: 'ended', positionMs: 60_000 }, end);
  }

  test('the room knows the film is finished, and that stops when you watch on or pick another', () => {
    const room = finishedRoom();
    expect(room.finished).toBe(true);
    expect(selected().finished).toBe(false);
    const again = act(room, 'one', { type: 'play', revision: room.revision }, now + 70_000);
    expect(again.finished).toBe(false);
    const lobby = act(room, 'two', { type: 'return', revision: room.revision }, now + 70_000);
    expect(lobby).toMatchObject({ finished: false, phase: 'lobby' });
  });

  test('a film can be rated once it has finished, with one to five stars', () => {
    const early = selected();
    expect(attempt(early, 'one', { type: 'rate', stars: 4 }).error).toBe('Rate it once the film has finished.');
    const room = finishedRoom();
    for (const stars of [0, 6, 2.5]) expect(attempt(room, 'one', { type: 'rate', stars }).error).toBe('Rate it from one to five stars.');
    expect(act(room, 'one', { type: 'rate', stars: 4 }).ratings).toEqual({ one: 4 });
    const changed = act(act(room, 'one', { type: 'rate', stars: 4 }), 'one', { type: 'rate', stars: 5 });
    expect(changed.ratings).toEqual({ one: 5 });
  });

  test('your partner’s rating stays hidden until you have rated', () => {
    let room = act(finishedRoom(), 'two', { type: 'rate', stars: 5 });
    expect(publicRoom(room, 'one')).toMatchObject({ ratings: {}, rated: ['two'] });
    expect(publicRoom(room, 'two')).toMatchObject({ ratings: { two: 5 }, rated: ['two'] });
    room = act(room, 'one', { type: 'rate', stars: 3 });
    expect(publicRoom(room, 'one')).toMatchObject({ ratings: { one: 3, two: 5 }, rated: ['two', 'one'] });
    expect(publicRoom(room, 'two').ratings).toEqual({ one: 3, two: 5 });
  });

  test('a new film starts with no ratings', () => {
    const room = act(finishedRoom(), 'one', { type: 'rate', stars: 4 });
    const next = act(room, 'two', { type: 'select', revision: room.revision, url: `${api}/sample/watch/second`, title: 'Next', positionMs: 0 }, now + 80_000);
    expect(next).toMatchObject({ ratings: {}, finished: false, item: { id: 'sample:second' } });
  });
});

describe('what each device has signed in to', () => {
  test('hello records the services you have signed in to and your time zone', () => {
    let room = onlineRoom();
    room = act(room, 'two', { type: 'hello', platform: 'android', providers: ['youtube', 'prime'], connected: ['youtube', 'prime', 'hotstar'], tz: 'Asia/Dubai' });
    expect(room.devices.two).toEqual({ platform: 'android', providers: ['youtube', 'prime'], connected: ['youtube', 'prime'], tz: 'Asia/Dubai' });
    expect(attempt(room, 'two', { type: 'hello', platform: 'android', providers: ['youtube', 'prime'], connected: ['prime', 'youtube'], tz: 'Asia/Dubai' }).state).toBe(room);
  });
});
