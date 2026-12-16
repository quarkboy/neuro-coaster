import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { AppConfig } from "../config.ts";

export interface LaunchOptions {
  headless: boolean;
  scenarioPath?: string;
  ipcPort?: number;
  hostPort?: number;
  userDataPath?: string;
  extraArgs?: string[];
}

export class OpenRct2Launcher {
  private readonly config: AppConfig;
  private proc: ChildProcess | null = null;
  private logs: string[] = [];

  constructor(config: AppConfig) {
    this.config = config;
  }

  prepareUserDataDir(opts: {
    userDataPath: string;
    ipcPort: number;
  }): void {
    const { userDataPath, ipcPort } = opts;
    const pluginDir = path.join(userDataPath, "plugin");
    fs.mkdirSync(pluginDir, { recursive: true });

    if (!fs.existsSync(this.config.pluginBundlePath)) {
      throw new Error(
        `Built plugin not found at ${this.config.pluginBundlePath}. Run "npm run build:plugin" first.`,
      );
    }

    // Sync the compiled bundle into the game's plugin folder.
    const destPlugin = path.join(pluginDir, "neuro-coaster.js");
    fs.copyFileSync(this.config.pluginBundlePath, destPlugin);

    // Ensure isolated config.ini with advertise = false so headless runs stay local.
    const configIni = [
      "[general]",
      `game_path = "${this.config.rct2DataPath.split(path.sep).join("/")}"`,
      // The streamer's real mouse must not drag the view around; arrow keys still scroll.
      "edge_scrolling = false",
      // Hiring through the staff window should put the new member in the park, not in the cursor's hand.
      "auto_staff = true",
      // Draw at the display's rate rather than the simulation's 40 fps, so the cursor and pans are smooth.
      "uncap_fps = true",
      "",
      "[network]",
      "advertise = false",
      "",
      "[plugin]",
      "enable_hot_reloading = true",
      "",
    ].join("\n");
    fs.writeFileSync(path.join(userDataPath, "config.ini"), configIni, "utf8");

    // Configure plugin IPC port via OpenRCT2's plugin.store.json (context.sharedStorage).
    const storePath = path.join(userDataPath, "plugin.store.json");
    let store: Record<string, unknown> = {};
    if (fs.existsSync(storePath)) {
      try {
        const parsed: unknown = JSON.parse(fs.readFileSync(storePath, "utf8"));
        if (typeof parsed === "object" && parsed !== null) {
          store = parsed as Record<string, unknown>;
        }
      } catch {
        store = {};
      }
    }
    const existingNs =
      typeof store.neuroCoaster === "object" && store.neuroCoaster !== null
        ? (store.neuroCoaster as Record<string, unknown>)
        : {};
    store.neuroCoaster = {
      ...existingNs,
      ipcPort,
    };
    fs.writeFileSync(storePath, JSON.stringify(store, null, 2) + "\n", "utf8");
  }

  start(opts: LaunchOptions): ChildProcess {
    if (this.proc) {
      throw new Error("OpenRCT2 process is already running");
    }

    const userDataPath = opts.userDataPath ?? this.config.userDataPath;
    const ipcPort = opts.ipcPort ?? this.config.ipcPort;
    const hostPort = opts.hostPort ?? this.config.hostPort;
    const scenarioPath = opts.scenarioPath ?? this.config.defaultScenario;

    this.prepareUserDataDir({ userDataPath, ipcPort });

    const bin = opts.headless
      ? this.config.openrct2CliBin
      : this.config.openrct2GuiBin;

    if (!fs.existsSync(bin)) {
      throw new Error(`OpenRCT2 binary not found at ${bin}`);
    }
    if (!fs.existsSync(scenarioPath)) {
      throw new Error(`Scenario file not found at ${scenarioPath}. Check RCT2_DATA_PATH and DEFAULT_SCENARIO in .env.`);
    }

    const args: string[] = opts.headless
      ? ["host", scenarioPath, "--headless", `--port=${hostPort}`]
      : [scenarioPath];

    args.push(
      `--user-data-path=${userDataPath}`,
      `--openrct2-data-path=${this.config.openrct2DataPath}`,
      `--rct2-data-path=${this.config.rct2DataPath}`,
      ...(opts.extraArgs ?? []),
    );

    this.logs = [];
    const child = spawn(bin, args, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.proc = child;

    const record = (text: string): void => {
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) {
          this.logs.push(line);
          if (this.logs.length > 200) {
            this.logs.shift();
          }
        }
      }
    };

    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8");
      stream.on("data", record);
    }
    child.on("exit", () => {
      if (this.proc === child) {
        this.proc = null;
      }
    });

    return child;
  }

  /** Calls `listener` once when the running game process exits. */
  onExit(listener: (code: number | null) => void): void {
    this.proc?.once("exit", (code) => listener(code));
  }

  getRecentLogs(): string[] {
    return [...this.logs];
  }

  async stop(timeoutMs = 3000): Promise<void> {
    const child = this.proc;
    if (!child) {
      return;
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      this.proc = null;
      return;
    }

    await new Promise<void>((resolve) => {
      let finished = false;
      const done = (): void => {
        if (!finished) {
          finished = true;
          this.proc = null;
          resolve();
        }
      };

      child.once("exit", done);
      child.kill("SIGTERM");

      setTimeout(() => {
        if (!finished) {
          child.kill("SIGKILL");
        }
      }, timeoutMs).unref();

      setTimeout(done, timeoutMs + 1000).unref();
    });
  }
}
