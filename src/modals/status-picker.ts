import { App, FuzzySuggestModal } from "obsidian";

/**
 * Pick a status to apply to the selected notes, from the statuses and labels
 * the caller passes: reading statuses for papers, topic statuses for the
 * user's own notes.
 */
export class StatusPickerModal<T extends string> extends FuzzySuggestModal<T> {
  private resolved = false;

  private constructor(
    app: App,
    private statuses: readonly T[],
    private labels: Record<T, string>,
    placeholder: string,
    private done: (status: T | null) => void
  ) {
    super(app);
    this.setPlaceholder(placeholder);
  }

  /** Open the picker, resolving to the chosen status or null if dismissed. */
  static pick<T extends string>(
    app: App,
    statuses: readonly T[],
    labels: Record<T, string>,
    placeholder: string
  ): Promise<T | null> {
    return new Promise((resolve) => {
      new StatusPickerModal(app, statuses, labels, placeholder, resolve).open();
    });
  }

  getItems(): T[] {
    return [...this.statuses];
  }

  getItemText(status: T): string {
    return this.labels[status];
  }

  onChooseItem(status: T): void {
    this.settle(status);
  }

  onClose(): void {
    // onChooseItem fires before onClose, so defer to let a choice win.
    window.setTimeout(() => this.settle(null), 50);
  }

  private settle(status: T | null): void {
    if (this.resolved) return;
    this.resolved = true;
    this.done(status);
  }
}
