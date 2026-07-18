import { describe, it, expect, vi, beforeEach } from "vitest";

const { getSetting } = vi.hoisted(() => ({ getSetting: vi.fn() }));
vi.mock("@/lib/settings", () => ({ getSetting }));
// Bypass the 5s TTL cache so each mockBackend() takes effect immediately.
vi.mock("@/lib/runtime-cache", () => ({
  createTtlCache: () => ({}),
  getCachedValue: (_cache: unknown, _ttl: number, factory: () => unknown) => factory(),
}));

import { getAssistantConfig } from "@/lib/assistant-config";

beforeEach(() => getSetting.mockReset());

function mockBackend(value: string) {
  getSetting.mockImplementation(async (key: string, dflt?: string) =>
    key === "assistant_backend" ? value : dflt ?? ""
  );
}

describe("getAssistantConfig backend resolution", () => {
  it("resolves openclaw aliases to openclaw", async () => {
    for (const alias of ["openclaw", "sidecar", "openclaw-sidecar"]) {
      mockBackend(alias);
      expect((await getAssistantConfig()).backend).toBe("openclaw");
    }
  });

  it("resolves everything else to mlx", async () => {
    for (const value of ["mlx", "some-legacy-value", "", "whatever"]) {
      mockBackend(value);
      expect((await getAssistantConfig()).backend).toBe("mlx");
    }
  });
});
