import React, { act } from 'react';
import { KeyboardAvoidingView, StyleSheet } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import App from '../../App';

jest.mock('react-native-safe-area-context', () => {
  const insets = { top: 24, bottom: 48, left: 0, right: 0 };
  return {
    SafeAreaProvider: ({ children }: { children: unknown }) => children,
    useSafeAreaInsets: () => insets,
  };
});

test('the app keeps content above the navigation bar', async () => {
  let renderer!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => { renderer = ReactTestRenderer.create(<App />); });
  const keyboard = renderer.root.findByType(KeyboardAvoidingView);
  // KeyboardAvoidingView replaces its own paddingBottom with the keyboard height.
  expect(StyleSheet.flatten(keyboard.props.style).paddingBottom).toBeUndefined();
  const backdrop = renderer.root.findAll((node) => typeof node.type === 'string' && StyleSheet.flatten(node.props.style)?.backgroundColor === '#1D1322')[0];
  expect(StyleSheet.flatten(backdrop.props.style)).toMatchObject({ paddingTop: 24, paddingBottom: 48 });
  act(() => renderer.unmount());
});

function textOf(renderer: ReactTestRenderer.ReactTestRenderer): string {
  return JSON.stringify(renderer.toJSON());
}

test('a saved sign-in with no connection waits for it instead of showing the email form', async () => {
  const read = (jest.requireMock('react-native-keychain') as { getGenericPassword: jest.Mock }).getGenericPassword;
  const original = read.getMockImplementation();
  // The device has a saved session, whatever address this build talks to.
  read.mockImplementation(async ({ service }: { service: string }) => (service.includes('session') ? { username: 'couple-room', password: 'saved-token' } : false));
  const realFetch = globalThis.fetch;
  globalThis.fetch = jest.fn(async () => { throw new Error('Network request failed'); }) as unknown as typeof fetch;
  let renderer!: ReactTestRenderer.ReactTestRenderer;
  try {
    await act(async () => { renderer = ReactTestRenderer.create(<App />); });
    const screen = textOf(renderer);
    expect(screen).toContain('Waiting for a connection');
    expect(screen).toContain('You’re still signed in');
    expect(screen).toContain('Use a different account');
    expect(screen).not.toContain('Save me a seat.');
  } finally {
    globalThis.fetch = realFetch;
    read.mockImplementation(original);
    act(() => renderer?.unmount());
  }
});
