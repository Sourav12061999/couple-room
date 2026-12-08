import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import type { BrowserPort, ProviderBrowser } from '../core/browser.ts';
import { bridgeSource } from '../providers/bundle.generated.ts';
import { useObservable } from '../ui/useObservable.ts';
import NativeCoupleWebView, { Commands } from './specs/CoupleWebViewNativeComponent.ts';

type NativeRef = React.ComponentRef<typeof NativeCoupleWebView>;

// Puts a ProviderBrowser on screen: the native web view loads the browser's
// first page itself, and its commands become the browser's port while it is
// mounted. Render it with `key={browser.session}`, only while
// `browser.provider` is set, so each service gets a fresh view.
// It has no accessibility label of its own, so screen readers reach the
// page's content.
export const CoupleWebView = React.memo(function BrowserView({ browser, style }: {
  browser: ProviderBrowser;
  style?: StyleProp<ViewStyle>;
}) {
  useObservable(browser);
  const ref = useRef<NativeRef>(null);
  // The address this view was created with. The native view loads it once.
  const [first] = useState(() => browser.initialUrl ?? '');
  // A page whose process died gets a fresh native view, on the page it was on.
  const [life, setLife] = useState({ count: 0, url: first });

  useEffect(() => {
    const port: BrowserPort = {
      load: (url) => { if (ref.current) Commands.loadUrl(ref.current, url); },
      evaluate: (js) => { if (ref.current) Commands.evaluate(ref.current, js); },
      goBack: () => { if (ref.current) Commands.goBack(ref.current); },
    };
    browser.attach(port);
    // Navigation asked for between the first render and now went to
    // initialUrl, which the native view has already read.
    if (life.count === 0 && browser.initialUrl && browser.initialUrl !== first) port.load(browser.initialUrl);
    return () => browser.detach(port);
    // A new life is a new native view: attach again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [browser, life.count]);

  return (
    <NativeCoupleWebView
      key={life.count}
      ref={ref}
      style={[styles.fill, style]}
      initialUrl={life.url}
      userAgentMode={browser.userAgentMode}
      bridgeScript={bridgeSource}
      setupScript={browser.setupScript}
      allowProtectedMedia
      onBridgeMessage={(event) => {
        const { data, mainFrame, origin } = event.nativeEvent;
        if (data === crashed) {
          setLife((current) => ({ count: current.count + 1, url: browser.url || browser.initialUrl || current.url }));
          return;
        }
        browser.receive(data, performance.now(), { mainFrame: mainFrame !== false, origin: origin ?? '' });
      }}
      onNavigationState={(event) => {
        const { url, canGoBack, loading } = event.nativeEvent;
        browser.navigated({ url, canGoBack, loading });
      }}
    />
  );
});

// Sent by CoupleWebView.kt when the page's process ended.
const crashed = '{"t":"crashed"}';

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: '#120B16' },
});
