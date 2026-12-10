import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { STATE_KEY } from "@/lib/data";
import { sampleState } from "./sample-data";

/**
 * Renders `children` against sample data instead of the core: every data hook inside reads
 * `sampleState()`. For the dev-only preview route; wrap a feature component in it to see
 * it populated without a running crew.
 */
export function SampleData({ children }: { children: ReactNode }) {
  const [client] = useState(() => {
    const sample = new QueryClient({
      defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY, retry: false } },
    });
    sample.setQueryData(STATE_KEY, sampleState());
    return sample;
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
