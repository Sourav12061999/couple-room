import type * as React from 'react';
import { codegenNativeCommands, codegenNativeComponent, type CodegenTypes, type HostComponent, type ViewProps } from 'react-native';

// The in-app browser for a streaming service (Android). Codegen reads this
// file to generate CoupleWebViewManagerInterface and the C++ props and
// events; the native side is android/app/src/main/java/dev/coupleroom/app/webview.
// The view loads `initialUrl` once, when it is created; later navigation goes
// through the loadUrl command. `setupScript` and `bridgeScript` run at
// document start in every frame.

// mainFrame and origin say which frame of the page sent the message.
type BridgeMessageEvent = Readonly<{ data: string; mainFrame: boolean; origin: string }>;
type NavigationStateEvent = Readonly<{ url: string; canGoBack: boolean; loading: boolean }>;

export interface NativeProps extends ViewProps {
  initialUrl?: string;
  userAgentMode?: CodegenTypes.WithDefault<'mobile' | 'desktop', 'mobile'>;
  bridgeScript?: string;
  setupScript?: string;
  allowProtectedMedia?: CodegenTypes.WithDefault<boolean, true>;
  onBridgeMessage?: CodegenTypes.DirectEventHandler<BridgeMessageEvent>;
  onNavigationState?: CodegenTypes.DirectEventHandler<NavigationStateEvent>;
}

export type CoupleWebViewComponent = HostComponent<NativeProps>;

interface NativeCommands {
  loadUrl: (viewRef: React.ComponentRef<CoupleWebViewComponent>, url: string) => void;
  evaluate: (viewRef: React.ComponentRef<CoupleWebViewComponent>, js: string) => void;
  goBack: (viewRef: React.ComponentRef<CoupleWebViewComponent>) => void;
}

export const Commands: NativeCommands = codegenNativeCommands<NativeCommands>({
  supportedCommands: ['loadUrl', 'evaluate', 'goBack'],
});

export default codegenNativeComponent<NativeProps>('CoupleWebView') as CoupleWebViewComponent;
