import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import { query, getDatabaseErrorMessage, isDatabaseUnavailableError } from "@/lib/db";
import type { Client } from "@/lib/types";
import { readFileSync } from "fs";
import { join } from "path";
import PizZip from "pizzip";
import Docxtemplater from "docxtemplater";

type RouteContext = { params: Promise<{ id: string }> };

const TEMPLATES_DIR = join(process.cwd(), "templates");
const TEMPLATE_FILES: Record<string, string> = {
  coaching: "coaching-agreement-template.docx",
  recruiting: "recruiting-agreement.docx",
  aifsg: "aifsg-agreement.docx",
};

/**
 * Format a date as "Month Day, Year" (e.g., "March 28, 2026")
 */
function formatDate(date: Date): string {
  return date.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

/**
 * Calculate end date: 3 months from today by default (standard coaching package)
 */
function calculateEndDate(startDate: Date, packageType?: string | null): Date {
  const end = new Date(startDate);
  // Default 3-month term
  const months = packageType?.toLowerCase().includes("6") ? 6 : 3;
  end.setMonth(end.getMonth() + months);
  return end;
}

/**
 * POST /api/clients/:id/agreement — Generate a filled coaching agreement.
 * Body: { scope_of_work?: string, fees?: string, end_date?: string }
 * Returns: application/vnd.openxmlformats-officedocument.wordprocessingml.document
 */
export async function POST(req: NextRequest, ctx: RouteContext) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const { id } = await ctx.params;
    const [client] = await query<Client>(`SELECT * FROM clients WHERE id = $1`, [id]);
    if (!client) {
      return NextResponse.json({ error: "Client not found" }, { status: 404 });
    }

    const body = await req.json().catch(() => ({}));
    const templateId: string = body.template || "coaching";
    const scopeOfWork = body.scope_of_work || "Career coaching sessions as outlined in the proposal.";
    const fees = body.fees || "As outlined in the invoice provided separately.";
    const today = new Date();
    const endDate = body.end_date ? new Date(body.end_date) : calculateEndDate(today, client.package);

    // Read the selected template
    const templateFile = TEMPLATE_FILES[templateId] || TEMPLATE_FILES.coaching;
    const templatePath = join(TEMPLATES_DIR, templateFile);
    let templateBuf: Buffer;
    try {
      templateBuf = readFileSync(templatePath);
    } catch {
      return NextResponse.json(
        { error: `Agreement template not found: ${templateFile}` },
        { status: 500 }
      );
    }

    const zip = new PizZip(templateBuf);
    // Instead, do direct XML text replacement in the document.
    const docXml = zip.file("word/document.xml")?.asText();
    if (!docXml) {
      return NextResponse.json({ error: "Invalid template format" }, { status: 500 });
    }

    // XML-aware text replacements.
    // Word splits text across XML runs (<w:r>), so we match against the XML
    // structure, not just the visible text.
    let filledXml = docXml;

    const clientName = client.name;
    const clientEmail = client.email;

    if (templateId === "recruiting") {
      // ── Recruiting Agreement slots ──
      // 1. Date placeholder: "(DATE)"
      filledXml = filledXml.replace(/\(DATE\)/g, formatDate(today));

      // 2. Client legal name in signature: "[Legal Name]"
      filledXml = filledXml.replace(/\[Legal Name\]/g, clientName);

      // 3. Exclusivity duration placeholder
      filledXml = filledXml.replace(/\[INSERT DURATION\]/g, "ninety (90) days");

      // 4. Client email in notices section
      const noticeIdx = filledXml.indexOf(">Email:<");
      if (noticeIdx > -1) {
        filledXml = filledXml.replace(/>Email:</, `>Email: ${clientEmail}<`);
      }
    } else {
      // ── Coaching / AIFSG Agreement slots ──
      // 1. Date in header: "October 16, 2023" → today's date
      filledXml = filledXml.replace(
        /October 16, 2023/g,
        formatDate(today)
      );

      // 2. Client name in intro (smart quotes U+201D)
      filledXml = filledXml.replace(
        /Consultant\u201d\) and <\/w:t>/,
        `Consultant\u201d) and ${clientName}</w:t>`
      );

      // 3. Term end date: "until " ends an XML run
      filledXml = filledXml.replace(
        /until <\/w:t>/,
        `until ${formatDate(endDate)}</w:t>`
      );

      // 4. Client email in notices section
      const clientNoticeIdx = filledXml.indexOf("If to the Client:");
      if (clientNoticeIdx > -1) {
        const emailFieldIdx = filledXml.indexOf(">Email:<", clientNoticeIdx);
        if (emailFieldIdx > -1) {
          filledXml = filledXml.replace(
            />Email:</,
            `>Email: ${clientEmail}<`
          );
        }
      }

      // 5. Signature block: "[Name]" → client name
      filledXml = filledXml.replace(/\[Name\]/g, clientName);

      // 6. Exhibit A — Scope of Work
      filledXml = filledXml.replace(
        /\[Description of Services to be set forth\]/g,
        scopeOfWork
      );

      // 7. Exhibit A — Fees (coaching only, AIFSG has no fees)
      filledXml = filledXml.replace(
        /\[Fees and billing to be set forth\.\]/g,
        fees
      );
    }

    // Update the XML in the zip
    zip.file("word/document.xml", filledXml);

    // Generate the filled document
    const filledBuf = zip.generate({ type: "nodebuffer" });

    // Update client record
    await query(
      `UPDATE clients SET agreement_generated_at = NOW(), status = CASE WHEN status = 'prospect' THEN 'onboarding' ELSE status END WHERE id = $1`,
      [id]
    );

    return new Response(new Uint8Array(filledBuf), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Content-Disposition": `attachment; filename="Coaching Agreement - ${client.name}.docx"`,
      },
    });
  } catch (error) {
    if (isDatabaseUnavailableError(error)) {
      return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 503 });
    }
    console.error("[clients/agreement] Error:", error);
    return NextResponse.json({ error: getDatabaseErrorMessage(error) }, { status: 500 });
  }
}
