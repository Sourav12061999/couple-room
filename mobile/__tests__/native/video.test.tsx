import React, { act } from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { NativeVideoAdapter, RoomVideo } from '../../src/native/video.tsx';

const mockMounts: string[] = [];

jest.mock('react-native-video', () => {
  const ReactModule = require('react');
  const { View } = require('react-native');
  const Video = ReactModule.forwardRef((props: { source: { uri: string } }, _ref: unknown) => {
    ReactModule.useEffect(() => { mockMounts.push(props.source.uri); }, []);
    return ReactModule.createElement(View, { testID: 'video' });
  });
  return { __esModule: true, default: Video };
});

test('loading the same video again remounts the player so it reloads', async () => {
  const adapter = new NativeVideoAdapter();
  let renderer!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => { renderer = ReactTestRenderer.create(<RoomVideo adapter={adapter} label="Your video" />); });
  await act(async () => { void adapter.load('https://rooms.example/media/sync-test.mp4'); });
  adapter.handleError();
  await act(async () => { void adapter.load('https://rooms.example/media/sync-test.mp4'); });
  expect(mockMounts).toEqual(['https://rooms.example/media/sync-test.mp4', 'https://rooms.example/media/sync-test.mp4']);
  act(() => renderer.unmount());
});
