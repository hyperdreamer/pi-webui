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

  it("trims only unbalanced punctuation and trailing sentence punctuation", () => {
    expect(extractSessionLinks("https://example.test/a_(b). https://example.test/a_(b))")).toEqual([
      { target: "https://example.test/a_(b)", kind: "url", start: 0, end: 26 },
      { target: "https://example.test/a_(b)", kind: "url", start: 27, end: 54 },
    ]);
  });

  it("scans fence bodies and inline code while skipping the opening language tag", () => {
    expect(extractSessionLinks("~~~typescript\nhttp://language-tag.example\n~~~\n~~~\n[/tmp/inside.txt]\n~~~ `[/tmp/inline.txt]`")).toEqual([
      { target: "/tmp/inside.txt", label: undefined, kind: "file", start: 53, end: 70 },
      { target: "/tmp/inline.txt", label: undefined, kind: "file", start: 76, end: 94 },
    ]);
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
