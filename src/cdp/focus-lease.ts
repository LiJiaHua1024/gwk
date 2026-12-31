// Serialized foreground-focus lease so multiple tabs never fight over Page.bringToFront().
export class FocusLease {
  private tail: Promise<void> = Promise.resolve();

  async withFocus<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
    }
  }
}
