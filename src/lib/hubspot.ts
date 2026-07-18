/**
 * HubSpot CRM integration — Sales Extension features.
 *
 * Provides: contact lookup, contact details, deal associations,
 * activity timeline, email logging, and contact creation.
 *
 * Requires: HUBSPOT_ACCESS_TOKEN in .env (Private App token)
 * Scopes: crm.objects.contacts.read, crm.objects.contacts.write,
 *         crm.objects.deals.read, crm.objects.emails.write,
 *         sales-email-read, timeline
 */

/* ─── Types ──────────────────────────────────────────── */

export interface HubSpotContact {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  company: string;
  jobTitle: string;
  phone: string;
  lifecycleStage: string;
  lastContactedAt: string | null;
  createDate: string;
  hubspotUrl: string;
}

export interface HubSpotDeal {
  id: string;
  name: string;
  stage: string;
  amount: number | null;
  closeDate: string | null;
  pipeline: string;
  hubspotUrl: string;
}

export interface HubSpotActivity {
  id: string;
  type: "email" | "note" | "call" | "meeting" | "task";
  subject: string;
  body: string;
  timestamp: string;
}

export interface HubSpotContactProfile {
  contact: HubSpotContact | null;
  deals: HubSpotDeal[];
  recentActivity: HubSpotActivity[];
  found: boolean;
}

import { getSetting } from "./settings";

const HUBSPOT_API = "https://api.hubapi.com";

/**
 * Get the access token from DB settings, falling back to env var.
 */
async function getAccessToken(): Promise<string | null> {
  const token = await getSetting("hubspot_access_token", "");
  return token || process.env.HUBSPOT_ACCESS_TOKEN || null;
}

async function hubspotHeaders(): Promise<Record<string, string>> {
  const token = await getAccessToken();
  if (!token) throw new Error("HUBSPOT_ACCESS_TOKEN is not configured");
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
}

/**
 * Check if HubSpot integration is configured.
 */
export async function isHubSpotConfigured(): Promise<boolean> {
  const token = await getAccessToken();
  return !!token;
}

/**
 * Search for a HubSpot contact by email address.
 * Returns the contact ID if found, null otherwise.
 */
export async function findContactByEmail(email: string): Promise<string | null> {
  try {
    const res = await fetch(`${HUBSPOT_API}/crm/v3/objects/contacts/search`, {
      method: "POST",
      headers: await hubspotHeaders(),
      body: JSON.stringify({
        filterGroups: [
          {
            filters: [
              {
                propertyName: "email",
                operator: "EQ",
                value: email.trim().toLowerCase(),
              },
            ],
          },
        ],
        properties: ["email", "firstname", "lastname"],
        limit: 1,
      }),
    });

    if (!res.ok) {
      console.error("HubSpot contact search failed:", res.status, await res.text());
      return null;
    }

    const data = await res.json();
    return data.results?.[0]?.id ?? null;
  } catch (err) {
    console.error("HubSpot contact search error:", err);
    return null;
  }
}

/**
 * Extract a clean email address from a "Name <email>" string.
 */
function extractEmail(fromOrTo: string): string {
  const match = fromOrTo.match(/<([^>]+)>/);
  return (match ? match[1] : fromOrTo).trim().toLowerCase();
}

/**
 * Log a sent email to HubSpot as an email engagement.
 */
export async function logEmailToHubSpot({
  to,
  from,
  subject,
  body,
  direction = "EMAIL",
}: {
  to: string;
  from: string;
  subject: string;
  body: string;
  direction?: "EMAIL" | "INCOMING_EMAIL";
}): Promise<{ success: boolean; emailId?: string; contactId?: string; error?: string }> {
  try {
    if (!(await isHubSpotConfigured())) {
      return { success: false, error: "HubSpot not configured" };
    }

    const toEmail = extractEmail(to);
    const fromEmail = extractEmail(from);

    // Create the email engagement
    const emailRes = await fetch(`${HUBSPOT_API}/crm/v3/objects/emails`, {
      method: "POST",
      headers: await hubspotHeaders(),
      body: JSON.stringify({
        properties: {
          hs_timestamp: new Date().toISOString(),
          hs_email_direction: direction,
          hs_email_subject: subject,
          hs_email_text: body.substring(0, 65535), // HubSpot limit
          hs_email_status: "SENT",
          hs_email_to_email: toEmail,
          hs_email_from_email: fromEmail,
        },
      }),
    });

    if (!emailRes.ok) {
      const errText = await emailRes.text();
      console.error("HubSpot email creation failed:", emailRes.status, errText);
      return { success: false, error: `HubSpot API error: ${emailRes.status}` };
    }

    const emailData = await emailRes.json();
    const emailId = emailData.id;

    // Try to associate with the recipient's contact record
    const contactId = await findContactByEmail(toEmail);

    if (contactId) {
      try {
        await fetch(
          `${HUBSPOT_API}/crm/v4/objects/emails/${emailId}/associations/contacts/${contactId}`,
          {
            method: "PUT",
            headers: await hubspotHeaders(),
            body: JSON.stringify([
              {
                associationCategory: "HUBSPOT_DEFINED",
                associationTypeId: 198, // Email -> Contact
              },
            ]),
          }
        );
      } catch (assocErr) {
        console.error("HubSpot association failed (email still logged):", assocErr);
      }
    }

    console.log(
      `[HubSpot] Email logged: ${emailId}` +
        (contactId ? ` → associated with contact ${contactId}` : " (no matching contact)")
    );

    return { success: true, emailId, contactId: contactId ?? undefined };
  } catch (err) {
    console.error("HubSpot logging error:", err);
    return {
      success: false,
      error: err instanceof Error ? err.message : "Unknown error",
    };
  }
}

/* ─── Sales Extension: Contact Profile ─────────────── */

async function getPortalId(): Promise<string> {
  const id = await getSetting("hubspot_portal_id", "");
  return id || process.env.HUBSPOT_PORTAL_ID || "";
}

async function hubspotContactUrl(contactId: string): Promise<string> {
  const portalId = await getPortalId();
  return portalId
    ? `https://app.hubspot.com/contacts/${portalId}/contact/${contactId}`
    : `https://app.hubspot.com/contacts`;
}

async function hubspotDealUrl(dealId: string): Promise<string> {
  const portalId = await getPortalId();
  return portalId
    ? `https://app.hubspot.com/contacts/${portalId}/deal/${dealId}`
    : `https://app.hubspot.com/contacts`;
}

/**
 * Get full contact details by email — the "Sales Extension" view.
 */
export async function getContactDetails(email: string): Promise<HubSpotContact | null> {
  try {
    const res = await fetch(`${HUBSPOT_API}/crm/v3/objects/contacts/search`, {
      method: "POST",
      headers: await hubspotHeaders(),
      body: JSON.stringify({
        filterGroups: [
          {
            filters: [
              { propertyName: "email", operator: "EQ", value: email.trim().toLowerCase() },
            ],
          },
        ],
        properties: [
          "email", "firstname", "lastname", "company", "jobtitle",
          "phone", "lifecyclestage", "notes_last_contacted", "createdate",
          "hs_object_id",
        ],
        limit: 1,
      }),
    });

    if (!res.ok) return null;

    const data = await res.json();
    const c = data.results?.[0];
    if (!c) return null;

    const p = c.properties;
    return {
      id: c.id,
      email: p.email ?? email,
      firstName: p.firstname ?? "",
      lastName: p.lastname ?? "",
      company: p.company ?? "",
      jobTitle: p.jobtitle ?? "",
      phone: p.phone ?? "",
      lifecycleStage: p.lifecyclestage ?? "subscriber",
      lastContactedAt: p.notes_last_contacted ?? null,
      createDate: p.createdate ?? "",
      hubspotUrl: await hubspotContactUrl(c.id),
    };
  } catch (err) {
    console.error("HubSpot getContactDetails error:", err);
    return null;
  }
}

/**
 * Get deals associated with a contact.
 */
export async function getContactDeals(contactId: string): Promise<HubSpotDeal[]> {
  try {
    // Get associated deal IDs
    const assocRes = await fetch(
      `${HUBSPOT_API}/crm/v4/objects/contacts/${contactId}/associations/deals`,
      { headers: await hubspotHeaders() }
    );

    if (!assocRes.ok) return [];

    const assocData = await assocRes.json();
    const dealIds: string[] = (assocData.results ?? []).map((r: { toObjectId: number }) => String(r.toObjectId));

    if (dealIds.length === 0) return [];

    // Batch-read deal details
    const dealRes = await fetch(`${HUBSPOT_API}/crm/v3/objects/deals/batch/read`, {
      method: "POST",
      headers: await hubspotHeaders(),
      body: JSON.stringify({
        inputs: dealIds.map((id) => ({ id })),
        properties: ["dealname", "dealstage", "amount", "closedate", "pipeline"],
      }),
    });

    if (!dealRes.ok) return [];

    const dealData = await dealRes.json();
    return Promise.all(
      (dealData.results ?? []).map(async (d: { id: string; properties: Record<string, string | null> }) => ({
        id: d.id,
        name: d.properties.dealname ?? "Untitled deal",
        stage: d.properties.dealstage ?? "",
        amount: d.properties.amount ? Number(d.properties.amount) : null,
        closeDate: d.properties.closedate ?? null,
        pipeline: d.properties.pipeline ?? "default",
        hubspotUrl: await hubspotDealUrl(d.id),
      }))
    );
  } catch (err) {
    console.error("HubSpot getContactDeals error:", err);
    return [];
  }
}

/**
 * Get recent activity (emails, notes, calls) for a contact.
 */
export async function getRecentActivity(contactId: string): Promise<HubSpotActivity[]> {
  const activities: HubSpotActivity[] = [];

  // Fetch recent emails associated with this contact
  try {
    const assocRes = await fetch(
      `${HUBSPOT_API}/crm/v4/objects/contacts/${contactId}/associations/emails`,
      { headers: await hubspotHeaders() }
    );

    if (assocRes.ok) {
      const assocData = await assocRes.json();
      const emailIds: string[] = (assocData.results ?? [])
        .map((r: { toObjectId: number }) => String(r.toObjectId))
        .slice(0, 5);

      if (emailIds.length > 0) {
        const emailRes = await fetch(`${HUBSPOT_API}/crm/v3/objects/emails/batch/read`, {
          method: "POST",
          headers: await hubspotHeaders(),
          body: JSON.stringify({
            inputs: emailIds.map((id) => ({ id })),
            properties: ["hs_email_subject", "hs_email_text", "hs_timestamp", "hs_email_direction"],
          }),
        });

        if (emailRes.ok) {
          const emailData = await emailRes.json();
          for (const e of emailData.results ?? []) {
            activities.push({
              id: e.id,
              type: "email",
              subject: e.properties.hs_email_subject ?? "(no subject)",
              body: (e.properties.hs_email_text ?? "").substring(0, 200),
              timestamp: e.properties.hs_timestamp ?? "",
            });
          }
        }
      }
    }
  } catch (err) {
    console.error("HubSpot activity fetch error:", err);
  }

  // Sort by timestamp descending
  activities.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  return activities.slice(0, 10);
}

/**
 * Get the full Sales Extension profile for an email address.
 */
export async function getContactProfile(email: string): Promise<HubSpotContactProfile> {
  if (!(await isHubSpotConfigured())) {
    return { contact: null, deals: [], recentActivity: [], found: false };
  }

  const contact = await getContactDetails(email);

  if (!contact) {
    return { contact: null, deals: [], recentActivity: [], found: false };
  }

  // Fetch deals and activity in parallel
  const [deals, recentActivity] = await Promise.all([
    getContactDeals(contact.id),
    getRecentActivity(contact.id),
  ]);

  return { contact, deals, recentActivity, found: true };
}

/**
 * Create a new contact in HubSpot.
 */
export async function createHubSpotContact({
  email,
  firstName,
  lastName,
  company,
}: {
  email: string;
  firstName?: string;
  lastName?: string;
  company?: string;
}): Promise<{ success: boolean; contactId?: string; error?: string }> {
  try {
    const properties: Record<string, string> = {
      email: email.trim().toLowerCase(),
    };
    if (firstName) properties.firstname = firstName;
    if (lastName) properties.lastname = lastName;
    if (company) properties.company = company;

    const res = await fetch(`${HUBSPOT_API}/crm/v3/objects/contacts`, {
      method: "POST",
      headers: await hubspotHeaders(),
      body: JSON.stringify({ properties }),
    });

    if (!res.ok) {
      const errText = await res.text();
      return { success: false, error: `HubSpot error: ${res.status} - ${errText.substring(0, 200)}` };
    }

    const data = await res.json();
    return { success: true, contactId: data.id };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : "Failed to create contact" };
  }
}
