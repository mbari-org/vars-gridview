// @vitest-environment node
import { describe, expect, it } from "vitest";
import { webgpuBlocked } from "@/lib/webgpu";

describe("webgpuBlocked", () => {
  it("names plain HTTP first, since it hides WebGPU even where the browser has it", () => {
    expect(webgpuBlocked({ isSecureContext: false, navigator: { gpu: {} } as unknown as Navigator })).toMatch(/HTTPS/);
  });
  it("names a browser without WebGPU", () => {
    expect(webgpuBlocked({ isSecureContext: true, navigator: {} as Navigator })).toMatch(/no WebGPU/);
  });
  it("is null when WebGPU can be tried", () => {
    expect(webgpuBlocked({ isSecureContext: true, navigator: { gpu: {} } as unknown as Navigator })).toBeNull();
  });
});
