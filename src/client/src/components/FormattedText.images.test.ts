// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { FormattedText } from "./FormattedText";

const markdown = "![Diagram](diagram.svg)";

afterEach(() => {
  document.body.replaceChildren();
});

async function mount(text = markdown): Promise<FormattedText> {
  const element = new FormattedText();
  element.text = text;
  document.body.append(element);
  await element.updateComplete;
  return element;
}

function imageButton(element: FormattedText): HTMLButtonElement {
  const button = element.shadowRoot?.querySelector<HTMLButtonElement>(".image-zoom-button");
  if (button === null || button === undefined) throw new Error("Expected an image enlargement button");
  return button;
}

describe("FormattedText image enlargement", () => {
  it("opens the resolved image through an accessible native button", async () => {
    const element = await mount();
    const open = vi.fn();
    Reflect.set(element, "onImageOpen", open);
    element.resolveFileLink = () => "https://gateway.example/diagram.svg";
    await element.updateComplete;

    const button = imageButton(element);
    expect(button.type).toBe("button");
    expect(button.getAttribute("aria-label")).toBe("Enlarge Diagram");
    expect(button.querySelector("img")?.alt).toBe("Diagram");
    button.click();
    expect(open).toHaveBeenCalledExactlyOnceWith("https://gateway.example/diagram.svg", "Diagram");
  });

  it("uses the current source after the workspace resolver changes", async () => {
    const element = await mount();
    const open = vi.fn();
    Reflect.set(element, "onImageOpen", open);
    element.resolveFileLink = () => "https://gateway.example/A/diagram.svg";
    await element.updateComplete;
    const button = imageButton(element);

    element.resolveFileLink = () => "https://gateway.example/B/diagram.svg";
    await element.updateComplete;
    expect(imageButton(element)).toBe(button);
    button.click();
    expect(open).toHaveBeenCalledExactlyOnceWith("https://gateway.example/B/diagram.svg", "Diagram");
    expect(element.shadowRoot?.querySelectorAll(".image-zoom-button")).toHaveLength(1);
  });

  it("leaves linked images with their original navigation behavior", async () => {
    const element = await mount("[![Diagram](diagram.svg)](details.html)");
    Reflect.set(element, "onImageOpen", vi.fn());
    element.requestUpdate();
    await element.updateComplete;

    expect(element.shadowRoot?.querySelector("a")?.getAttribute("href")).toBe("details.html");
    expect(element.shadowRoot?.querySelector("a img")).not.toBeNull();
    expect(element.shadowRoot?.querySelector(".image-zoom-button")).toBeNull();
  });

  it("keeps standalone images non-interactive when no image viewer is provided", async () => {
    const element = await mount();
    expect(element.shadowRoot?.querySelector("img")).not.toBeNull();
    expect(element.shadowRoot?.querySelector(".image-zoom-button")).toBeNull();
  });

  it("removes the button when the image viewer is removed", async () => {
    const element = await mount();
    Reflect.set(element, "onImageOpen", vi.fn());
    element.requestUpdate();
    await element.updateComplete;
    const image = imageButton(element).querySelector("img");

    Reflect.set(element, "onImageOpen", undefined);
    element.requestUpdate();
    await element.updateComplete;
    expect(element.shadowRoot?.querySelector(".image-zoom-button")).toBeNull();
    expect(element.shadowRoot?.querySelector("img")).toBe(image);
  });

  it("enhances replacement images after a streamed message settles", async () => {
    const element = await mount("Pending $x");
    element.live = true;
    const open = vi.fn();
    Reflect.set(element, "onImageOpen", open);
    await element.updateComplete;
    expect(element.shadowRoot?.querySelector("img")).toBeNull();

    element.text = "![](replacement.svg)";
    element.live = false;
    await element.updateComplete;
    const button = imageButton(element);
    expect(button.getAttribute("aria-label")).toBe("Enlarge image");
    button.click();
    expect(open).toHaveBeenCalledExactlyOnceWith(new URL("replacement.svg", document.baseURI).href, "");
  });
});
