import { LitElement, css, html } from "lit";
import { customElement, property } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { writeClipboardText } from "../clipboard";
import { hasPotentialLatexMath, toSafeMarkdownHtml } from "../formatting/markdown";
import { installMathJaxStyles, isMathJaxReady, renderLatexWithMathJax, whenMathJaxReady } from "../formatting/mathRenderer";
import { formattedTextStyles } from "./shared";

/**
 * Tail size at which a live (still streaming) message stops being rendered as
 * markdown and is shown as line-preserving plain text until the response ends.
 *
 * Every streamed delta re-parses and replaces the whole growing tail, so the
 * per-update cost rises with tail length. Measured in Chromium against this
 * component with streaming-shaped content: 10.6ms median / 12.3ms max at 24k
 * chars, 15.1ms / 17.7ms at 32k, 43.8ms at 64k, and 135.9ms at 128k, while
 * plain text stays flat near 0ms at every size. 24k chars is therefore the
 * largest tail whose worst-case update still fits inside one 16ms frame.
 */
export const LIVE_PLAIN_TEXT_MIN_CHARS = 24_000;

/**
 * Whether this render should bypass markdown. Only a live tail qualifies:
 * settled text is parsed once and cached, so its size is not a per-update cost.
 */
export function shouldRenderLivePlainText({ text, live }: { text: string; live: boolean }): boolean {
  return live && (text.length >= LIVE_PLAIN_TEXT_MIN_CHARS || hasPotentialLatexMath(text));
}

@customElement("formatted-text")
export class FormattedText extends LitElement {
  @property() text = "";
  /**
   * True while this text is the growing tail of a live response. Live text is
   * rendered without writing the markdown cache, because every streamed prefix
   * would otherwise be retained as a separate cache entry.
   */
  @property({ type: Boolean }) live = false;

  /** Injected resolver from the owning session workspace; absent means no enhancement. */
  @property({ attribute: false })
  resolveFileLink?: (rawTarget: string) => string | undefined;

  /** The owning chat provides its shared image viewer. Linked images keep navigation. */
  @property({ attribute: false })
  onImageOpen?: (src: string, alt: string) => void;

  private readonly originalFileLinks = new WeakMap<Element, { attribute: "href" | "src"; original: string }>();
  private readonly codeBlockWrapChoices = new Map<number, boolean>();
  private previousCodeBlockText = "";

  /** Set when a cold-start retry re-render must bypass the literal-fallback cache entry. */
  private retryMathRender = false;
  /** One subscription per element; the retry promise never resolves if the engine fails to load. */
  private mathRetryScheduled = false;

  override render() {
    // Streaming replaces the Markdown DOM. Retain block choices across appended
    // text, but release them when this component receives replacement content.
    if (!this.text.startsWith(this.previousCodeBlockText)) this.codeBlockWrapChoices.clear();
    this.previousCodeBlockText = this.text;
    // A large live tail renders as plain text: Lit updates the single text node
    // in place instead of reparsing and rebuilding the whole subtree per delta.
    if (shouldRenderLivePlainText(this)) return html`<div class="formatted plain" dir="auto">${this.text}</div>`;
    return html`<div class="formatted" dir="auto" @click=${this.onFormattedClick}>${unsafeHTML(this.renderMarkdown())}</div>`;
  }

  private renderMarkdown(): string {
    if (this.retryMathRender) {
      this.retryMathRender = false;
      // Cache bypass: the first attempt may have cached a literal-fallback render.
      return toSafeMarkdownHtml(this.text, { cache: false, renderMath: renderLatexWithMathJax });
    }
    return toSafeMarkdownHtml(this.text, { cache: !this.live });
  }

  /**
   * Cold-start insurance: a settled message rendered before MathJax finished
   * loading shows literal source; re-render it once the engine is ready.
   */
  private scheduleMathRetry(): void {
    if (this.mathRetryScheduled || isMathJaxReady() || this.live || !hasPotentialLatexMath(this.text)) return;
    this.mathRetryScheduled = true;
    void whenMathJaxReady()
      .then(() => {
        this.retryMathRender = true;
        this.requestUpdate();
      })
      .catch(() => {
        // The engine failed to load; the message stays literal source.
      });
  }

  override updated(): void {
    this.enhanceCodeBlocks();
    this.enhanceFileLinks();
    this.enhanceImages();
    // CHTML draws every glyph through CSS, and document-head rules cannot
    // reach a shadow root: deliver the stylesheet into the root that just
    // rendered so MathJax output is actually visible. Idempotent per root.
    if (hasPotentialLatexMath(this.text) && this.renderRoot instanceof ShadowRoot) {
      installMathJaxStyles(this.renderRoot);
    }
    this.scheduleMathRetry();
  }

  private enhanceFileLinks(): void {
    this.renderRoot.querySelectorAll("a[href], img[src]").forEach((element) => {
      let original = this.originalFileLinks.get(element);
      if (original === undefined) {
        const attribute = element.tagName === "A" ? "href" : "src";
        const value = element.getAttribute(attribute);
        if (value === null) return;
        original = { attribute, original: value };
        this.originalFileLinks.set(element, original);
      }
      let resolved: string | undefined;
      // One resolver failure is a non-match for that element only; its siblings
      // still enhance and the written attribute is restored below.
      try { resolved = this.resolveFileLink?.(original.original); } catch { resolved = undefined; }
      element.setAttribute(original.attribute, resolved ?? original.original);
      if (resolved === undefined) element.removeAttribute("data-file-preview");
      else element.setAttribute("data-file-preview", "true");
    });
  }

  private enhanceImages(): void {
    if (this.onImageOpen === undefined) {
      this.renderRoot.querySelectorAll(".image-zoom-button").forEach((button) => {
        button.replaceWith(...button.childNodes);
      });
      return;
    }
    this.renderRoot.querySelectorAll("img").forEach((image) => {
      if (image.closest("a, button") !== null) return;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "image-zoom-button";
      button.title = "Enlarge image";
      button.setAttribute("aria-label", `Enlarge ${image.alt || "image"}`);
      image.before(button);
      button.append(image);
    });
  }

  private enhanceCodeBlocks(): void {
    this.renderRoot.querySelectorAll("pre").forEach((element, index) => {
      if (!(element instanceof HTMLPreElement) || element.parentElement?.classList.contains("code-block-wrapper") === true) return;
      const code = element.querySelector("code");
      if (!(code instanceof HTMLElement)) return;
      const language = [...code.classList].find((name) => name.startsWith("language-"))?.slice("language-".length) ?? "text";
      const wrap = this.codeBlockWrapChoices.get(index) ?? ["text", "txt", "plain", "plaintext"].includes(language.toLowerCase());
      const wrapper = document.createElement("div");
      wrapper.className = "code-block-wrapper";
      wrapper.dataset["codeBlockIndex"] = String(index);
      const toolbar = document.createElement("div");
      toolbar.className = "code-block-toolbar";
      const languageLabel = document.createElement("span");
      languageLabel.className = "code-block-language";
      languageLabel.textContent = language;
      languageLabel.title = language;
      const actions = document.createElement("div");
      actions.className = "code-block-actions";
      const wrapButton = document.createElement("button");
      wrapButton.type = "button";
      wrapButton.className = "code-wrap-button";
      wrapButton.setAttribute("aria-label", "Wrap lines");
      const indicator = document.createElement("span");
      indicator.className = "code-wrap-switch";
      indicator.setAttribute("aria-hidden", "true");
      const wrapState = document.createElement("span");
      wrapState.className = "code-wrap-state";
      wrapState.setAttribute("aria-hidden", "true");
      wrapButton.append("Wrap lines", indicator, wrapState);
      this.setCodeBlockWrap(wrapper, wrapButton, wrap);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "code-copy-button";
      button.title = "Copy code block";
      button.setAttribute("aria-label", "Copy code block");
      const icon = document.createElement("span");
      icon.setAttribute("aria-hidden", "true");
      icon.textContent = "⧉";
      button.append(icon);
      actions.append(wrapButton, button);
      toolbar.append(languageLabel, actions);
      element.before(wrapper);
      wrapper.append(toolbar, element);
    });
  }

  private setCodeBlockWrap(wrapper: HTMLElement, button: HTMLButtonElement, enabled: boolean): void {
    wrapper.dataset["wrap"] = String(enabled);
    button.setAttribute("aria-pressed", String(enabled));
    button.title = enabled ? "Disable line wrapping" : "Enable line wrapping";
    const state = button.querySelector(".code-wrap-state");
    if (state !== null) state.textContent = enabled ? "On" : "Off";
  }

  private readonly onFormattedClick = (event: MouseEvent): void => {
    if (!(event.target instanceof Element)) return;
    const imageButton = event.target.closest(".image-zoom-button");
    if (imageButton !== null) {
      const image = imageButton.querySelector("img");
      if (image !== null) this.onImageOpen?.(image.currentSrc || image.src, image.alt);
      return;
    }
    const button = event.target.closest(".code-copy-button, .code-wrap-button");
    if (!(button instanceof HTMLButtonElement)) return;
    const wrapper = button.closest(".code-block-wrapper");
    if (!(wrapper instanceof HTMLElement)) return;
    if (button.classList.contains("code-wrap-button")) {
      const enabled = wrapper.dataset["wrap"] !== "true";
      this.codeBlockWrapChoices.set(Number(wrapper.dataset["codeBlockIndex"]), enabled);
      this.setCodeBlockWrap(wrapper, button, enabled);
      return;
    }
    const code = wrapper.querySelector("pre code");
    if (!(code instanceof HTMLElement)) return;
    void this.copyCode(code.textContent, button);
  };

  private async copyCode(text: string, button: HTMLButtonElement): Promise<void> {
    const copied = await writeClipboardText(text);
    this.setCopyButtonState(button, copied ? "copied" : "failed");
    window.setTimeout(() => {
      this.setCopyButtonState(button, "idle");
    }, 1200);
  }

  private setCopyButtonState(button: HTMLButtonElement, state: "idle" | "copied" | "failed"): void {
    const icon = button.querySelector("span");
    if (icon !== null) icon.textContent = state === "copied" ? "✓" : "⧉";
    const label = state === "copied" ? "Copied code block" : state === "failed" ? "Failed to copy code block" : "Copy code block";
    button.title = label;
    button.setAttribute("aria-label", label);
  }

  static override styles = [
    formattedTextStyles,
    css`
      .formatted.plain { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; }
      .math-inline { display: inline; vertical-align: baseline; }
      .math-display { display: block; max-width: 100%; overflow-x: auto; margin: 10px 0; }
      .math-display > mjx-container { margin: 0; }
    `,
  ];
}
