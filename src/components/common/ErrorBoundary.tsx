import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "./Button";

/** Keeps a rendering bug in one area from blanking the whole window. */
export class ErrorBoundary extends Component<{ children: ReactNode; area: string }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[${this.props.area}]`, error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
        <div className="text-sm font-medium">Something went wrong in {this.props.area}.</div>
        <div className="max-w-md text-xs text-muted selectable">{this.state.error.message}</div>
        <Button size="sm" onClick={() => this.setState({ error: null })}>
          Try again
        </Button>
      </div>
    );
  }
}
