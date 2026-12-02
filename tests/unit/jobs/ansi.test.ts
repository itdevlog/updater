import { describe, expect, it } from "vitest";
import { ansiToHtml, ansiToPlainText, stripAnsi } from "@/lib/jobs/ansi";

describe("ANSI log rendering", () => {
  it("renders ANSI colors as HTML", () => {
    const html = ansiToHtml("\u001b[31mred\u001b[0m and \u001b[1mbold\u001b[0m");

    expect(html).toContain("red");
    expect(html).toContain("bold");
    expect(html).toContain("span");
    expect(html).not.toContain("\u001b");
  });

  it("escapes untrusted HTML in log output", () => {
    const html = ansiToHtml('<script>alert("x")</script> & <img src=x onerror=alert(1)>');

    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&amp;");
  });

  it("keeps escaped HTML safe even when ANSI styling surrounds it", () => {
    const html = ansiToHtml("\u001b[32m<script>bad()</script>\u001b[0m");

    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("style=");
  });

  it("returns plain text without escape sequences or HTML markup", () => {
    const text = ansiToPlainText("\u001b[31mred\u001b[0m <b>literal</b>");

    expect(text).toBe("red <b>literal</b>");
    expect(text).not.toContain("\u001b");
  });

  it("strips common ANSI control sequences from copied text", () => {
    expect(stripAnsi("\u001b[1;32mok\u001b[0m\u001b[K")).toBe("ok");
  });
});
