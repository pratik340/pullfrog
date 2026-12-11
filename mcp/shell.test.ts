import { describe, expect, it, vi } from "vitest";
import { runSandboxed } from "./shell.ts";

// `detectSandboxMethod()` only engages the PID/mount-namespace sandbox when
// CI === "true" — which is exactly the condition in the repo's own CI (GitHub
// Actions sets CI=true, and the runners have passwordless sudo, so the
// unshare probe succeeds). Under that sandbox bash is PID 1 of a new PID
// namespace, and the kernel discards a SIGKILL the namespace's init sends to
// itself, so `kill -9 $$` would not kill anything and the signal-termination
// regression test would go red in CI. Pin the method to "none" so these
// tests exercise the real spawn/exit wiring of `runSandboxed` directly,
// identically on dev machines and in CI; the namespace-sandbox path itself
// stays covered by the credential-gated integration matrix.
vi.mock("../utils/sandbox.ts", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  detectSandboxMethod: () => "none",
}));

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
    // 128 + 9 (SIGKILL) = 137, the code bash reports for a signal-killed child.
    expect(result.timedOut).toBe(false);
    expect(result.exitCode).toBe(137);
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

  it("keeps reporting shell command-not-found as 127", async () => {
    // the command is interpreted by the spawned bash, which starts fine and
    // exits 127 — distinct from a Node.js spawn error (the `error` event,
    // which stays at the -1 sentinel).
    const result = await runSandboxed({
      command: `definitely-not-a-real-binary-xyz-6f3a --version`,
      env: {},
      cwd: "/tmp",
      seal: false,
      timeout: 30_000,
    });

    expect(result.timedOut).toBe(false);
    expect(result.exitCode).toBe(127);
    expect(result.output).not.toMatch(/killed by signal/);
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
    // the timeout kill is itself a signal — the `!timedOut` gate must keep it
    // from being classified as ordinary signal termination.
    expect(result.output).not.toMatch(/killed by signal/);
  });
});
