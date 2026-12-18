import { openCodeHistoryAnchor } from "../src/adapters/opencode-identity-history.js";

export function prepareWebUpstream(root: string, pin: string, firstDay?: string): void {
  const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" });
  const present = git("cat-file", "-e", `${pin}^{commit}`).exitCode === 0;
  if (present && (!firstDay || openCodeHistoryAnchor(root, pin, firstDay))) return;

  const shallow = git("rev-parse", "--is-shallow-repository");
  if (shallow.exitCode !== 0) throw new Error("Cannot inspect the website checkout history");
  const fetchHistory = firstDay && shallow.stdout.toString().trim() === "true";
  if (!present || fetchHistory) {
    const depth = fetchHistory ? ["--unshallow"] : firstDay ? [] : ["--depth=1"];
    const fetched = git("fetch", "--no-tags", ...depth, "origin", pin);
    if (fetched.exitCode !== 0) throw new Error("Could not fetch the fixed upstream input for the website build");
  }

  if (firstDay && !openCodeHistoryAnchor(root, pin, firstDay)) {
    throw new Error(`Fixed upstream history does not cover the OpenCode ranking window starting ${firstDay}`);
  }
}
