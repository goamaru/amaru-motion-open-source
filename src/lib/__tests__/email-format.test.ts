import { describe, expect, it } from "vitest";
import {
  ensureHtmlEmailBody,
  parseMailtoLink,
  plainTextToHtml,
} from "@/lib/email-format";

describe("email formatting", () => {
  it("turns a plain outgoing body into HTML", () => {
    expect(ensureHtmlEmailBody("Hello\nthere")).toBe("<p>Hello<br/>there</p>");
    expect(ensureHtmlEmailBody("<p>Hello</p>")).toBe("<p>Hello</p>");
    expect(ensureHtmlEmailBody("  ")).toBe("");
    expect(plainTextToHtml("One\n\nTwo")).toBe("<p>One</p><p>Two</p>");
  });

  it("parses mailto fields for Motion's composer", () => {
    expect(
      parseMailtoLink(
        "mailto:recipient%40example.com?cc=team%40example.com&subject=Hello%20there&body=Can%20we%20talk%3F"
      )
    ).toEqual({
      to: "recipient@example.com",
      cc: "team@example.com",
      subject: "Hello there",
      body: "Can we talk?",
    });
  });

  it("ignores ordinary web links", () => {
    expect(parseMailtoLink("https://example.com")).toBeNull();
  });
});
