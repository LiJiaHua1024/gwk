import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fetchCdpVersion, sleep } from "./client.js";

const CANDIDATES = process.platform === "win32"
  ? [
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    ]
  : process.platform === "darwin"
  ? [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
    ]
  : [
      "google-chrome",
      "google-chrome-stable",
      "chromium",
      "chromium-browser",
      "/usr/bin/google-chrome",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
    ];

export function findChromeBinary(): string | null {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  for (const c of CANDIDATES) {
    if (c.includes(path.sep)) {
      if (fs.existsSync(c)) return c;
    } else {
      const check = spawnSync(process.platform === "win32" ? "where" : "which", [c], { encoding: "utf8" });
      if (check.status === 0 && check.stdout.trim()) return check.stdout.trim().split(/\r?\n/)[0];
    }
  }
  return null;
}

export function defaultProfileDir(): string {
  return process.env.GWK_PROFILE || path.join(os.homedir(), ".gwk", "chrome-profile");
}

export async function ensureBrowser({
  port,
  headless = false,
  profileDir = defaultProfileDir(),
  startUrl = "https://gemini.google.com/app",
}: {
  port: number;
  headless?: boolean;
  profileDir?: string;
  startUrl?: string;
}): Promise<{ launched: boolean; pid?: number }> {
  if (await fetchCdpVersion(port, 2000)) return { launched: false };
  const bin = findChromeBinary();
  if (!bin) throw new Error("未找到 Chrome/Chromium，请安装浏览器或设置 CHROME_PATH");
  fs.mkdirSync(profileDir, { recursive: true });
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    ...(headless ? ["--headless=new"] : []),
    startUrl,
  ];
  const hasDisplay = process.platform !== "linux" || !!process.env.DISPLAY || !!process.env.WAYLAND_DISPLAY;
  let child;
  if (!headless && !hasDisplay && spawnSync("which", ["xvfb-run"]).status === 0) {
    child = spawn("xvfb-run", ["-a", "-s", "-screen 0 1440x900x24", bin, ...args], {
      detached: true,
      stdio: "ignore",
    });
  } else {
    if (!headless && !hasDisplay && !args.includes("--headless=new")) args.unshift("--headless=new");
    child = spawn(bin, args, { detached: true, stdio: "ignore" });
  }
  child.unref();
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    if (await fetchCdpVersion(port, 1500)) return { launched: true, pid: child.pid };
  }
  throw new Error(`浏览器已启动（pid=${child.pid ?? "?"}）但 CDP 端口 ${port} 未就绪`);
}
