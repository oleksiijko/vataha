import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";
import { createBrowserRouter, Navigate } from "react-router";
import { RouterProvider } from "react-router/dom";
import { ApiError } from "@/lib/api";
import { getLiveStatus, startLive, subscribeLiveStatus } from "@/lib/live";
import { StatusPage } from "./status-page";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Live frames keep data fresh; a failed request is retried only when the core was unreachable.
      staleTime: Number.POSITIVE_INFINITY,
      retry: (failures, error) => error instanceof ApiError && error.status === 0 && failures < 3,
    },
  },
});

const router = createBrowserRouter([
  { path: "/", element: <StatusPage /> },
  { path: "*", element: <Navigate to="/" replace /> },
]);

/** Frames are not replayed, so after a reconnect everything is fetched again. */
function useRefetchOnReconnect() {
  useEffect(() => {
    let wasConnected = getLiveStatus() === "connected";
    let connectedBefore = wasConnected;
    return subscribeLiveStatus(() => {
      const connected = getLiveStatus() === "connected";
      if (connected && !wasConnected && connectedBefore) void queryClient.invalidateQueries();
      if (connected) connectedBefore = true;
      wasConnected = connected;
    });
  }, []);
}

export function App() {
  useEffect(startLive, []);
  useRefetchOnReconnect();
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}
