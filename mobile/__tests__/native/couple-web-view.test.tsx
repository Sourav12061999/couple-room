import React, { act } from 'react';
import ReactTestRenderer, { type ReactTestInstance, type ReactTestRenderer as Renderer } from 'react-test-renderer';
import { ProviderBrowser } from '../../src/core/browser.ts';
import { providerById } from '../../src/core/providers.ts';
import { CoupleWebView } from '../../src/native/CoupleWebView.tsx';
import { Commands } from '../../src/native/specs/CoupleWebViewNativeComponent.ts';

const commands = Commands as unknown as Record<'loadUrl' | 'evaluate' | 'goBack', jest.Mock>;
const watchUrl = 'https://www.youtube.com/watch?v=abcdefghijk';

function nativeView(renderer: Renderer): ReactTestInstance {
  return renderer.root.find((node) => typeof node.type === 'string' && node.props.testID === 'couple-web-view');
}

async function mount() {
  const browser = new ProviderBrowser({ platform: 'android', apiBase: 'https://rooms.example', now: () => 0 });
  browser.open(providerById('youtube')!, 'https://m.youtube.com/', 'browse');
  let renderer!: Renderer;
  await act(async () => {
    renderer = ReactTestRenderer.create(<CoupleWebView key={browser.session} browser={browser} />, { createNodeMock: () => ({}) });
  });
  return { browser, renderer };
}

beforeEach(() => { for (const command of Object.values(commands)) command.mockClear(); });

test('the native view gets the browser’s first page, scripts and user agent', async () => {
  const { renderer } = await mount();
  const view = nativeView(renderer);
  expect(view.props.initialUrl).toBe('https://m.youtube.com/');
  expect(view.props.userAgentMode).toBe('mobile');
  expect(view.props.setupScript).toContain('"provider":"youtube"');
  expect(view.props.bridgeScript).toContain('window.__coupleRoom');
  expect(view.props.allowProtectedMedia).toBe(true);
  expect(commands.loadUrl).not.toHaveBeenCalled();
  act(() => renderer.unmount());
});

test('the browser drives the view through its commands while mounted', async () => {
  const { browser, renderer } = await mount();
  await act(async () => { void browser.load(watchUrl); });
  expect(commands.evaluate).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('"op":"mode","mode":"watch"'));
  expect(commands.loadUrl).toHaveBeenCalledWith(expect.anything(), watchUrl);
  await act(async () => { browser.goBack(); });
  expect(commands.goBack).toHaveBeenCalledTimes(1);

  act(() => renderer.unmount());
  await act(async () => { browser.goBack(); });
  expect(commands.goBack).toHaveBeenCalledTimes(1);
});

test('bridge messages and navigation reach the browser', async () => {
  const { browser, renderer } = await mount();
  const view = nativeView(renderer);
  await act(async () => {
    view.props.onBridgeMessage({ nativeEvent: { data: JSON.stringify({ t: 'page', url: watchUrl, title: 'A film' }) } });
    view.props.onNavigationState({ nativeEvent: { url: watchUrl, canGoBack: true, loading: false } });
  });
  expect(browser.url).toBe(watchUrl);
  expect(browser.title).toBe('A film');
  expect(browser.canGoBack).toBe(true);
  act(() => renderer.unmount());
});

test('a page whose process died comes back in a fresh view on the same page', async () => {
  const { browser, renderer } = await mount();
  const first = nativeView(renderer);
  await act(async () => { first.props.onBridgeMessage({ nativeEvent: { data: JSON.stringify({ t: 'page', url: watchUrl, title: 'A film' }) } }); });
  await act(async () => { nativeView(renderer).props.onBridgeMessage({ nativeEvent: { data: '{"t":"crashed"}' } }); });
  const second = nativeView(renderer);
  expect(second).not.toBe(first);
  expect(second.props.initialUrl).toBe(watchUrl);
  commands.goBack.mockClear();
  browser.goBack();
  expect(commands.goBack).toHaveBeenCalledTimes(1);
  act(() => renderer.unmount());
});

test('each bridge message says which frame it came from', async () => {
  const { browser, renderer } = await mount();
  const view = nativeView(renderer);
  await act(async () => {
    view.props.onBridgeMessage({ nativeEvent: { data: JSON.stringify({ t: 'page', url: 'https://evil.example/', title: 'Not the page' }), mainFrame: false, origin: 'https://ads.example' } });
  });
  expect(browser.url).toBe('');
  await act(async () => {
    view.props.onBridgeMessage({ nativeEvent: { data: JSON.stringify({ t: 'page', url: watchUrl, title: 'A film' }), mainFrame: true, origin: 'https://m.youtube.com' } });
  });
  expect(browser.url).toBe(watchUrl);
  act(() => renderer.unmount());
});
