// @vitest-environment jsdom
import { render } from "lit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { piPackagesApi, pluginsApi, type PiPackageMutationResponse } from "../api";
import { HttpRequestError } from "../api/http";
import { SettingsDialog } from "./SettingsDialog";
import { callDialogPromise, callDialogUpdated, deferred, getDialogProperty, packageInfo, packageMutationResponse, pluginInfo, pluginsResponse, remoteMachine, runtimeWithPackageManagement, secondRemoteMachine } from "./SettingsDialog.testSupport";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("settings-dialog Pi package orchestration", () => {
  it("shows workspace selection guidance and sends no package requests without a workspace", async () => {
    const packages = vi.spyOn(piPackagesApi, "packages").mockResolvedValue({ packages: [] });
    const install = vi.spyOn(piPackagesApi, "install").mockRejectedValue(new Error("Unexpected package install"));
    const dialog = new SettingsDialog();
    dialog.section = "packages";
    await callDialogPromise(dialog, "loadPackagesForTarget");
    expect(packages).not.toHaveBeenCalled();
    await expect(callDialogPromise(dialog, "installPiPackage", "npm:tools")).rejects.toThrow("Select a workspace");
    expect(install).not.toHaveBeenCalled();
    const host = document.createElement("div");
    render(dialog.render(), host);
    expect(host.textContent).toContain("Select a workspace");
  });

  it("does not issue package requests for an empty workspace path", async () => {
    const packages = vi.spyOn(piPackagesApi, "packages");
    const install = vi.spyOn(piPackagesApi, "install");
    const dialog = new SettingsDialog();
    dialog.section = "packages";
    Reflect.set(dialog, "cwd", "");

    await callDialogPromise(dialog, "loadPackagesForTarget");
    await expect(callDialogPromise(dialog, "installPiPackage", "npm:@acme/tools")).rejects.toThrow("Select a workspace");

    expect(packages).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
  });

  it("shows workspace selection guidance for a remote machine without a workspace", async () => {
    const packages = vi.spyOn(piPackagesApi, "packages");
    const install = vi.spyOn(piPackagesApi, "install");
    const dialog = new SettingsDialog();
    dialog.section = "packages";
    dialog.machine = remoteMachine;
    dialog.machineRuntime = runtimeWithPackageManagement;

    await callDialogPromise(dialog, "loadPackagesForTarget");
    await expect(callDialogPromise(dialog, "installPiPackage", "npm:@acme/tools")).rejects.toThrow("Select a workspace");

    const host = document.createElement("div");
    render(dialog.render(), host);
    expect(host.textContent).toContain("Select a workspace");
    expect(packages).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
  });

  it("shows workspace selection guidance when the selected workspace is cleared while Settings is open", async () => {
    const packages = vi.spyOn(piPackagesApi, "packages");
    const install = vi.spyOn(piPackagesApi, "install");
    const dialog = new SettingsDialog();
    dialog.section = "packages";
    Reflect.set(dialog, "cwd", "/first");

    Reflect.set(dialog, "cwd", undefined);
    callDialogUpdated(dialog, new Map([["cwd", "/first"]]));
    await expect(callDialogPromise(dialog, "installPiPackage", "npm:@acme/tools")).rejects.toThrow("Select a workspace");

    const host = document.createElement("div");
    render(dialog.render(), host);
    expect(host.textContent).toContain("Select a workspace");
    expect(packages).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
  });

  it.each(["install", "remove", "update"] as const)("notifies the host after an acknowledged Pi package %s", async (mutation) => {
    const onPackageMutationAcknowledged = vi.fn().mockResolvedValue(undefined);
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;
    dialog.machineRuntime = runtimeWithPackageManagement;
    Reflect.set(dialog, "cwd", "/remote/workspace");
    Reflect.set(dialog, "onPackageMutationAcknowledged", onPackageMutationAcknowledged);
    vi.spyOn(piPackagesApi, "install").mockResolvedValue(packageMutationResponse("install", [packageInfo("npm:@acme/tools")]));
    vi.spyOn(piPackagesApi, "remove").mockResolvedValue(packageMutationResponse("remove", [], "npm:@acme/tools"));
    vi.spyOn(piPackagesApi, "update").mockResolvedValue(packageMutationResponse("update", [packageInfo("npm:@acme/tools")]));

    if (mutation === "install") await callDialogPromise(dialog, "installPiPackage", "npm:@acme/tools");
    else if (mutation === "remove") await callDialogPromise(dialog, "removePiPackage", "npm:@acme/tools", "user");
    else await callDialogPromise(dialog, "updatePiPackage", "npm:@acme/tools");

    expect(onPackageMutationAcknowledged).toHaveBeenCalledOnce();
  });

  it("retains unknown package mutation identity until a package-list read confirms recovery", async () => {
    const unknown = new HttpRequestError("The package operation may have completed.", 503, {
      code: "PI_PACKAGE_MUTATION_UNKNOWN",
      mutationId: "mutation-a",
      retryable: true,
    });
    const install = vi.spyOn(piPackagesApi, "install").mockRejectedValue(unknown);
    const packages = vi.spyOn(piPackagesApi, "packages")
      .mockRejectedValueOnce(new HttpRequestError("Catalog invalidation is still pending.", 503, {
        code: "SKILLS_CATALOG_READ_BLOCKED",
        mutationId: "mutation-a",
        retryable: true,
      }))
      .mockResolvedValue({ packages: [packageInfo("npm:@acme/tools")] });
    const onPackageMutationAcknowledged = vi.fn().mockResolvedValue(undefined);
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;
    dialog.machineRuntime = runtimeWithPackageManagement;
    Reflect.set(dialog, "cwd", "/remote/workspace");
    Reflect.set(dialog, "onPackageMutationAcknowledged", onPackageMutationAcknowledged);

    await expect(callDialogPromise(dialog, "installPiPackage", "npm:@acme/tools")).rejects.toBe(unknown);

    expect(install).toHaveBeenCalledExactlyOnceWith("/remote/workspace", "npm:@acme/tools", "remote-a");
    expect(getDialogProperty(dialog, "packageMutationUnknown")).toEqual({ mutationId: "mutation-a", retryable: true });
    expect(getDialogProperty(dialog, "packageError")).toContain("mutation-a");
    expect(onPackageMutationAcknowledged).not.toHaveBeenCalled();
    await expect(callDialogPromise(dialog, "installPiPackage", "npm:@acme/tools")).rejects.toThrow("Reload the package list");
    expect(install).toHaveBeenCalledOnce();

    await callDialogPromise(dialog, "loadPackagesForTarget");
    expect(getDialogProperty(dialog, "packageMutationUnknown")).toEqual({ mutationId: "mutation-a", retryable: true });
    expect(onPackageMutationAcknowledged).not.toHaveBeenCalled();

    await callDialogPromise(dialog, "loadPackagesForTarget");

    expect(packages).toHaveBeenCalledTimes(2);
    expect(packages.mock.calls.map(([cwd, machineId]) => [cwd, machineId])).toEqual([
      ["/remote/workspace", "remote-a"],
      ["/remote/workspace", "remote-a"],
    ]);
    expect(onPackageMutationAcknowledged).toHaveBeenCalledOnce();
    expect(install).toHaveBeenCalledOnce();
    expect(getDialogProperty(dialog, "packageMutationUnknown")).toBeUndefined();
  });

  it.each(["/second", undefined])("retires package loads after workspace becomes %s", async (cwd) => {
    const pending = deferred<{ packages: [] }>();
    const packages = vi.spyOn(piPackagesApi, "packages").mockReturnValue(pending.promise);
    const dialog = new SettingsDialog();
    Reflect.set(dialog, "cwd", "/first");
    const load = callDialogPromise(dialog, "loadPackagesForTarget");
    const signal = packages.mock.calls[0]?.[2];
    Reflect.set(dialog, "cwd", cwd);
    callDialogUpdated(dialog, new Map([["cwd", "/first"]]));
    pending.resolve({ packages: [] });
    await load;
    expect(signal?.aborted).toBe(true);
    expect(getDialogProperty(dialog, "packagesResponse")).toBeUndefined();
    expect(getDialogProperty(dialog, "packageLoading")).toBe(false);
  });

  it("does not let a retired package recovery load overwrite a newer workspace error", async () => {
    const unknown = new HttpRequestError("The package operation may have completed.", 503, {
      code: "PI_PACKAGE_MUTATION_UNKNOWN",
      mutationId: "mutation-first",
      retryable: true,
    });
    const callback = deferred<undefined>();
    vi.spyOn(piPackagesApi, "install").mockRejectedValue(unknown);
    vi.spyOn(piPackagesApi, "packages")
      .mockResolvedValueOnce({ packages: [] })
      .mockRejectedValueOnce(new Error("current workspace package list failed"));
    const onPackageMutationAcknowledged = vi.fn(async () => { await callback.promise; });
    const dialog = new SettingsDialog();
    Reflect.set(dialog, "cwd", "/first");
    Reflect.set(dialog, "onPackageMutationAcknowledged", onPackageMutationAcknowledged);
    await expect(callDialogPromise(dialog, "installPiPackage", "npm:tools")).rejects.toBe(unknown);

    const recovery = callDialogPromise(dialog, "loadPackagesForTarget");
    await vi.waitFor(() => { expect(onPackageMutationAcknowledged).toHaveBeenCalledOnce(); });

    Reflect.set(dialog, "cwd", "/second");
    callDialogUpdated(dialog, new Map([["cwd", "/first"]]));
    await callDialogPromise(dialog, "loadPackagesForTarget");
    const currentError = getDialogProperty(dialog, "packageError");
    expect(currentError).toContain("current workspace package list failed");

    callback.resolve(undefined);
    await recovery;

    expect(getDialogProperty(dialog, "packageError")).toBe(currentError);
  });

  it("does not let a recovery callback overwrite a newer unknown mutation on the same workspace", async () => {
    const firstUnknown = new HttpRequestError("The first package operation may have completed.", 503, {
      code: "PI_PACKAGE_MUTATION_UNKNOWN",
      mutationId: "mutation-first",
      retryable: true,
    });
    const secondUnknown = new HttpRequestError("The second package operation may have completed.", 503, {
      code: "PI_PACKAGE_MUTATION_UNKNOWN",
      mutationId: "mutation-second",
      retryable: false,
    });
    const callback = deferred<undefined>();
    const install = vi.spyOn(piPackagesApi, "install").mockRejectedValueOnce(firstUnknown).mockRejectedValueOnce(secondUnknown);
    vi.spyOn(piPackagesApi, "packages").mockResolvedValue({ packages: [] });
    const onPackageMutationAcknowledged = vi.fn(async () => { await callback.promise; });
    const dialog = new SettingsDialog();
    Reflect.set(dialog, "cwd", "/workspace");
    Reflect.set(dialog, "onPackageMutationAcknowledged", onPackageMutationAcknowledged);
    await expect(callDialogPromise(dialog, "installPiPackage", "npm:first")).rejects.toBe(firstUnknown);

    const recovery = callDialogPromise(dialog, "loadPackagesForTarget");
    await vi.waitFor(() => { expect(onPackageMutationAcknowledged).toHaveBeenCalledOnce(); });
    await expect(callDialogPromise(dialog, "installPiPackage", "npm:second")).rejects.toBe(secondUnknown);
    const currentError = getDialogProperty(dialog, "packageError");
    expect(currentError).toContain("mutation-second");
    expect(install).toHaveBeenCalledTimes(2);

    callback.resolve(undefined);
    await recovery;

    expect(getDialogProperty(dialog, "packageError")).toBe(currentError);
    expect(getDialogProperty(dialog, "packageMutationUnknown")).toEqual({ mutationId: "mutation-second", retryable: false });
  });

  it("retires a mutation response after a same-machine workspace switch", async () => {
    const pending = deferred<PiPackageMutationResponse>();
    const remove = vi.spyOn(piPackagesApi, "remove").mockReturnValue(pending.promise);
    const plugins = vi.spyOn(pluginsApi, "plugins");
    const dialog = new SettingsDialog();
    Reflect.set(dialog, "cwd", "/first");
    const mutation = callDialogPromise(dialog, "removePiPackage", "npm:tools", "project");
    Reflect.set(dialog, "cwd", "/second");
    callDialogUpdated(dialog, new Map([["cwd", "/first"]]));
    pending.resolve(packageMutationResponse("remove", [packageInfo("old-workspace")], "npm:tools"));
    await mutation;
    expect(remove).toHaveBeenCalledExactlyOnceWith("/first", "npm:tools", "project", "local");
    expect(plugins).not.toHaveBeenCalled();
    expect(getDialogProperty(dialog, "packagesResponse")).toBeUndefined();
    expect(getDialogProperty(dialog, "packageMessage")).toBe("");
    expect(getDialogProperty(dialog, "saving")).toBe(false);
  });

  it("loads package data from the selected machine and ignores stale target responses", async () => {
    const remotePackages = { packages: [packageInfo("npm:@acme/tools")] };
    const staleLoad = deferred<typeof remotePackages>();
    const packagesSpy = vi.spyOn(piPackagesApi, "packages").mockReturnValue(staleLoad.promise);
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;
    dialog.machineRuntime = runtimeWithPackageManagement;
    Reflect.set(dialog, "cwd", "/remote/workspace");

    const loadPromise = callDialogPromise(dialog, "loadPackagesForTarget");
    expect(packagesSpy.mock.calls[0]?.slice(0, 2)).toEqual(["/remote/workspace", "remote-a"]);
    expect(getDialogProperty(dialog, "packageLoading")).toBe(true);

    dialog.machine = secondRemoteMachine;
    callDialogUpdated(dialog, new Map([["machine", remoteMachine]]));
    staleLoad.resolve(remotePackages);
    await loadPromise;

    expect(getDialogProperty(dialog, "packagesResponse")).toBeUndefined();
    expect(getDialogProperty(dialog, "packageError")).toBe("");
    expect(getDialogProperty(dialog, "packageMessage")).toBe("");
    expect(getDialogProperty(dialog, "packageLoading")).toBe(false);
  });

  it("runs remote package mutations against the selected machine without refreshing gateway plugins", async () => {
    const installedPackages = [packageInfo("npm:@acme/new-tools")];
    const install = deferred<PiPackageMutationResponse>();
    const installSpy = vi.spyOn(piPackagesApi, "install").mockReturnValue(install.promise);
    const pluginsSpy = vi.spyOn(pluginsApi, "plugins").mockResolvedValue(pluginsResponse([pluginInfo("gateway", true)]));
    const dialog = new SettingsDialog();
    dialog.machine = remoteMachine;
    dialog.machineRuntime = runtimeWithPackageManagement;
    Reflect.set(dialog, "cwd", "/remote/workspace");

    const installPromise = callDialogPromise(dialog, "installPiPackage", "npm:@acme/new-tools");

    expect(installSpy.mock.calls).toEqual([["/remote/workspace", "npm:@acme/new-tools", "remote-a"]]);
    expect(getDialogProperty(dialog, "saving")).toBe(true);
    expect(getDialogProperty(dialog, "packageOperation")).toEqual({ kind: "install", source: "npm:@acme/new-tools" });

    install.resolve(packageMutationResponse("install", installedPackages, "npm:@acme/new-tools"));
    await installPromise;

    expect(pluginsSpy).not.toHaveBeenCalled();
    expect(getDialogProperty(dialog, "packagesResponse")).toEqual({ packages: installedPackages });
    expect(getDialogProperty(dialog, "packageMessage")).toContain("Pi package installed on Lab Mac");
    expect(getDialogProperty(dialog, "packageMessage")).toContain("each idle PI WEBUI session on Lab Mac");
    expect(getDialogProperty(dialog, "packageError")).toBe("");
    expect(getDialogProperty(dialog, "packageOperation")).toBeUndefined();
    expect(getDialogProperty(dialog, "saving")).toBe(false);
  });

  it("refreshes gateway plugins after a local package mutation", async () => {
    const updatedPackages = [packageInfo("npm:@acme/tools")];
    const refreshedPlugins = pluginsResponse([pluginInfo("browser-helper", true)]);
    const updateSpy = vi.spyOn(piPackagesApi, "update").mockResolvedValue(packageMutationResponse("update", updatedPackages));
    const pluginsSpy = vi.spyOn(pluginsApi, "plugins").mockResolvedValue(refreshedPlugins);
    const dialog = new SettingsDialog();
    Reflect.set(dialog, "cwd", "/local/workspace");

    await callDialogPromise(dialog, "updatePiPackage");

    expect(updateSpy.mock.calls).toEqual([["/local/workspace", undefined, "local"]]);
    expect(pluginsSpy.mock.calls).toEqual([[]]);
    expect(getDialogProperty(dialog, "packagesResponse")).toEqual({ packages: updatedPackages });
    expect(getDialogProperty(dialog, "pluginsResponse")).toBe(refreshedPlugins);
    expect(getDialogProperty(dialog, "packageMessage")).toContain("Reload the browser page separately for PI WEBUI browser plugin changes");
    expect(getDialogProperty(dialog, "packageError")).toBe("");
    expect(getDialogProperty(dialog, "saving")).toBe(false);
  });
});
