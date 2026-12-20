import { readFile } from "node:fs/promises";
import { endianness } from "node:os";
import { join } from "node:path";
import { resolveExecutable, runFor } from "./process";

const LOOKUP_TIMEOUT_MS = 5_000;

/** Check the client end of the live loopback connection. HTTP headers alone
 * cannot distinguish different users on a shared machine. */
export async function ownsLoopbackClient(clientPort: number, serverPort: number): Promise<boolean> {
  if (process.platform === "win32") {
    const root = process.env.SystemRoot;
    if (!root) return false;
    const shell = resolveExecutable(
      join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    );
    if (!shell) return false;
    // Both ports come from Bun's socket, never request headers or the URL.
    const script = `
      $ErrorActionPreference = 'Stop'
      $tcp = Get-NetTCPConnection -State Established -LocalAddress 127.0.0.1 -LocalPort ${clientPort} -RemoteAddress 127.0.0.1 -RemotePort ${serverPort}
      $owner = Get-CimInstance Win32_Process -Filter ("ProcessId = " + $tcp.OwningProcess) | Invoke-CimMethod -MethodName GetOwnerSid
      if ($owner.ReturnValue -eq 0 -and $owner.Sid -eq [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value) { exit 0 }
      exit 1`;
    const result = await runFor(
      [shell, "-NoProfile", "-NonInteractive", "-Command", script],
      process.env,
      LOOKUP_TIMEOUT_MS,
    );
    return result?.code === 0;
  }

  const uid = process.getuid?.();
  if (uid === undefined) return false;
  if (process.platform === "darwin") {
    const lsof = resolveExecutable("/usr/sbin/lsof");
    if (!lsof) return false;
    const result = await runFor(
      [lsof, "-nP", "-a", "-u", String(uid), `-iTCP@127.0.0.1:${clientPort}`, "-Fn"],
      process.env,
      LOOKUP_TIMEOUT_MS,
    );
    return (
      result?.code === 0 &&
      result.out.split("\n").includes(`n127.0.0.1:${clientPort}->127.0.0.1:${serverPort}`)
    );
  }
  if (process.platform === "linux") {
    // procfs uses native byte order per 32-bit address word, including mapped IPv4.
    const ip = endianness() === "LE" ? "0100007F" : "7F000001";
    const mapped = endianness() === "LE" ? "0000000000000000FFFF0000" : "00000000000000000000FFFF";
    const port = (value: number) => value.toString(16).toUpperCase().padStart(4, "0");
    for (const [file, address] of [
      ["tcp", ip],
      ["tcp6", mapped + ip],
    ] as const) {
      const entries = await readFile(`/proc/net/${file}`, "utf8");
      const local = `${address}:${port(clientPort)}`;
      const remote = `${address}:${port(serverPort)}`;
      for (const row of entries.split("\n")) {
        const fields = row.trim().split(/\s+/);
        if (fields[1] === local && fields[2] === remote && fields[3] === "01") {
          return fields[7] === String(uid);
        }
      }
    }
  }
  return false;
}
