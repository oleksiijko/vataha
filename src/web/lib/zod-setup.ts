import { z } from "zod";

// The page's CSP forbids eval. zod decides at schema definition whether to compile parsers
// with `new Function`, so this must run before any schema module is evaluated (main.tsx
// imports this file first); otherwise the browser logs a CSP violation for zod's probe.
z.config({ jitless: true });
