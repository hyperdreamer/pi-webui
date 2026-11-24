import { describe, expect, it } from "vitest";
import { canonicalSessionLinkTarget, extractSessionLinks } from "./sessionLinks";

describe("session link extraction", () => {
  it("returns exact spans, labels, and kinds for Markdown links, images, and angle destinations", () => {
    const text = "![A label](<file://localhost/tmp/a b.txt#section>) and [HTTP](https://EXAMPLE.test:443/a)";
    expect(extractSessionLinks(text)).toEqual([
      { target: "file://localhost/tmp/a b.txt#section", label: "A label", kind: "file", start: 0, end: 50 },
      { target: "https://EXAMPLE.test:443/a", label: "HTTP", kind: "url", start: 55, end: 89 },
    ]);
  });

  it.each([
    ["[graph](</tmp/a b.txt>)", "/tmp/a b.txt", 23, "graph"],
    ["[graph](</tmp/a%20b.txt>)", "/tmp/a b.txt", 25, "graph"],
    ["/tmp/a%20b.txt", "/tmp/a b.txt", 14, undefined],
    ["[graph](<~/a b.txt>)", "~/a b.txt", 20, "graph"],
    ["~/a%20b.txt", "~/a b.txt", 11, undefined],
    ["[graph](<C:/a b.txt>)", "C:/a b.txt", 21, "graph"],
    ["C:/a%20b.txt", "C:/a b.txt", 12, undefined],
    ["[graph](<relative dir/a.txt>)", "relative dir/a.txt", 29, "graph"],
    ["relative%20dir/a.txt", "relative dir/a.txt", 20, undefined],
  ] as const)("recognizes a space-bearing local destination %s with its exact span", (text, target, end, label) => {
    expect(extractSessionLinks(text)).toEqual([
      { target, kind: "file", start: 0, end, ...(label === undefined ? {} : { label }) },
    ]);
  });

  it("does one percent-decoding pass and keeps malformed escapes unchanged", () => {
    expect(extractSessionLinks("file:///tmp/a%2520b.txt")).toEqual([
      { target: "file:///tmp/a%20b.txt", kind: "file", start: 0, end: 23 },
    ]);
    expect(extractSessionLinks("/tmp/a%ZZ.txt /tmp/a%FF.txt")).toEqual([
      { target: "/tmp/a%ZZ.txt", kind: "file", start: 0, end: 13 },
      { target: "/tmp/a%FF.txt", kind: "file", start: 14, end: 27 },
    ]);
  });

  it("accepts local file hosts and drops non-local or unsupported schemes", () => {
    expect(extractSessionLinks("file://localhost/tmp/a.txt")).toEqual([
      { target: "file://localhost/tmp/a.txt", kind: "file", start: 0, end: 26 },
    ]);
    expect(extractSessionLinks("file://other-host/tmp/a.txt mailto:user@example.test ftp://example.test/a data:text/plain,a")).toEqual([]);
  });

  it("recognizes absolute, home, drive, extension, and line-suffixed relative paths", () => {
    expect(extractSessionLinks("/tmp/a.txt ~/a.txt C:/work/a.txt C:\\work\\a.txt relative.txt relative:123 relative:123:45 plain").map(({ target, kind }) => ({ target, kind }))).toEqual([
      { target: "/tmp/a.txt", kind: "file" },
      { target: "~/a.txt", kind: "file" },
      { target: "C:/work/a.txt", kind: "file" },
      { target: "C:\\work\\a.txt", kind: "file" },
      { target: "relative.txt", kind: "file" },
      { target: "relative", kind: "file" },
      { target: "relative", kind: "file" },
    ]);
  });

  it("recognizes exact local path forms and adjacent autolinks", () => {
    const text = "C:/work/a.txt:123:45 C:\\work\\a.txt:123 ~\\a.txt //server/share/a.txt /tmp/a.txt<https://example.test/b>";
    const matches = extractSessionLinks(text);
    expect(matches.map(({ target }) => target)).toEqual([
      "C:/work/a.txt", "C:\\work\\a.txt", "~\\a.txt", "/tmp/a.txt", "https://example.test/b",
    ]);
    expect(matches.map(({ start, end }) => text.slice(start, end))).toEqual([
      "C:/work/a.txt:123:45", "C:\\work\\a.txt:123", "~\\a.txt", "/tmp/a.txt", "<https://example.test/b>",
    ]);
  });

  it("rejects extensionless slash-relative paths and empty local targets", () => {
    expect(extractSessionLinks("dir/plain src/plain/file")).toEqual([]);
    expect(canonicalSessionLinkTarget("")).toBeUndefined();
    expect(canonicalSessionLinkTarget("#section")).toBeUndefined();
  });

  it("trims only unbalanced punctuation and trailing sentence punctuation", () => {
    expect(extractSessionLinks("https://example.test/a_(b). https://example.test/a_(b))")).toEqual([
      { target: "https://example.test/a_(b)", kind: "url", start: 0, end: 26 },
      { target: "https://example.test/a_(b)", kind: "url", start: 28, end: 54 },
    ]);
  });

  it("scans fence bodies and inline code while skipping fence lines", () => {
    const text = "~~~typescript\nhttp://language-tag.example\n~~~\n~~~\n[/tmp/inside.txt]\n~~~ `[/tmp/inline.txt]`";
    const matches = extractSessionLinks(text);
    expect(matches.map((match) => match.target)).toEqual(["http://language-tag.example", "/tmp/inside.txt", "/tmp/inline.txt"]);
    expect(matches.map(({ start, end }) => text.slice(start, end))).toEqual(["http://language-tag.example", "[/tmp/inside.txt]", "[/tmp/inline.txt]"]);
    const afterFence = "~~~\n[inside](/tmp/inside.txt)\n~~~\nAfter [outside](/tmp/outside.txt)";
    expect(extractSessionLinks(afterFence).map(({ start, end }) => afterFence.slice(start, end))).toEqual(["[inside](/tmp/inside.txt)", "[outside](/tmp/outside.txt)"]);
  });

  it("consumes nested and escaped Markdown labels without fabricating targets", () => {
    expect(extractSessionLinks("[outer [inner]](ftp://example.test/a.txt)")).toEqual([]);
    const text = "[foo\\[bar](https://example.test/a)";
    expect(extractSessionLinks(text)).toEqual([
      { target: "https://example.test/a", label: "foo\\[bar", kind: "url", start: 0, end: text.length },
    ]);
  });

  it("decodes encoded file delimiters once and preserves their path identity", () => {
    for (const [encoded, decoded] of [["%23", "#"], ["%3F", "?"]] as const) {
      const text = `file:///tmp/name${encoded}suffix.txt`;
      const match = extractSessionLinks(text)[0];
      expect(match).toEqual({ target: `file:///tmp/name\\${decoded}suffix.txt`, kind: "file", start: 0, end: text.length });
      if (match === undefined) throw new Error("Expected a file URL");
      expect(canonicalSessionLinkTarget(match.target)?.path).toBe(`/tmp/name${decoded}suffix.txt`);
    }
  });

  it("preserves encoded local delimiters as path characters", () => {
    for (const [encoded, decoded] of [["%23", "#"], ["%3F", "?"]] as const) {
      const text = `/tmp/a${encoded}b.txt`;
      const match = extractSessionLinks(text)[0];
      expect(match).toMatchObject({ target: `/tmp/a${decoded === "#" ? "\\#" : decoded}b.txt`, kind: "file" });
      if (match === undefined) throw new Error("Expected an encoded local path");
      const canonical = canonicalSessionLinkTarget(match.target);
      expect(canonical).toMatchObject({
        path: `/tmp/a${decoded}b.txt`,
        identity: `file\u0000/tmp/a${decoded}b.txt`,
      });
      expect(canonical?.fragment).toBeUndefined();
    }

    expect(canonicalSessionLinkTarget("/tmp/a.txt#section")).toMatchObject({
      path: "/tmp/a.txt",
      fragment: "section",
    });
  });

  it("retains decoded literal delimiters in the target without an auxiliary path", () => {
    const cases = [
      ["/tmp/a%23b.txt", "/tmp/a\\#b.txt", "/tmp/a#b.txt"],
      ["/tmp/a\\#b.txt", "/tmp/a\\#b.txt", "/tmp/a#b.txt"],
      ["/tmp/a%2523b.txt", "/tmp/a%23b.txt", "/tmp/a%23b.txt"],
      ["file:///tmp/a%23b.txt#section", "file:///tmp/a\\#b.txt#section", "/tmp/a#b.txt"],
      ["file:///tmp/a%3Fb.txt", "file:///tmp/a\\?b.txt", "/tmp/a?b.txt"],
      ["file:///tmp/a%253Fb.txt", "file:///tmp/a%3Fb.txt", "/tmp/a%3Fb.txt"],
    ];
    for (const [citation, target, path] of cases) {
      if (citation === undefined) throw new Error("Missing delimiter citation");
      const matches = extractSessionLinks(citation);
      expect(matches).toHaveLength(1);
      const match = matches[0];
      expect(match).toEqual({ target, kind: "file", start: 0, end: citation.length });
      if (match === undefined) throw new Error("Missing delimiter target");
      expect(canonicalSessionLinkTarget(match.target)?.path).toBe(path);
    }
  });

  it("preserves drive authorities in accepted file URLs", () => {
    for (const target of ["file://C:/work/a.txt", "file://C:\\work\\a.txt"]) {
      expect(canonicalSessionLinkTarget(target)).toMatchObject({
        kind: "file",
        path: "/C:/work/a.txt",
        identity: "file\u0000/C:/work/a.txt",
      });
    }
  });

  it("preserves URL ports, file URL suffixes, and balanced Markdown parentheses", () => {
    const text = "[service](http://localhost:8080) [file](file:///tmp/build:123) [wiki](https://example.test/a_(b))";
    const matches = extractSessionLinks(text);
    expect(matches.map((match) => match.target)).toEqual(["http://localhost:8080", "file:///tmp/build:123", "https://example.test/a_(b)"]);
    expect(matches.map(({ start, end }) => text.slice(start, end))).toEqual(["[service](http://localhost:8080)", "[file](file:///tmp/build:123)", "[wiki](https://example.test/a_(b))"]);
  });


  it("does not reinterpret unsupported Markdown destinations", () => {
    expect(extractSessionLinks("[private](file://other-host/tmp/a.txt) [ftp](ftp://example.test/a.txt) [link](mailto:user@example.test)")).toEqual([]);
  });

  it("preserves inline-code and balanced bracket targets", () => {
    expect(extractSessionLinks("`/tmp/a.txt` /tmp/reports[1] https://[::1]").map((match) => match.target)).toEqual(["/tmp/a.txt", "/tmp/reports[1]", "https://[::1]"]);
  });

  it("preserves distinct decoded file paths and traversal segments", () => {
    expect(canonicalSessionLinkTarget("file:///tmp/a b.txt")?.path).toBe("/tmp/a b.txt");
    expect(canonicalSessionLinkTarget("file:///tmp/a%20b.txt")?.path).toBe("/tmp/a%20b.txt");
    expect(canonicalSessionLinkTarget("file:///tmp/symlink/../a.txt")?.path).toBe("/tmp/symlink/../a.txt");
    const targets = ["file:///tmp/a%20b.txt", "file:///tmp/a%2520b.txt"].map((text) => extractSessionLinks(text)[0]?.target ?? "");
    expect(targets.map((target) => canonicalSessionLinkTarget(target)?.path)).toEqual(["/tmp/a b.txt", "/tmp/a%20b.txt"]);
  });

  it("handles a long unmatched bracket sequence within the scan budget", () => {
    const start = performance.now();
    expect(extractSessionLinks("[".repeat(240_000))).toEqual([]);
    expect(extractSessionLinks(`${"[".repeat(240_000)}]`)).toEqual([]);
    expect(extractSessionLinks(`/tmp/a${"]".repeat(20_000)}`)[0]?.target).toBe("/tmp/a");
    expect(performance.now() - start).toBeLessThan(600);
  });

  it("handles long runs of unmatched Markdown and autolink openers", () => {
    const start = performance.now();
    expect(extractSessionLinks("[](".repeat(8_000))).toEqual([]);
    expect(extractSessionLinks("<".repeat(240_000))).toEqual([]);
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  it("retains exactly 1,000 matches", () => {
    const text = Array.from({ length: 1001 }, (_, index) => `/tmp/${String(index)}.txt`).join(" ");
    expect(extractSessionLinks(text)).toHaveLength(1000);
  });


  it("canonicalizes file localhost, fragments, and the one-pass encoded path", () => {
    expect(canonicalSessionLinkTarget("file://localhost/tmp/a%20b.txt#section")).toEqual({
      kind: "file",
      target: "file://localhost/tmp/a%20b.txt#section",
      path: "/tmp/a%20b.txt",
      fragment: "section",
      identity: "file\u0000/tmp/a%20b.txt",
    });
  });
});
