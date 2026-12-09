import { describe, it, expect } from "vitest";
import { hexToCmyk } from "./pantoneMatch";

describe("hexToCmyk", () => {
  it("converts pure red", () => {
    expect(hexToCmyk("#FF0000")).toEqual({ c: 0, m: 100, y: 100, k: 0 });
  });

  it("converts black to 100% K and 0 everywhere else", () => {
    expect(hexToCmyk("#000000")).toEqual({ c: 0, m: 0, y: 0, k: 100 });
  });

  it("converts white to all zeros", () => {
    expect(hexToCmyk("#FFFFFF")).toEqual({ c: 0, m: 0, y: 0, k: 0 });
  });

  it("returns null for an invalid hex", () => {
    expect(hexToCmyk("not-a-color")).toBeNull();
  });
});
