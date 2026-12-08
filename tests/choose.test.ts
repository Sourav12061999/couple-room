import { describe, expect, test } from 'bun:test';
import { enabledProviders } from '../worker/providers';
import { applyCommand, createRoom, presence, type RoomCommand, type RoomState } from '../worker/room-state';

const members: [{ id: string; email: string }, { id: string; email: string }] = [
  { id: 'one', email: 'one@example.com' },
  { id: 'two', email: 'two@example.com' },
];
const now = 10_000;
const api = 'https://api.example.com';
const providers = enabledProviders({ TEST_MEDIA_ENABLED: 'true' });
const episode = `${api}/sample/watch/letters-1x02`;

function lobby() {
  return presence(presence(createRoom(members, now), 'one', true, now), 'two', true, now);
}

function attempt(room: RoomState, who: string, command: RoomCommand, instance = who) {
  return applyCommand(room, who, command, now, providers, api, instance);
}

function act(room: RoomState, who: string, command: RoomCommand, instance = who) {
  const result = attempt(room, who, command, instance);
  expect(result.error).toBeUndefined();
  return result.state;
}

const choose = (provider = 'sample', url = episode, title = 'Letters, episode 2'): RoomCommand => ({ type: 'choose', provider, url, title, positionMs: 0 });

describe('choosing a title from the cards', () => {
  test('starts the title for both of you straight from the lobby', () => {
    const room = act(lobby(), 'one', choose());
    expect(room.phase).toBe('playback');
    expect(room.provider).toBe('sample');
    expect(room.item).toMatchObject({ id: 'sample:letters-1x02', title: 'Letters, episode 2', url: episode });
    expect(room.leaderId).toBe('one');
    expect(room.timeline.intent).toBe(true);
    expect(room.players.one.status).toBe('loading');
    expect(room.players.two.status).toBe('loading');
  });

  test('works whoever picks, and does not depend on the room having stayed still', () => {
    const room = lobby();
    const moved = { ...room, revision: room.revision + 5 };
    expect(act(moved, 'two', choose()).leaderId).toBe('two');
  });

  test('refuses an address that is not a title on that service, or a service that is not offered', () => {
    expect(attempt(lobby(), 'one', choose('sample', 'https://evil.example.com/sample/watch/letters-1x02')).error).toContain('isn’t a title');
    expect(attempt(lobby(), 'one', choose('netflix', 'https://www.netflix.com/browse')).error).toContain('isn’t a title on Netflix');
    expect(attempt(lobby(), 'one', choose('hotstar')).error).toBe('That service isn’t available.');
  });

  test('says why when a partner’s phone cannot play the service', () => {
    let room = act(lobby(), 'one', { type: 'hello', platform: 'mac', providers: ['netflix', 'sample'] });
    room = act(room, 'two', { type: 'hello', platform: 'android', providers: ['sample'] });
    const result = attempt(room, 'one', choose('netflix', 'https://www.netflix.com/watch/80057281', 'Monsoon Letters'));
    expect(result.error).toBe('Netflix plays on Mac for now, so Two can’t watch it on their phone.');
    expect(result.state.phase).toBe('lobby');
    expect(act(room, 'one', choose()).phase).toBe('playback');
  });

  test('is not a way around a partner who is choosing, or around a film already playing', () => {
    const start = lobby();
    const browsing = act(start, 'one', { type: 'open', revision: start.revision, activity: 'watch', provider: 'sample' });
    expect(attempt(browsing, 'two', choose()).error).toBe('Your partner is choosing right now.');
    const playing = act(lobby(), 'one', choose());
    expect(attempt(playing, 'two', choose()).error).toBe('Go back to the room to pick something else.');
    const back = act(playing, 'two', { type: 'return', revision: playing.revision });
    expect(back.phase).toBe('lobby');
    expect(act(back, 'two', choose('sample', `${api}/sample/watch/letters-1x01`, 'Letters, episode 1')).item?.id).toBe('sample:letters-1x01');
  });

  test('moves the chooser from browsing a service to a card, after their share closes', () => {
    const start = lobby();
    let room = act(start, 'one', { type: 'open', revision: start.revision, activity: 'watch', provider: 'sample' });
    room = act(room, 'one', { type: 'shareStart', revision: room.revision });
    const shareId = room.share.id;
    room = act(room, 'one', choose());
    expect(room.phase).toBe('closingShare');
    room = act(room, 'one', { type: 'shareStopped', shareId });
    room = act(room, 'two', { type: 'shareStopped', shareId });
    expect(room.phase).toBe('playback');
    expect(room.item?.id).toBe('sample:letters-1x02');
  });
});
