import type { AppState } from "../appState";
import { LOCAL_MACHINE_ID } from "../machineKeys";

export function selectedMachineId(state: Pick<AppState, "selectedMachine">): string {
  return state.selectedMachine?.id ?? LOCAL_MACHINE_ID;
}

export type GetState = () => AppState;
export type SetState = (patch: Partial<AppState>) => void;
export type UpdateUrl = (options?: { replace?: boolean | undefined }) => void;

export interface RouteTarget {
  workspaceId?: string | undefined;
  sessionId?: string | undefined;
  updateUrl?: boolean | undefined;
}

export interface SelectedFeatureTarget {
  machineId: string;
  projectId: string;
  workspaceId: string;
  workspacePath: string;
  sessionId: string;
  archived: boolean;
}

export function selectedFeatureTargetKey(target: SelectedFeatureTarget): string {
  return [
    target.machineId,
    target.projectId,
    target.workspaceId,
    target.workspacePath,
    target.sessionId,
    String(target.archived),
  ].join("\0");
}
