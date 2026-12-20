import type { Db } from "../db/db";
import { hostingConnections } from "./connections";

/** Process-only, URL-scoped credentials: never saved in origin or passed in argv. */
export function cloneAuth(db: Db, source: string): Record<string, string> {
  if (!source.startsWith("https://")) return {};
  const url = new URL(source);
  if (url.username || url.password) return {};
  const connection = hostingConnections(db).secret(url.host.toLowerCase());
  if (!connection?.token) return {};
  const username = connection.provider === "gitlab" ? "oauth2" : "x-bitbucket-api-token-auth";
  const basic = Buffer.from(`${username}:${connection.token}`).toString("base64");
  return {
    GIT_CONFIG_COUNT: "4",
    GIT_CONFIG_KEY_0: `http.${url.origin}/.extraHeader`,
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
    GIT_CONFIG_KEY_1: "http.followRedirects",
    GIT_CONFIG_VALUE_1: "false",
    GIT_CONFIG_KEY_2: "credential.helper",
    GIT_CONFIG_VALUE_2: "",
    GIT_CONFIG_KEY_3: "http.sslVerify",
    GIT_CONFIG_VALUE_3: "true",
    GIT_TRACE: "0",
    GIT_TRACE_CURL: "0",
    GIT_CURL_VERBOSE: "0",
    GIT_TRACE_PACKET: "0",
    GIT_TRACE2: "0",
    GIT_TRACE2_EVENT: "0",
    GIT_TRACE2_PERF: "0",
  };
}
