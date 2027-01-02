// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import { extractMinimapScrollRatio } from "../chatMinimapGeometry";
import { ChatMinimap } from "./ChatMinimap";

afterEach(() => {
  document.body.replaceChildren();
});

describe("ChatMinimap endpoint controls", () => {
  it("requests the beginning and end through accessible buttons", async () => {
    const minimap = new ChatMinimap();
    minimap.visible = true;
    document.body.append(minimap);
    await minimap.updateComplete;

    const requestedRatios: number[] = [];
    minimap.addEventListener("minimap-scroll-to", (event) => {
      if (!(event instanceof CustomEvent)) return;
      const ratio = extractMinimapScrollRatio(event.detail);
      if (ratio !== undefined) requestedRatios.push(ratio);
    });

    const root = minimap.shadowRoot;
    const startButton = root?.querySelector<HTMLButtonElement>(
      'button[aria-label="Jump to session beginning"]',
    );
    const endButton = root?.querySelector<HTMLButtonElement>(
      'button[aria-label="Jump to session end"]',
    );

    expect(startButton).not.toBeNull();
    expect(endButton).not.toBeNull();

    startButton?.click();
    endButton?.click();

    expect(requestedRatios).toEqual([0, 1]);
  });
});
