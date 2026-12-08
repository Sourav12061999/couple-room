/* global jest */
// Native modules are unavailable under Jest; UI tests only need inert stand-ins.
jest.mock('react-native-webrtc', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    RTCPeerConnection: jest.fn(),
    RTCIceCandidate: jest.fn(),
    RTCSessionDescription: jest.fn(),
    MediaStream: jest.fn(() => ({ toURL: () => 'stream-url', getVideoTracks: () => [] })),
    mediaDevices: { getDisplayMedia: jest.fn(), getUserMedia: jest.fn() },
    RTCView: (props) => React.createElement(View, { ...props, testID: 'rtc-view' }),
  };
});
// The in-app browser is a native Fabric component: an inert view that keeps
// its props, and commands that record their calls.
jest.mock('./src/native/specs/CoupleWebViewNativeComponent.ts', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    __esModule: true,
    default: React.forwardRef((props, ref) => React.createElement(View, { ...props, ref, testID: 'couple-web-view' })),
    Commands: { loadUrl: jest.fn(), evaluate: jest.fn(), goBack: jest.fn() },
  };
});
jest.mock('react-native-keychain', () => {
  const values = new Map();
  return {
    getGenericPassword: jest.fn(async ({ service }) => (values.has(service) ? { username: 'couple-room', password: values.get(service) } : false)),
    setGenericPassword: jest.fn(async (_username, password, { service }) => { values.set(service, password); return true; }),
    resetGenericPassword: jest.fn(async ({ service }) => values.delete(service)),
  };
});
jest.mock('@react-native-community/slider', () => {
  const React = require('react');
  const { View } = require('react-native');
  return { __esModule: true, default: (props) => React.createElement(View, { ...props, testID: 'slider' }) };
});
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
