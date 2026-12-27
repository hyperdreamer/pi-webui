import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ALL_GRAPH_FIXTURES, CORE_GRAPH_FIXTURES, PM_MINIMAL_FIXTURES,
  PM_RENDERER_FIXTURES, PM_GROUP_ROW_FIXTURES, PM_SDD_FIXTURES, WORKFLOW_ONLY_FIXTURES,
  ZERO_OVER_ZERO_FIXTURES, UNKNOWN_STATUS_FIXTURES, UNKNOWN_STATUS_NEGATIVE_FIXTURES,
  DETACHED_DEPENDENCY_FIXTURES, ADDITIONAL_VARIANT_FIXTURES, LONG_READ_FIXTURES,
  PINNED_FIXTURE_HASHES, BUILD_U, BUILD_A, SOURCE_STRING, PIPES,
} from "./graphFixtures.testSupport.js";

const CORE_IDS = [
  "BARE", "HEADING", "BUILD-U", "LOWERCASE-SUMMARY", "LEGACY-FRACTION", "BOM-BUILD-U",
  "DOUBLE-BOM-BUILD-U", "BOM-PAYLOAD-BUILD-U", "BUILD-A",
  "SUMMARY", "METER", "NO-EVIDENCE", "ONE-ROW", "PATH", "URL", "PROSE", "PIPES", "SOURCE-STRING",
  "SOURCE-PREFIX", "SOURCE-SUFFIX", "SOURCE-COMMENTS", "DOCUMENT", "FENCED", "SOURCE-FENCE", "DISTANT",
];
const PM_MINIMAL_IDS = ["ONE-MILESTONE", "TWO-MILESTONES", "CONNECTORS", "CITATION", "ORPHAN-DEPENDENCY", "ORPHAN-NOTE"];
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

describe("literal graph fixture integrity", () => {
  it("has exactly the pinned inventory with independent expected outcomes", () => {
    expect(CORE_GRAPH_FIXTURES.map(({ id }) => id)).toEqual(CORE_IDS);
    expect(PM_MINIMAL_FIXTURES.map(({ id }) => id)).toEqual(PM_MINIMAL_IDS);
    expect(PM_GROUP_ROW_FIXTURES.map(({ id, expected }) => [id, expected])).toEqual([
      ["PM-U-GROUP-METER", "ready"],
      ["PM-A-GROUP-METER", "ready"],
      ["PM-U-GROUP-PERCENTAGE-NA", "ready"],
      ["PM-A-GROUP-PERCENTAGE-NA", "ready"],
      ["PM-U-GROUP-ASCII-METER", "empty"],
      ["PM-A-GROUP-UNICODE-METER", "empty"],
      ["PM-U-GROUP-NA-FRACTION", "empty"],
      ["PM-A-GROUP-NA-FRACTION", "empty"],
    ]);
    const ids = ALL_GRAPH_FIXTURES.map(({ id }) => id);
    expect(ids).toHaveLength(83);
    expect(new Set(ids).size).toBe(ids.length);
    expect(Object.keys(PINNED_FIXTURE_HASHES).sort()).toEqual([...ids].sort());
    expect(ZERO_OVER_ZERO_FIXTURES.map(({ id, expected }) => [id, expected])).toEqual([
      ["WF-U-ZERO-OVER-ZERO", "empty"], ["WF-A-ZERO-OVER-ZERO", "empty"],
    ]);
    expect(UNKNOWN_STATUS_FIXTURES.map(({ expected }) => expected)).toEqual(["ready", "ready", "ready", "ready", "ready", "ready"]);
    expect(UNKNOWN_STATUS_NEGATIVE_FIXTURES.map(({ expected }) => expected)).toEqual([
      "empty", "empty", "empty", "empty", "empty", "empty", "empty", "empty", "empty",
    ]);
    expect(DETACHED_DEPENDENCY_FIXTURES.map(({ expected }) => expected)).toEqual([
      "ready", "ready", "empty", "empty", "empty", "empty",
    ]);
    expect(ADDITIONAL_VARIANT_FIXTURES.map(({ expected }) => expected)).toEqual([
      "ready", "ready", "empty", "ready", "empty", "empty", "empty", "empty", "empty",
    ]);
  });

  it("pins the named generic aliases to the same complete bytes", () => {
    for (const [id, text] of [["BUILD-U", BUILD_U], ["BUILD-A", BUILD_A], ["SOURCE-STRING", SOURCE_STRING], ["PIPES", PIPES]] as const) {
      expect(ALL_GRAPH_FIXTURES.find((item) => item.id === id)?.text).toBe(text);
      expect(createHash("sha256").update(bytes(text)).digest("hex")).toBe(PINNED_FIXTURE_HASHES[id]);
    }
  });

  it.each(ALL_GRAPH_FIXTURES)("pins all UTF-8 bytes for $id", ({ id, text }) => {
    expect(createHash("sha256").update(bytes(text)).digest("hex")).toBe(PINNED_FIXTURE_HASHES[id]);
  });

  it("pins both BOM code points and their literal expected outcomes", () => {
    const negative = CORE_GRAPH_FIXTURES.find(({ id }) => id === "DOUBLE-BOM-BUILD-U");
    const positive = CORE_GRAPH_FIXTURES.find(({ id }) => id === "BOM-PAYLOAD-BUILD-U");
    expect(negative?.expected).toBe("empty");
    expect(negative?.text).toBe("\uFEFF\uFEFFBuild progress\n├─ contracts done\n└─ tests pending\nPROGRESS done: 3/4\n");
    expect(positive?.expected).toBe("ready");
    expect(positive?.text).toBe("\uFEFFBuild progress\n├─ contracts \uFEFFdone\n└─ tests pending\nPROGRESS done: 3/4\n");
    expect(negative?.text.match(/\uFEFF/gu)).toHaveLength(2);
    expect(positive?.text.match(/\uFEFF/gu)).toHaveLength(2);
  });

  it("keeps the signed-off renderer lengths and workflow alignments", () => {
    expect(PM_RENDERER_FIXTURES.map(({ text }) => bytes(text).byteLength)).toEqual([1906, 1213]);
    expect(PM_SDD_FIXTURES.map(({ text }) => bytes(text).byteLength)).toEqual([3162, 2436]);
    expect(WORKFLOW_ONLY_FIXTURES.map(({ text }) => text.split("\n").map((line) => line.length))).toEqual([
      [70,78,79,3,78,3,78,3,85,3,78,3,78,3,78,27,0],
      [70,78,78,5,78,5,78,5,81,5,78,5,78,5,78,27,0],
      [70,78,79,3,78,3,78,3,83,3,78,3,78,3,78,27,0],
      [70,78,78,5,78,5,78,5,82,5,78,5,78,5,78,27,0],
    ]);
    expect(ADDITIONAL_VARIANT_FIXTURES[0].text).toContain("\r\n");
    expect(ADDITIONAL_VARIANT_FIXTURES[1].text).toContain("\r\n");
    expect(LONG_READ_FIXTURES.map(({ text }) => bytes(text).byteLength)).toEqual([14306, 13613]);
    for (const item of LONG_READ_FIXTURES) {
      expect(bytes(item.text).byteLength).toBeGreaterThan(8192);
      expect(item.expected).toBe("ready");
    }
  });
});
