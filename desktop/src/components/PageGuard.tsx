import { Component, type ReactNode } from "react";

/** If a page crashes, only that page shows a message with a way out; the rest of the app keeps working
 *  (without this one error blanks the whole window). */
export class PageGuard extends Component<{ children: ReactNode; onHome: () => void }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { console.error("Page crashed:", error); }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="glass p-6 max-w-xl mx-auto mt-10 text-center space-y-3">
        <div className="text-lg font-semibold">Something went wrong on this page</div>
        <p className="text-sm text-muted">Your work is saved. Try the page again, or go to the Dashboard.</p>
        <p className="text-xs text-faint break-words">{this.state.error.message}</p>
        <div className="flex justify-center gap-2">
          <button className="px-5 h-10 rounded-full grad-accent text-white font-medium" onClick={() => this.setState({ error: null })}>Try again</button>
          <button className="px-5 h-10 rounded-full border border-line bg-chip font-medium" onClick={() => { this.setState({ error: null }); this.props.onHome(); }}>Dashboard</button>
        </div>
      </div>
    );
  }
}
