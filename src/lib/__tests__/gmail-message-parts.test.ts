import { describe, expect, it } from "vitest";
import {
  extractMessageAttachments,
  normalizeContentId,
} from "../gmail-message-parts";

describe("normalizeContentId", () => {
  it("removes MIME angle brackets and surrounding whitespace", () => {
    expect(normalizeContentId("  <hero-image@example.com>  ")).toBe(
      "hero-image@example.com"
    );
  });
});

describe("extractMessageAttachments", () => {
  it("finds regular and inline attachments throughout a nested multipart tree", () => {
    const attachments = extractMessageAttachments({
      parts: [
        {
          mimeType: "multipart/related",
          parts: [
            {
              mimeType: "text/html",
              body: { size: 120 },
            },
            {
              mimeType: "image/png",
              filename: "banner.png",
              headers: [{ name: "Content-ID", value: "<banner-123>" }],
              body: { attachmentId: "inline-attachment", size: 4200 },
            },
          ],
        },
        {
          mimeType: "application/pdf",
          filename: "agenda.pdf",
          body: { attachmentId: "regular-attachment", size: 9000 },
        },
      ],
    });

    expect(attachments).toEqual([
      {
        attachmentId: "inline-attachment",
        filename: "banner.png",
        mimeType: "image/png",
        size: 4200,
        contentId: "banner-123",
      },
      {
        attachmentId: "regular-attachment",
        filename: "agenda.pdf",
        mimeType: "application/pdf",
        size: 9000,
      },
    ]);
  });

  it("keeps a Content-ID image even when Gmail provides no filename", () => {
    expect(
      extractMessageAttachments({
        parts: [
          {
            mimeType: "image/jpeg",
            headers: [{ name: "content-id", value: "<photo-456>" }],
            body: { attachmentId: "photo-attachment", size: 1234 },
          },
        ],
      })
    ).toEqual([
      {
        attachmentId: "photo-attachment",
        filename: "inline-image-1.jpg",
        mimeType: "image/jpeg",
        size: 1234,
        contentId: "photo-456",
      },
    ]);
  });
});
