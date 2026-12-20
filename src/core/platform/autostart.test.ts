import { describe, expect, test } from "bun:test";
import { autostartFiles } from "./autostart";

const options = {
  platform: "darwin" as const,
  home: "/Users/Some One",
  argv: ["/Users/Some One/bin/vataha", "start", "--background", "--no-open"],
  dataDir: "/Users/Some One/.vataha",
  port: 4859,
  path: "/usr/bin:/Users/Some One/bin",
};

describe("start at login files", () => {
  test("macOS uses an argv array and escapes XML, preserving the data folder and port", () => {
    const [file] = autostartFiles(
      { ...options, argv: ['/apps/A&B/"Vataha"', ...options.argv.slice(1)] },
      false,
    );
    expect(file?.path).toBe("/Users/Some One/Library/LaunchAgents/dev.vataha.plist");
    expect(file?.content).toContain("<string>/apps/A&amp;B/&quot;Vataha&quot;</string>");
    expect(file?.content).toContain("<key>VATAHA_PORT</key><string>4859</string>");
    expect(file?.content).toContain("<key>RunAtLoad</key><true/>");
    expect(file?.content).not.toContain("KeepAlive");
  });
  test("Linux systemd quotes spaces, percent specifiers and dollars and owns its enable link", () => {
    const files = autostartFiles(
      {
        ...options,
        platform: "linux",
        configHome: "/home/me/config",
        argv: ['/apps/50% $cost/"vataha"', "start", "--background", "--no-open"],
      },
      true,
    );
    expect(files.map((file) => file.path)).toEqual([
      "/home/me/config/systemd/user/vataha.service",
      "/home/me/config/systemd/user/default.target.wants/vataha.service",
    ]);
    expect(files[1]?.link).toBe(files[0]?.path);
    expect(files[0]?.content).toContain(
      'ExecStart="/apps/50%% $$cost/\\"vataha\\"" "start" "--background" "--no-open"',
    );
    expect(files[0]?.content).toContain('Environment="VATAHA_PORT=4859"');
  });
  test("Linux falls back to XDG autostart with escaped Exec arguments", () => {
    const [file] = autostartFiles(
      {
        ...options,
        platform: "linux",
        home: "/home/me",
        argv: ["/apps/50%/$app", "start", "--background", "--no-open"],
      },
      false,
    );
    expect(file?.path).toBe("/home/me/.config/autostart/vataha.desktop");
    expect(file?.content).toContain('"/apps/50%%/\\\\$app"');
    expect(file?.content).toContain('"VATAHA_PORT=4859"');
    expect(file?.content).toContain("Terminal=false");
  });
  test("Windows uses the per-user Startup folder and a hidden, quoted process", () => {
    const [file] = autostartFiles(
      {
        ...options,
        platform: "win32",
        home: "C:\\Users\\A B",
        appData: "D:\\Profile",
        dataDir: "C:\\Users\\A B\\Data",
        argv: ["C:\\Users\\A B\\bin\\vataha.exe", "start", "--background", "--no-open"],
      },
      false,
    );
    expect(file?.path).toBe(
      "D:\\Profile\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\vataha.vbs",
    );
    expect(file?.content).toContain(
      'shell.Run """C:\\Users\\A B\\bin\\vataha.exe"" ""start"" ""--background"" ""--no-open""", 0, False',
    );
    expect(file?.content).toContain('shell.Environment("PROCESS")("VATAHA_PORT") = "4859"');
    expect(file?.content).not.toContain("cmd.exe");
  });
  test("newlines cannot inject autostart directives", () => {
    expect(() => autostartFiles({ ...options, argv: ["app\nExecStart=other"] }, true)).toThrow(
      "line breaks",
    );
    expect(() => autostartFiles({ ...options, platform: "freebsd" }, false)).toThrow(
      "not supported",
    );
  });
});
