import { QueryClientProvider } from "@tanstack/react-query";
import { createBrowserRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { queryClient } from "@/lib/data";
import { useLiveStatus } from "@/lib/live";
import { Button } from "@/ui/button";
import { Toaster } from "@/ui/sonner";
import { ErrorState } from "@/ui/states";
import { TooltipProvider } from "@/ui/tooltip";
import { routes } from "./routes";

const router = createBrowserRouter(routes);

export function App() {
  const live = useLiveStatus();
  if (live === "unauthorized") {
    return (
      <main className="flex h-dvh">
        <ErrorState
          title="Couldn’t connect to Vataha"
          description="Try again or run vataha open on this computer."
          action={<Button onClick={() => window.location.reload()}>Try again</Button>}
        />
      </main>
    );
  }
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router} />
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}
