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
  const backdrop = renderer.root.findAll((node) => typeof node.type === 'string' && StyleSheet.flatten(node.props.style)?.backgroundColor === '#171827')[0];
  expect(StyleSheet.flatten(backdrop.props.style)).toMatchObject({ paddingTop: 24, paddingBottom: 48 });
  act(() => renderer.unmount());
});
