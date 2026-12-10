import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";
import { createBrowserRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { connectStore, queryClient } from "@/lib/data";
import { startLive, useLiveStatus } from "@/lib/live";
import { VatahaMark } from "@/ui/identity";
import { Toaster } from "@/ui/sonner";
import { TooltipProvider } from "@/ui/tooltip";
import { routes } from "./routes";

const router = createBrowserRouter(routes);

export function App() {
  useEffect(startLive, []);
  useEffect(() => connectStore(), []);
  const live = useLiveStatus();
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        {live === "unauthorized" ? <SignedOut /> : <RouterProvider router={router} />}
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

/** The token is missing or wrong; only the link the CLI printed can fix that. */
function SignedOut() {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-4 bg-background p-6 text-center">
      <VatahaMark className="size-12 text-foreground" />
      <h1 role="status" className="text-display">
        Not signed in
      </h1>
      <p className="max-w-sm text-body text-muted-foreground">
        Open Vataha from the link it printed in your terminal.
      </p>
    </main>
  );
}
