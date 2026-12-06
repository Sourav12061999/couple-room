import { describe, expect, test } from 'bun:test';
import { applyCommand, createRoom, presence, positionAt, reconcilePresence, type RoomCommand, type RoomState } from '../worker/room-state';
import { testItem } from '../worker/catalog';

const members: [{ id: string; email: string }, { id: string; email: string }] = [
  { id: 'one', email: 'one@example.com' },
  { id: 'two', email: 'two@example.com' },
];
const now = 10_000;

function onlineRoom() {
  return presence(presence(createRoom(members, now), 'one', true, now), 'two', true, now);
}

function act(room: RoomState, who: string, command: RoomCommand, at = now, instance = who) {
  const result = applyCommand(room, who, command, at, [testItem], instance);
  expect(result.error).toBeUndefined();
  return result.state;
}

function selected() {
  const room = onlineRoom();
  return act(room, 'one', { type: 'select', revision: room.revision, itemId: testItem.id });
}

function ready(room: RoomState, who: string, at = now, positionMs = 0) {
  return act(room, who, { type: 'player', generation: room.generation, status: 'ready', positionMs }, at);
}

describe('private watch room', () => {
  test('only the browsing lead can select or begin sharing, and control can be passed', () => {
    const room = onlineRoom();
    expect(applyCommand(room, 'two', { type: 'shareStart', revision: room.revision }, now, [testItem]).error).toBeDefined();
    expect(applyCommand(room, 'two', { type: 'select', revision: room.revision, itemId: testItem.id }, now, [testItem]).error).toBeDefined();
    const changed = act(room, 'one', { type: 'pass', revision: room.revision });
    expect(changed.leaderId).toBe('two');
    expect(act(changed, 'two', { type: 'shareStart', revision: changed.revision }).share.status).toBe('starting');
  });

  test('a selected video stays unavailable until the matching share stops on both devices', () => {
    let room = onlineRoom();
    room = act(room, 'one', { type: 'shareStart', revision: room.revision });
    const shareId = room.share.id;
    room = act(room, 'one', { type: 'select', revision: room.revision, itemId: testItem.id });
    expect(room.phase).toBe('closingShare');
    expect(room.item).toBeNull();
    room = act(room, 'two', { type: 'shareStopped', shareId });
    room = act(room, 'one', { type: 'shareStopped', shareId: shareId - 1 });
    expect(room.item).toBeNull();
    room = act(room, 'one', { type: 'shareStopped', shareId });
    expect(room.item?.id).toBe(testItem.id);
    expect(room.share.status).toBe('off');
    expect(room.timeline.playing).toBe(false);
  });

  test('a replacement device cannot confirm that the capture owner stopped sharing', () => {
    let room = onlineRoom();
    room = act(room, 'one', { type: 'shareStart', revision: room.revision }, now, 'original-app');
    const shareId = room.share.id;
    room = act(room, 'one', { type: 'select', revision: room.revision, itemId: testItem.id }, now, 'original-app');
    room = act(room, 'two', { type: 'shareStopped', shareId });
    const replacement = applyCommand(room, 'one', { type: 'shareStopped', shareId }, now, [testItem], 'another-app');
    expect(replacement.state.item).toBeNull();
    expect(replacement.state.share.acknowledged).toEqual(['two']);
    expect(act(room, 'one', { type: 'shareStopped', shareId }, now, 'original-app').item?.id).toBe(testItem.id);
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
    expect(room).toMatchObject({ phase: 'browsing', item: null });
    expect(room.players.two.status).toBe('idle');
  });

  test('disconnect ends active browsing capture and holds a choice until both confirm', () => {
    let room = onlineRoom();
    room = act(room, 'one', { type: 'shareStart', revision: room.revision });
    const shareId = room.share.id;
    room = act(room, 'one', { type: 'shareLive', shareId });
    room = act(room, 'one', { type: 'select', revision: room.revision, itemId: testItem.id });
    room = presence(room, 'one', false, now + 1_000);
    expect(room.item).toBeNull();
    expect(room.share.status).toBe('stopping');
    room = presence(room, 'one', true, now + 2_000);
    room = act(room, 'two', { type: 'shareStopped', shareId });
    expect(room.item).toBeNull();
    expect(act(room, 'one', { type: 'shareStopped', shareId }).item?.id).toBe(testItem.id);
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
