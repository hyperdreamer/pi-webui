// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { FormattedText, LIVE_PLAIN_TEXT_MIN_CHARS } from "./FormattedText";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function mount(text: string, live = false): Promise<FormattedText> {
  const element = new FormattedText();
  element.text = text;
  element.live = live;
  document.body.append(element);
  await element.updateComplete;
  return element;
}

function codeBlock(element: FormattedText, index = 0): HTMLElement {
  const wrapper = element.shadowRoot?.querySelectorAll<HTMLElement>(".code-block-wrapper")[index];
  if (wrapper === undefined) throw new Error(`Expected code block ${String(index)}`);
  return wrapper;
}

function wrapButton(wrapper: HTMLElement): HTMLButtonElement {
  const button = wrapper.querySelector<HTMLButtonElement>('button[aria-label="Wrap lines"]');
  if (button === null) throw new Error("Expected a Wrap lines button");
  return button;
}

function expectWrapping(wrapper: HTMLElement, enabled: boolean): void {
  expect(wrapper.dataset["wrap"]).toBe(String(enabled));
  expect(wrapButton(wrapper).getAttribute("aria-pressed")).toBe(String(enabled));
  expect(wrapButton(wrapper).querySelector(".code-wrap-state")?.textContent).toBe(enabled ? "On" : "Off");
}

describe("FormattedText code block wrapping", () => {
  it.each([
    ["", true],
    ["text", true],
    ["txt", true],
    ["plain", true],
    ["plaintext", true],
    ["TEXT", true],
    ["typescript", false],
  ])("uses the wrapping default for a %j fence", async (language, enabled) => {
    const element = await mount(`\`\`\`${language}\nA long line of content.\n\`\`\``);
    const wrapper = codeBlock(element);

    expectWrapping(wrapper, enabled);
    expect(wrapper.querySelector(".code-block-language")?.textContent).toBe(language || "text");
    expect(wrapButton(wrapper).type).toBe("button");
    expect(wrapper.querySelector(".code-block-actions")?.lastElementChild?.getAttribute("aria-label")).toBe("Copy code block");
  });

  it("toggles from the whole button and its switch while keeping the code intact", async () => {
    const element = await mount("```ts\n  const value = 1;\n\tconsole.log(value);\n```");
    const wrapper = codeBlock(element);
    const button = wrapButton(wrapper);
    const code = wrapper.querySelector("pre code");

    button.focus();
    button.click();
    expectWrapping(wrapper, true);
    expect(element.shadowRoot?.activeElement).toBe(button);

    const indicator = button.querySelector<HTMLElement>(".code-wrap-switch");
    if (indicator === null) throw new Error("Expected the switch indicator");
    indicator.click();
    expectWrapping(wrapper, false);
    expect(wrapper.querySelector("pre code")).toBe(code);
    expect(code?.textContent).toBe("  const value = 1;\n\tconsole.log(value);\n");
  });

  it("keeps wrapping independent for neighboring blocks and cached copies", async () => {
    const markdown = "```ts\nfirst();\n```\n\n```ts\nsecond();\n```";
    const first = await mount(markdown);
    const second = await mount(markdown);

    wrapButton(codeBlock(first)).click();

    expectWrapping(codeBlock(first), true);
    expectWrapping(codeBlock(first, 1), false);
    expectWrapping(codeBlock(second), false);
    expectWrapping(codeBlock(second, 1), false);
  });

  it("preserves the choice as streaming replaces the Markdown nodes and settles", async () => {
    const element = await mount("```ts\nfirst();\n```", true);
    wrapButton(codeBlock(element)).click();

    element.text += "\n\nMore text.\n\n```ts\nsecond();\n```";
    await element.updateComplete;
    expectWrapping(codeBlock(element), true);
    expectWrapping(codeBlock(element, 1), false);

    element.live = false;
    await element.updateComplete;
    expectWrapping(codeBlock(element), true);
    expectWrapping(codeBlock(element, 1), false);
  });

  it("retains the choice through the large live plain-text fallback", async () => {
    const element = await mount("```ts\nfirst();\n```", true);
    wrapButton(codeBlock(element)).click();

    element.text += `\n\n${"x".repeat(LIVE_PLAIN_TEXT_MIN_CHARS)}`;
    await element.updateComplete;
    expect(element.shadowRoot?.querySelector(".formatted.plain")).not.toBeNull();
    expect(element.shadowRoot?.querySelector(".code-wrap-button")).toBeNull();

    element.live = false;
    await element.updateComplete;
    expectWrapping(codeBlock(element), true);
  });

  it("starts fresh when the component displays replacement content", async () => {
    const element = await mount("```ts\nfirst();\n```");
    wrapButton(codeBlock(element)).click();

    element.text = "Replacement message.\n\n```ts\nsecond();\n```";
    await element.updateComplete;

    expectWrapping(codeBlock(element), false);
  });

  it("keeps one toolbar and the chosen state through unrelated updates", async () => {
    const element = await mount("```text\nLong prose.\n```");
    const wrapper = codeBlock(element);
    wrapButton(wrapper).click();

    element.resolveFileLink = () => undefined;
    await element.updateComplete;
    element.requestUpdate();
    await element.updateComplete;

    expect(codeBlock(element)).toBe(wrapper);
    expectWrapping(wrapper, false);
    expect(wrapper.querySelectorAll(".code-block-toolbar")).toHaveLength(1);
    expect(wrapper.querySelectorAll(".code-wrap-button")).toHaveLength(1);
    expect(wrapper.querySelectorAll(".code-copy-button")).toHaveLength(1);
  });

  it("copies original spaces, tabs, special characters and newlines in both states", async () => {
    const original = "  const message = \"<tag>&value\";\n\treturn message;  \n";
    const element = await mount(`\`\`\`ts\n${original}\`\`\``);
    const wrapper = codeBlock(element);
    const copy = wrapper.querySelector<HTMLButtonElement>(".code-copy-button");
    if (copy === null) throw new Error("Expected the Copy button");
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    vi.useFakeTimers();

    copy.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(writeText).toHaveBeenNthCalledWith(1, original);
    expect(copy.getAttribute("aria-label")).toBe("Copied code block");

    wrapButton(wrapper).click();
    copy.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(writeText).toHaveBeenNthCalledWith(2, original);
    expect(writeText).toHaveBeenCalledTimes(2);
    expectWrapping(wrapper, true);

    await vi.advanceTimersByTimeAsync(1200);
    expect(copy.getAttribute("aria-label")).toBe("Copy code block");
    expectWrapping(wrapper, true);
  });

  it("leaves inline code outside the block controls", async () => {
    const element = await mount("Use `const value = 1` inline.");

    expect(element.shadowRoot?.querySelector("code")?.textContent).toBe("const value = 1");
    expect(element.shadowRoot?.querySelector(".code-block-toolbar")).toBeNull();
  });
});
