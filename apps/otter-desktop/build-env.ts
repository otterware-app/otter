import * as NodeFS from "node:fs";

/** A value the build bakes into the app: from the environment, else the checkout's `.env.local` or `.env`. */
export function buildEnv(key: string): string {
  const fromEnv = process.env[key]?.trim();
  if (fromEnv) return fromEnv;
  for (const file of ["../../.env.local", "../../.env"]) {
    const url = new URL(file, import.meta.url);
    if (!NodeFS.existsSync(url)) continue;
    for (const line of NodeFS.readFileSync(url, "utf8").split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (match?.[1] === key) return match[2]!.replace(/^(['"])(.*)\1$/, "$2");
    }
  }
  return "";
}
