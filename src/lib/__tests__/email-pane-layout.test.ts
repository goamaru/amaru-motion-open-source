import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const emailInboxSource = readFileSync(
  new URL("../../components/email-inbox.tsx", import.meta.url),
  "utf8"
);
const globalStyles = readFileSync(
  new URL("../../app/globals.css", import.meta.url),
  "utf8"
);
const emailListPaneSource = readFileSync(
  new URL("../../components/email/email-list-pane.tsx", import.meta.url),
  "utf8"
);

describe("email reading-pane layout", () => {
  it("defaults the inbox to Gmail Primary instead of merging every category", () => {
    expect(emailInboxSource).toContain(
      'const [activeTab, setActiveTab] = useState<GmailTab>("primary");'
    );
    expect(emailInboxSource).toContain('GMAIL_CATEGORY_LABELS[activeTab]');
  });

  it("lets the detail column shrink when sender content has a large intrinsic width", () => {
    expect(emailInboxSource).toMatch(
      /<div className="flex min-h-0 min-w-0 flex-1 flex-col(?: overflow-hidden)?">/
    );
  });

  it("wraps preformatted diagnostic headers instead of pushing toolbar actions off-screen", () => {
    expect(globalStyles).toMatch(
      /\.read-html pre \{[^}]*white-space: pre-wrap;[^}]*overflow-wrap: anywhere;[^}]*word-break: break-word;[^}]*\}/
    );
  });

  it("offers recoverable bulk Trash controls for visible email rows", () => {
    expect(emailListPaneSource).toContain("Select all visible emails");
    expect(emailListPaneSource).toContain("Move selected conversations to Trash");
    expect(emailInboxSource).toContain('fetch("/api/email/actions/bulk"');
    expect(emailInboxSource).toContain('action: "untrash"');
    expect(emailInboxSource).toContain('selectionEnabled={activeFolder !== "trash"}');
  });
});
