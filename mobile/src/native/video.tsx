import React from 'react';
import { StyleSheet, View } from 'react-native';
import Video, { type VideoRef } from 'react-native-video';
import { Observable } from '../core/observable.ts';
import type { VideoAdapter } from '../core/playback.ts';
import { useObservable } from '../ui/useObservable.ts';

// Bridges PlaybackController's imperative calls to react-native-video's
// declarative props and events. ExoPlayer seeks exactly by default.

const seekTimeoutMs = 4_000;

export class NativeVideoAdapter extends Observable implements VideoAdapter {
  uri: string | null = null;
  // Changes on every load so the native player remounts: react-native-video
  // ignores a source equal to the current one, so a retry would never reload.
  loadKey = 0;
  paused = true;
  rate = 1;

  private ref: VideoRef | null = null;
  private position = 0;
  private positionAt = 0;
  private playing = false;
  private buffering = false;
  private error = false;
  private loadWaiter: ((ok: boolean) => void) | null = null;
  private seekWaiter: ((ok: boolean) => void) | null = null;
  private seekTimer: ReturnType<typeof setTimeout> | null = null;

  readonly attach = (ref: VideoRef | null) => { this.ref = ref; };

  load(uri: string): Promise<boolean> {
    this.loadWaiter?.(false);
    this.error = false;
    this.playing = false;
    this.buffering = false;
    this.setPosition(0);
    this.uri = uri;
    this.loadKey += 1;
    this.paused = true;
    this.changed();
    return new Promise((resolve) => { this.loadWaiter = resolve; });
  }

  unload(): void {
    this.loadWaiter?.(false);
    this.loadWaiter = null;
    this.finishSeek(false);
    this.uri = null;
    this.paused = true;
    this.playing = false;
    this.changed();
  }

  seek(ms: number): Promise<boolean> {
    const ref = this.ref;
    if (!ref || !this.uri) return Promise.resolve(false);
    this.finishSeek(false);
    this.setPosition(ms);
    return new Promise((resolve) => {
      this.seekWaiter = resolve;
      this.seekTimer = setTimeout(() => this.finishSeek(true), seekTimeoutMs);
      ref.seek(ms / 1_000);
    });
  }

  play(): void {
    if (!this.paused) return;
    this.paused = false;
    this.changed();
  }

  pause(): void {
    if (this.paused) return;
    this.setPosition(this.positionMs());
    this.paused = true;
    this.playing = false;
    this.changed();
  }

  setRate(rate: number): void {
    if (this.rate === rate) return;
    this.setPosition(this.positionMs());
    this.rate = rate;
    this.changed();
  }

  positionMs(): number {
    if (!this.playing || this.paused || this.buffering) return this.position;
    return this.position + (performance.now() - this.positionAt) * this.rate;
  }

  isPlaying(): boolean { return this.playing && !this.paused && !this.buffering; }
  failed(): boolean { return this.error; }

  handleLoad(): void {
    this.loadWaiter?.(true);
    this.loadWaiter = null;
  }

  handleError(): void {
    this.error = true;
    this.loadWaiter?.(false);
    this.loadWaiter = null;
    this.finishSeek(false);
  }

  handleProgress(seconds: number): void { this.setPosition(seconds * 1_000); }

  handleSeek(seconds: number): void {
    this.setPosition(seconds * 1_000);
    this.finishSeek(true);
  }

  handleBuffer(isBuffering: boolean): void {
    this.setPosition(this.positionMs());
    this.buffering = isBuffering;
  }

  handlePlaybackState(isPlaying: boolean): void {
    this.setPosition(this.positionMs());
    this.playing = isPlaying;
  }

  private setPosition(ms: number): void {
    this.position = Math.max(0, ms);
    this.positionAt = performance.now();
  }

  private finishSeek(ok: boolean): void {
    if (this.seekTimer) clearTimeout(this.seekTimer);
    this.seekTimer = null;
    this.seekWaiter?.(ok);
    this.seekWaiter = null;
  }
}

export function RoomVideo({ adapter, label }: { adapter: NativeVideoAdapter; label: string }) {
  useObservable(adapter);
  return (
    <View style={styles.frame} accessible accessibilityLabel={label}>
      {adapter.uri ? (
        <Video
          key={adapter.loadKey}
          ref={adapter.attach}
          source={{ uri: adapter.uri }}
          paused={adapter.paused}
          rate={adapter.rate}
          progressUpdateInterval={250}
          resizeMode="contain"
          playInBackground={false}
          onLoad={() => adapter.handleLoad()}
          onError={() => adapter.handleError()}
          onProgress={(event) => adapter.handleProgress(event.currentTime)}
          onSeek={(event) => adapter.handleSeek(event.currentTime)}
          onBuffer={(event) => adapter.handleBuffer(event.isBuffering)}
          onPlaybackStateChanged={(event) => adapter.handlePlaybackState(event.isPlaying)}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { width: '100%', aspectRatio: 16 / 9, backgroundColor: '#000', borderRadius: 18, overflow: 'hidden' },
});
