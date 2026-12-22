import { Component, type ErrorInfo, type ReactNode } from "react";
import { ErrorScreen, type Recovery } from "./ErrorScreen.tsx";

/*
 * Error boundaries: a view, a panel or the whole window that throws while rendering shows what went
 * wrong and ways out (try again, reload, rescan, reset its saved state, clear user data) instead of a
 * blank window. One around the app (main.tsx), one around each view and side panel (App.tsx): a view
 * that breaks leaves the title bar, the trees and the other views working.
 */

export interface ErrorBoundaryProps {
  /** What broke, for its title: "Code view", "Details", "React App Explorer". */
  area: string;
  /** app: the whole window; view: the editor area; panel: a side panel (compact). */
  kind: "app" | "view" | "panel";
  /** When one of these changes (another project, a rescan), the boundary tries its children again. */
  resetKeys?: readonly unknown[];
  recovery?: Recovery;
  children: ReactNode;
}

interface State {
  error?: Error;
  componentStack?: string;
  /** Times "Try again" was pressed for this error: after the second, it says so. */
  tries: number;
  /** `resetKeys` as last rendered. */
  keys?: readonly unknown[];
}

const changed = (a: readonly unknown[] = [], b: readonly unknown[] = []) => a.length !== b.length || a.some((k, i) => !Object.is(k, b[i]));

export class ErrorBoundary extends Component<ErrorBoundaryProps, State> {
  state: State = { tries: 0, keys: this.props.resetKeys };

  static getDerivedStateFromProps(props: ErrorBoundaryProps, state: State): Partial<State> | null {
    if (!changed(state.keys, props.resetKeys)) return null;
    return state.error ? { keys: props.resetKeys, error: undefined, componentStack: undefined, tries: 0 } : { keys: props.resetKeys };
  }

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    this.setState({ componentStack: info.componentStack ?? undefined });
    console.error(`[pervidere] ${this.props.area} crashed`, error, info.componentStack);
  }

  retry = () => this.setState((s) => ({ error: undefined, componentStack: undefined, tries: s.tries + 1 }));

  render() {
    const { error, componentStack, tries } = this.state;
    if (!error) return this.props.children;
    return <ErrorScreen area={this.props.area} kind={this.props.kind} error={error} componentStack={componentStack} tries={tries} onRetry={this.retry} recovery={this.props.recovery} />;
  }
}
