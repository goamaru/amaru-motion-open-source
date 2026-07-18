import { describe, it, expect } from "vitest";
import {
  getInitials,
  deriveCompanyFromEmail,
  formatToLine,
  labelDotColor,
} from "@/lib/email-inbox-helpers";

describe("labelDotColor", () => {
  const PALETTE = ["#7EA6F0", "#4ADE80", "#E3B34E"];

  it("uses the user's own Gmail colour when they set one", () => {
    expect(labelDotColor("Label_1", "#ff0000")).toBe("#ff0000");
  });

  it("falls back to the design's label palette when Gmail has no colour", () => {
    expect(PALETTE).toContain(labelDotColor("Label_1"));
  });

  it("is stable for the same label across renders", () => {
    expect(labelDotColor("Label_42")).toBe(labelDotColor("Label_42"));
  });

  it("does not collapse every label onto one colour", () => {
    const ids = Array.from({ length: 30 }, (_, i) => `Label_${i}`);
    const used = new Set(ids.map((id) => labelDotColor(id)));
    expect(used.size).toBeGreaterThan(1);
  });

  it("never returns the reserved ember or HubSpot orange", () => {
    const ids = Array.from({ length: 50 }, (_, i) => `Label_${i}`);
    const used = new Set(ids.map((id) => labelDotColor(id)));
    expect(used.has("#E15B54")).toBe(false); // ember = the one warm accent
    expect(used.has("#F6A765")).toBe(false); // orange = reserved for HubSpot
  });
});

describe("getInitials", () => {
  it("takes first letters of two name parts", () => {
    expect(getInitials("Elena Fischer")).toBe("EF");
  });
  it("uses a single letter for one-word names", () => {
    expect(getInitials("Nina")).toBe("N");
  });
  it("falls back to the email local-part when no name", () => {
    expect(getInitials("daniel.osei@example.com")).toBe("DO");
  });
  it("returns empty string for empty input", () => {
    expect(getInitials("")).toBe("");
  });
});

describe("deriveCompanyFromEmail", () => {
  it("capitalizes the second-level domain", () => {
    expect(deriveCompanyFromEmail("elena.fischer@northwind.co")).toBe("Northwind");
  });
  it("handles multi-part TLDs", () => {
    expect(deriveCompanyFromEmail("a@team.acme.co.uk")).toBe("Acme");
  });
  it("returns empty string when no domain", () => {
    expect(deriveCompanyFromEmail("notanemail")).toBe("");
  });
});

describe("formatToLine", () => {
  it("says 'to me' when addressed to the user", () => {
    expect(formatToLine(true, "alex@example.com")).toBe("to me");
  });
  it("shows the recipient name otherwise", () => {
    expect(formatToLine(false, "Sarah K. <sarah@x.co>")).toBe("to Sarah K.");
  });
});
