import { Component, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

interface Props {
  children: ReactNode;
  /** Optional label shown in the heading. Defaults to "Something went wrong". */
  heading?: string;
}

interface State {
  error: Error | null;
}

/**
 * React Error Boundary.
 *
 * Catches unhandled render errors (e.g. `new Date(undefined)`, unexpected
 * null fields from the API) so they show a recoverable error card instead of
 * unmounting the whole app with a blank screen.
 *
 * Wrap each page-level route with this boundary so a broken page doesn't
 * affect navigation to other pages.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error("[ErrorBoundary]", error);
  }

  retry = () => this.setState({ error: null });

  render() {
    if (this.state.error) {
      return (
        <div className="flex flex-col items-center justify-center py-24 px-6 text-center max-w-md mx-auto">
          <div className="w-16 h-16 rounded-2xl bg-destructive/10 flex items-center justify-center mb-4">
            <span className="text-destructive text-2xl font-bold">!</span>
          </div>
          <h3 className="text-lg font-semibold">
            {this.props.heading ?? "Something went wrong"}
          </h3>
          <p className="text-muted-foreground text-sm mt-2 max-w-xs leading-relaxed">
            {this.state.error.message}
          </p>
          <Button className="mt-6" variant="outline" onClick={this.retry}>
            Try Again
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}
