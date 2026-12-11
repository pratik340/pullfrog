import { describe, expect, it } from "vitest";
import { runSandboxed } from "./shell.ts";

// `detectSandboxMethod()` only engages the PID/mount-namespace sandbox when
// CI === "true"; on a dev machine (and in unit tests) commands run through a
// plain `bash -c` spawn, so these tests exercise the real spawn/exit wiring
// of `runSandboxed` directly.

describe("runSandboxed exit classification", () => {
  it("distinguishes a signal-killed process from a spawn failure", async () => {
    // `kill -9 $$` makes the spawned bash kill itself with SIGKILL after
    // printing "alive": the process spawned and ran fine, then died by
    // signal — node delivers the `exit` event with (code=null, signal=KILL).
    const result = await runSandboxed({
      command: `echo alive && kill -9 $$`,
      env: {},
      cwd: "/tmp",
      seal: false,
      timeout: 30_000,
    });

    // regression guard for pullfrog/pullfrog#(bug 1): before the fix this
    // collapsed to exitCode -1 — the sentinel reserved for spawn failures —
    // and lifecycle hooks told the agent the hook "failed to spawn" and to
    // "retry the operation", the exact wrong advice for an OOM kill.
    expect(result.timedOut).toBe(false);
    expect(result.exitCode).not.toBe(-1);
    expect(result.output).toContain("alive");
    expect(result.output).toMatch(/killed by signal/);
  });

  it("keeps reporting normal non-zero exits verbatim", async () => {
    const result = await runSandboxed({
      command: `echo boom >&2; exit 3`,
      env: {},
      cwd: "/tmp",
      seal: false,
      timeout: 30_000,
    });

    expect(result.timedOut).toBe(false);
    expect(result.exitCode).toBe(3);
    expect(result.output).toContain("boom");
  });

  it("still reports timeouts with the 124 sentinel", async () => {
    const result = await runSandboxed({
      command: `sleep 5`,
      env: {},
      cwd: "/tmp",
      seal: false,
      timeout: 300,
    });

    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBe(124);
  });
});
