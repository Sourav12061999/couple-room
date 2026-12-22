// Android pauses the activity, and React Native reports AppState "background",
// while a system dialog such as screen-capture consent or a permission request
// is on top. Media wraps those requests here so the app can tell them apart
// from the person actually leaving the app.
export class SystemPrompts {
  onOpened?: () => void;
  onSettled?: () => void;
  private count = 0;

  get open(): boolean { return this.count > 0; }

  async around<T>(request: () => Promise<T>): Promise<T> {
    this.count += 1;
    if (this.count === 1) this.onOpened?.();
    try {
      return await request();
    } finally {
      this.count -= 1;
      if (this.count === 0) this.onSettled?.();
    }
  }
}

export const systemPrompts = new SystemPrompts();
