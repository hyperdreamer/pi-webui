# Inline Math Rendering Design

## Background

The conversation screenshot shows the boxed inline expression `F: U → ℝ²` separated from the sentence around it. Inline formulas should read as part of the prose. Display formulas should remain centered on their own rows.

The Markdown renderer already distinguishes inline formulas from display formulas. It emits a `math-inline` span for the former and a `math-display` block for the latter. The inline component rule currently assigns `inline-block`, horizontal scrolling, and a shifted vertical alignment to the entire formula wrapper. That wrapper can make an inline expression behave like a detached unit in a sentence.

## Goal

Keep inline formulas on the text baseline and flowing with the surrounding sentence. Preserve the existing display-math layout and its horizontal overflow handling.

## Design

Retain the existing TeX tokenization, MathJax rendering, generated wrapper elements, and accessibility labels. Change only the inline wrapper styling so it participates in ordinary inline text layout and uses the surrounding text baseline. The block wrapper for display math keeps its current block layout, margins, and horizontal overflow behavior.

Inline formulas remain complete math expressions. The browser may move an expression as a unit at a natural line break, while adjacent text continues to wrap normally. This matches option A in the comparison image.

![Inline math layout comparison](assets/2026-11-25-inline-math-layout-options.png)

## Error handling and compatibility

No parser, TeX, or MathJax failure behavior changes. Unsupported or failed formulas continue to use the current literal-source fallback. Existing Markdown messages retain the same HTML structure and accessibility labels. Display formulas retain their current scroll containment.

## Verification

Add focused component coverage for the inline wrapper's display and baseline rules, and retain the existing display-math overflow test. Run the relevant formatting and component tests, typecheck, and lint the changed files. Inspect a browser rendering of a sentence containing a boxed inline formula and a separate display equation to confirm their layout.

## Scope

This change addresses inline formula flow in formatted assistant messages. It does not change Markdown parsing rules, MathJax configuration, formula sizing policy, or unrelated transcript styling.
