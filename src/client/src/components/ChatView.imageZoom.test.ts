// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import { ChatView } from "./ChatView";
import type { FormattedText } from "./FormattedText";
import type { ChatLine } from "./shared";

const messages: ChatLine[] = [
  { role: "user", parts: [{ type: "text", text: "![user](user.svg)" }] },
  { role: "assistant", parts: [{ type: "text", text: "![assistant](assistant.svg)" }] },
  { role: "assistant", parts: [{ type: "thinking", text: "![thinking](thinking.svg)" }] },
  { role: "assistant", parts: [{ type: "skillInvocation", name: "skill", location: "/skill/SKILL.md", content: "![skill](skill.svg)" }] },
  { role: "tool", parts: [{ type: "toolResult", toolName: "read", text: "![tool](tool.svg)", isError: false }] },
  { role: "assistant", parts: [{ type: "image", mimeType: "image/png", data: "QUJD" }] },
];

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
});

async function settled(view: ChatView): Promise<void> {
  await view.updateComplete;
  await Promise.all(Array.from(view.shadowRoot?.querySelectorAll<FormattedText>("formatted-text") ?? [], (child) => child.updateComplete));
}

async function mounted(): Promise<{ view: ChatView; dialog: HTMLDialogElement }> {
  const view = new ChatView();
  view.sessionId = "image-test";
  view.messages = messages;
  view.messageEnd = messages.length;
  view.messageTotal = messages.length;
  view.clientQueuedMessages = [{ kind: "steer", text: "![queued](queued.svg)" }];
  view.resolveFileLink = (raw) => `https://gateway.example/${raw}`;
  document.body.append(view);
  await settled(view);
  const dialog = view.shadowRoot?.querySelector<HTMLDialogElement>("dialog.image-zoom");
  if (dialog === null || dialog === undefined) throw new Error("Expected the image dialog");
  // jsdom has no native modal implementation. Browser verification covers the
  // real dialog, focus restoration, keyboard activation and viewport geometry.
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  for (const details of view.shadowRoot?.querySelectorAll<HTMLDetailsElement>("details.event-group") ?? []) {
    details.open = true;
    details.dispatchEvent(new Event("toggle"));
  }
  await settled(view);
  return { view, dialog };
}

function markdownImageButton(view: ChatView, alt: string): HTMLButtonElement {
  for (const child of view.shadowRoot?.querySelectorAll<FormattedText>("formatted-text") ?? []) {
    const button = child.shadowRoot?.querySelector<HTMLButtonElement>(".image-zoom-button");
    if (button?.querySelector("img")?.alt === alt) return button;
  }
  throw new Error(`Expected an enlargement button for ${alt}`);
}

function buttonWithLabel(dialog: HTMLDialogElement, label: string): HTMLButtonElement {
  const button = dialog.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (button === null) throw new Error(`Expected the ${label} button`);
  return button;
}

describe("ChatView image viewer", () => {
  for (const alt of ["user", "assistant", "thinking", "skill", "tool", "queued"]) {
    it(`enlarges ${alt} Markdown images in the shared viewer`, async () => {
      const { view, dialog } = await mounted();
      markdownImageButton(view, alt).click();
      await settled(view);
      expect(dialog.open).toBe(true);
      expect(dialog.querySelector("img")?.src).toBe(`https://gateway.example/${alt}.svg`);
      expect(dialog.querySelector("img")?.alt).toBe(alt);
      buttonWithLabel(dialog, "Close image").click();
      await settled(view);
      expect(dialog.open).toBe(false);
    });
  }

  it("switches between fitting the window and showing the actual image size", async () => {
    const { view, dialog } = await mounted();
    const native = view.shadowRoot?.querySelector<HTMLImageElement>(".chat-image");
    if (native === null || native === undefined) throw new Error("Expected an image part");
    native.click();
    await settled(view);
    expect(dialog.querySelector("img")?.src).toBe("data:image/png;base64,QUJD");
    expect(dialog.querySelector("img")?.classList.contains("actual-size")).toBe(false);

    buttonWithLabel(dialog, "Show actual image size").click();
    await settled(view);
    expect(dialog.querySelector("img")?.classList.contains("actual-size")).toBe(true);
    buttonWithLabel(dialog, "Fit image to window").click();
    await settled(view);
    expect(dialog.querySelector("img")?.classList.contains("actual-size")).toBe(false);
  });

  it("resets to fit mode when opening another image", async () => {
    const { view, dialog } = await mounted();
    markdownImageButton(view, "assistant").click();
    await settled(view);
    buttonWithLabel(dialog, "Show actual image size").click();
    await settled(view);
    buttonWithLabel(dialog, "Close image").click();
    await settled(view);
    markdownImageButton(view, "user").click();
    await settled(view);
    expect(dialog.querySelector("img")?.classList.contains("actual-size")).toBe(false);
  });

  it("ignores a queued close event after a newer image has opened", async () => {
    const { view, dialog } = await mounted();
    markdownImageButton(view, "assistant").click();
    await settled(view);
    buttonWithLabel(dialog, "Close image").click();
    await settled(view);
    markdownImageButton(view, "user").click();
    await settled(view);

    dialog.dispatchEvent(new Event("close"));
    await settled(view);
    expect(dialog.open).toBe(true);
    expect(dialog.querySelector("img")?.alt).toBe("user");
  });

  it("dismisses the viewer on cancellation and session change", async () => {
    const { view, dialog } = await mounted();
    markdownImageButton(view, "assistant").click();
    await settled(view);
    dialog.dispatchEvent(new Event("cancel"));
    await settled(view);
    expect(dialog.open).toBe(false);

    markdownImageButton(view, "user").click();
    await settled(view);
    view.sessionId = "another-session";
    await settled(view);
    expect(dialog.open).toBe(false);
  });
});
