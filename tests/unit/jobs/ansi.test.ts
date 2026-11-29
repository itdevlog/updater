import { describe, expect, it } from "vitest";

import { escapeHtml, renderAnsiToHtml } from "@/lib/jobs/ansi";

describe("escapeHtml", () => {
  it("escapes every HTML metacharacter", () => {
    expect(escapeHtml(`<script>"x" & 'y'</script>`)).toBe(
      "&lt;script&gt;&quot;x&quot; &amp; &#x27;y&#x27;&lt;/script&gt;",
    );
  });
});

describe("renderAnsiToHtml", () => {
  it("escapes raw HTML from logs", () => {
    const html = renderAnsiToHtml(`<img src=x onerror="alert(1)"> & <b>bold</b>`);

    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;img");
    expect(html).toContain("&amp;");
    expect(html).toContain("&lt;b&gt;");
  });

  it("converts ANSI colour sequences to spans", () => {
    const html = renderAnsiToHtml("\u001b[31mred\u001b[0m plain");

    expect(html).toContain('<span style="color:rgb(187,0,0)">red</span>');
    expect(html).toContain(" plain");
  });

  it("keeps ANSI output escaped when conversion is applied twice", () => {
    const html = renderAnsiToHtml("\u001b[32mok\u001b[0m & <script>");

    expect(html).toContain("&amp;");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("&amp;amp;");
  });
});
