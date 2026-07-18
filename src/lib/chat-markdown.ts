/**
 * Pure markdown→HTML rendering for KITT's chat replies. No React, no I/O.
 *
 * Extracted from `src/components/chat-panel.tsx` (Command rail's KITT thread)
 * so the same real-conversation markdown — tables, lists, bold, inline code —
 * renders identically wherever the shared chat thread is shown, including the
 * standalone Chat screen (`src/components/workbench/chat-screen.tsx`). Both
 * call `markdownToHtml` and then run the result through DOMPurify themselves
 * (a DOM API, so it stays at the call site, not in this node-safe module).
 */

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function renderInlineMarkdown(value: string): string {
  return escapeHtml(value)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

export function markdownToHtml(markdown: string): string {
  const normalized = markdown.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const html: string[] = [];
  let index = 0;

  while (index < lines.length) {
    const rawLine = lines[index];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      index += 1;
      continue;
    }

    const nextLine = lines[index + 1]?.trim() ?? "";
    const isTable =
      trimmed.includes("|") &&
      /^\|?[\s:-]+(\|[\s:-]+)+\|?$/.test(nextLine);

    if (isTable) {
      const headers = splitTableRow(trimmed);
      const rows: string[][] = [];
      index += 2;

      while (index < lines.length && lines[index].trim().includes("|")) {
        rows.push(splitTableRow(lines[index]));
        index += 1;
      }

      html.push(
        `<div class="overflow-x-auto"><table class="w-full border-collapse text-left text-[11px]"><thead><tr>${headers
          .map(
            (header) =>
              `<th class="border-b border-white/10 px-2 py-1 font-semibold">${renderInlineMarkdown(header)}</th>`
          )
          .join("")}</tr></thead><tbody>${rows
          .map(
            (row) =>
              `<tr>${row
                .map(
                  (cell) =>
                    `<td class="border-b border-white/5 px-2 py-1 align-top">${renderInlineMarkdown(cell)}</td>`
                )
                .join("")}</tr>`
          )
          .join("")}</tbody></table></div>`
      );
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (index < lines.length && /^[-*]\s+/.test(lines[index].trim())) {
        items.push(lines[index].trim().replace(/^[-*]\s+/, ""));
        index += 1;
      }
      html.push(
        `<ul class="list-disc space-y-1 pl-4">${items
          .map((item) => `<li>${renderInlineMarkdown(item)}</li>`)
          .join("")}</ul>`
      );
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (index < lines.length && /^\d+\.\s+/.test(lines[index].trim())) {
        items.push(lines[index].trim().replace(/^\d+\.\s+/, ""));
        index += 1;
      }
      html.push(
        `<ol class="list-decimal space-y-1 pl-4">${items
          .map((item) => `<li>${renderInlineMarkdown(item)}</li>`)
          .join("")}</ol>`
      );
      continue;
    }

    const standaloneStrong = trimmed.match(/^\*\*(.+)\*\*$/);
    if (standaloneStrong) {
      html.push(
        `<h4 class="mt-1 mb-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-white/75">${renderInlineMarkdown(
          standaloneStrong[1]
        )}</h4>`
      );
      index += 1;
      continue;
    }

    const paragraphLines: string[] = [];
    while (index < lines.length) {
      const current = lines[index].trim();
      const following = lines[index + 1]?.trim() ?? "";
      const startsTable =
        current.includes("|") &&
        /^\|?[\s:-]+(\|[\s:-]+)+\|?$/.test(following);

      if (
        !current ||
        /^[-*]\s+/.test(current) ||
        /^\d+\.\s+/.test(current) ||
        startsTable ||
        /^\*\*(.+)\*\*$/.test(current)
      ) {
        break;
      }

      paragraphLines.push(current);
      index += 1;
    }

    if (paragraphLines.length > 0) {
      html.push(
        `<p>${renderInlineMarkdown(paragraphLines.join(" "))}</p>`
      );
      continue;
    }

    index += 1;
  }

  return html.join("");
}

/** Shared DOMPurify config for rendering `markdownToHtml`'s output — both the
 *  Command rail's compact bubbles and the Chat screen's Ledger bubbles use
 *  exactly this allow-list, so a table/list/code block never sneaks through
 *  as an unstyled tag on one screen but not the other. */
export const CHAT_MARKDOWN_ALLOWED_TAGS = [
  "p",
  "strong",
  "em",
  "code",
  "ul",
  "ol",
  "li",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "div",
  "h4",
] as const;

export const CHAT_MARKDOWN_ALLOWED_ATTR = ["class"] as const;
