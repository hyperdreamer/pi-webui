import { describe, expect, it } from "vitest";
import { selectedFeatureTargetKey, type SelectedFeatureTarget } from "./types";

describe("selectedFeatureTargetKey", () => {
  it("changes when archive status changes for the same selected session", () => {
    const target: SelectedFeatureTarget = {
      machineId: "local",
      projectId: "project-1",
      workspaceId: "workspace-1",
      workspacePath: "/repo",
      sessionId: "session-1",
      archived: false,
    };
    expect(selectedFeatureTargetKey(target)).not.toBe(selectedFeatureTargetKey({ ...target, archived: true }));
  });
});
