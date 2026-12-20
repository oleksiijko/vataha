import { lstatSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix, win32 } from "node:path";
import { type AutostartStatus, autostartInputSchema } from "@shared/install";
import { HttpError, json, type RouteModule, readBody } from "../http/server";
import { bunChildArgs, EMPTY_BUN_CONFIG } from "./bun-child";
import { resolveExecutable } from "./process";
import { isPackaged } from "./resources";

interface AutostartOptions {
  platform: NodeJS.Platform;
  home: string;
  configHome?: string;
  appData?: string;
  argv: string[];
  dataDir: string;
  port: number;
  path: string;
}
interface AutostartFile {
  path: string;
  content: string;
  link?: string;
}

const xml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
function systemd(value: string, command = false): string {
  const escaped = value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%");
  return `"${command ? escaped.replaceAll("$", () => "$$") : escaped}"`;
}
const desktop = (value: string) =>
  `"${value.replaceAll("\\", "\\\\\\\\").replaceAll('"', '\\\\"').replaceAll("`", "\\\\`").replaceAll("$", "\\\\$").replaceAll("%", "%%")}"`;
const windowsArg = (value: string) =>
  `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/g, "$1$1")}"`;
const vbs = (value: string) => `"${value.replaceAll('"', '""')}"`;

/** File paths and contents are pure so all OS formats can be checked on any host. */
export function autostartFiles(
  options: AutostartOptions,
  systemdAvailable: boolean,
): AutostartFile[] {
  const { platform, home, argv, dataDir, port, path } = options;
  if ([...argv, dataDir, path, home].some((value) => /[\r\n\0]/.test(value))) {
    throw new Error("Login startup paths cannot contain line breaks or NUL characters.");
  }
  const environment = { VATAHA_DATA_DIR: dataDir, VATAHA_PORT: String(port), PATH: path };
  if (platform === "darwin") {
    return [
      {
        path: posix.join(home, "Library/LaunchAgents/dev.vataha.plist"),
        content: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>dev.vataha</string>
<key>ProgramArguments</key><array>${argv.map((arg) => `<string>${xml(arg)}</string>`).join("")}</array>
<key>WorkingDirectory</key><string>${xml(dataDir)}</string>
<key>EnvironmentVariables</key><dict>${Object.entries(environment)
          .map(([key, value]) => `<key>${key}</key><string>${xml(value)}</string>`)
          .join("")}</dict>
<key>RunAtLoad</key><true/>
</dict></plist>
`,
      },
    ];
  }
  if (platform === "win32") {
    const startup = win32.join(
      options.appData ?? win32.join(home, "AppData/Roaming"),
      "Microsoft/Windows/Start Menu/Programs/Startup/vataha.vbs",
    );
    return [
      {
        path: startup,
        content: `Set shell = CreateObject("WScript.Shell")\r\nshell.CurrentDirectory = ${vbs(dataDir)}\r\n${Object.entries(
          environment,
        )
          .map(([key, value]) => `shell.Environment("PROCESS")(${vbs(key)}) = ${vbs(value)}`)
          .join("\r\n")}\r\nshell.Run ${vbs(argv.map(windowsArg).join(" "))}, 0, False\r\n`,
      },
    ];
  }
  if (platform !== "linux") throw new Error(`Start at login is not supported on ${platform}.`);
  const config = options.configHome ?? posix.join(home, ".config");
  if (systemdAvailable) {
    const unit = posix.join(config, "systemd/user/vataha.service");
    return [
      {
        path: unit,
        content: `[Unit]\nDescription=Vataha coding agents\n\n[Service]\nType=oneshot\nRemainAfterExit=yes\nWorkingDirectory=${systemd(dataDir)}\n${Object.entries(
          environment,
        )
          .map(([key, value]) => `Environment=${systemd(`${key}=${value}`)}`)
          .join(
            "\n",
          )}\nExecStart=${argv.map((arg) => systemd(arg, true)).join(" ")}\n\n[Install]\nWantedBy=default.target\n`,
      },
      {
        path: posix.join(config, "systemd/user/default.target.wants/vataha.service"),
        content: "",
        link: unit,
      },
    ];
  }
  return [
    {
      path: posix.join(config, "autostart/vataha.desktop"),
      content: `[Desktop Entry]\nType=Application\nName=Vataha\nExec=${["/usr/bin/env", ...Object.entries(environment).map(([key, value]) => `${key}=${value}`), ...argv].map(desktop).join(" ")}\nTerminal=false\nX-GNOME-Autostart-enabled=true\n`,
    },
  ];
}

export function cliCommand(dataDir: string): [string, ...string[]] {
  return [
    process.execPath,
    ...(isPackaged()
      ? []
      : [
          "--no-env-file",
          `--config=${join(dataDir, EMPTY_BUN_CONFIG)}`,
          join(import.meta.dir, "../../cli/index.ts"),
        ]),
  ];
}

function optionsFor(dataDir: string, port: number): AutostartOptions {
  return {
    platform: process.platform,
    home: homedir(),
    configHome: process.env.XDG_CONFIG_HOME,
    appData: process.env.APPDATA,
    argv: [...cliCommand(dataDir), "start", "--background", "--no-open"],
    dataDir,
    port,
    path: process.env.PATH ?? process.env.Path ?? "",
  };
}

function fileExists(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

function allFiles(options: AutostartOptions): AutostartFile[] {
  return options.platform === "linux"
    ? [...autostartFiles(options, true), ...autostartFiles(options, false)]
    : autostartFiles(options, false);
}

export function autostartStatus(dataDir: string, port: number): AutostartStatus {
  const files = allFiles(optionsFor(dataDir, port)).filter((file) => fileExists(file.path));
  const enabled =
    files.some(
      (file) =>
        file.path.endsWith(".plist") ||
        file.path.endsWith(".vbs") ||
        file.path.endsWith(".desktop"),
    ) ||
    (files.some((file) => file.link) &&
      files.some((file) => file.path.endsWith(".service") && !file.link));
  return {
    enabled,
    files: files.map((file) => file.path),
    message: enabled ? "Start at login is on." : "Start at login is off.",
  };
}

export function setAutostart(dataDir: string, port: number, enabled: boolean): AutostartStatus {
  if (enabled) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    bunChildArgs(dataDir);
  }
  const options = optionsFor(dataDir, port);
  const systemctl = process.platform === "linux" ? resolveExecutable("systemctl") : null;
  const hasSystemd =
    systemctl !== null &&
    Bun.spawnSync([systemctl, "--user", "show-environment"], {
      stdout: "ignore",
      stderr: "ignore",
      timeout: 5_000,
    }).exitCode === 0;
  const selected = enabled ? autostartFiles(options, hasSystemd) : [];
  const changed: string[] = [];
  for (const file of allFiles(options)) {
    if (!selected.some((next) => next.path === file.path) && fileExists(file.path)) {
      rmSync(file.path);
      changed.push(file.path);
    }
  }
  for (const file of selected) {
    mkdirSync(dirname(file.path), { recursive: true });
    if (file.link) {
      if (fileExists(file.path)) rmSync(file.path);
      symlinkSync(file.link, file.path);
    } else {
      writeFileSync(file.path, file.content, { mode: 0o600 });
    }
    changed.push(file.path);
  }
  if (hasSystemd && systemctl) {
    const result = Bun.spawnSync([systemctl, "--user", "daemon-reload"], {
      stdout: "ignore",
      stderr: "pipe",
      timeout: 5_000,
    });
    if (result.exitCode !== 0)
      throw new Error(
        `Updated ${changed.join(", ")}, but systemd could not reload. Run systemctl --user daemon-reload and try again.`,
      );
  }
  return {
    enabled,
    files: changed,
    message: enabled
      ? "Start at login is on. Keep the executable at its current path."
      : "Start at login is off. The running app is unchanged.",
  };
}

export function autostartRoutes(dataDir: string, port: number): RouteModule {
  return [
    { method: "GET", path: "/api/autostart", handler: () => json(autostartStatus(dataDir, port)) },
    {
      method: "PUT",
      path: "/api/autostart",
      handler: async ({ req }) => {
        const { enabled } = await readBody(req, autostartInputSchema);
        try {
          return json(setAutostart(dataDir, port, enabled));
        } catch (error) {
          throw new HttpError(
            500,
            `Could not change start at login: ${error instanceof Error ? error.message : String(error)}. Try vataha autostart status.`,
          );
        }
      },
    },
  ];
}
