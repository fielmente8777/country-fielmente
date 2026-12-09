import { NextResponse } from "next/server";
import { looksRandomMessage, MIN_FILL_MS, nameError, phoneError } from "@/lib/leadGuard";

// Bot filters (same rules as fielmente.com /api/lead):
//   honeypot filled, form sent in under 3 s, random-letter message -> dropped with a fake "ok"
//   random-letter name, impossible +91 number                      -> refused
//   same phone within 10 min, more than 5 leads per IP in 10 min   -> dropped (kept in memory, capped)
//   Cloudflare Turnstile, when NEXT_PUBLIC_TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY are both set
const WINDOW_MS = 10 * 60 * 1000;
const MAX_PER_IP = 5;
const MAX_TRACKED = 5000;
const recentPhones = new Map<string, number>();
const recentByIp = new Map<string, number[]>();

function prune(now: number) {
  recentPhones.forEach((t, k) => {
    if (now - t > WINDOW_MS) recentPhones.delete(k);
  });
  recentByIp.forEach((ts, k) => {
    const keep = ts.filter((t) => now - t <= WINDOW_MS);
    if (keep.length) recentByIp.set(k, keep);
    else recentByIp.delete(k);
  });
  while (recentPhones.size > MAX_TRACKED) recentPhones.delete(recentPhones.keys().next().value as string);
  while (recentByIp.size > MAX_TRACKED) recentByIp.delete(recentByIp.keys().next().value as string);
}

async function turnstilePasses(token: string, ip: string): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret || !process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY) return true;
  if (!token) return false;
  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body: new URLSearchParams({ secret, response: token, remoteip: ip }),
      signal: AbortSignal.timeout(5000),
    });
    return Boolean(((await res.json()) as { success?: boolean }).success);
  } catch (e) {
    console.error("turnstile check failed", e);
    return true; // Cloudflare unreachable: keep the lead.
  }
}

// Leads go to the same Eazotel CRM endpoint the fielmente.com forms use, so they
// appear in the existing leads dashboard. Override with ENQUIRY_ENDPOINT if needed.
const ENDPOINT = process.env.ENQUIRY_ENDPOINT || "https://nexon.eazotel.com/eazotel/addcontacts";
const DOMAIN = process.env.ENQUIRY_DOMAIN || "fielmente";

const MAX = 2000;
const clean = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, MAX) : "");

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  // Bots fill the hidden field; pretend success so they don't retry.
  if (clean(body.company_website)) return NextResponse.json({ ok: true });
  // Forms sent within 3 seconds of appearing (or with no timing at all) are bots.
  if (typeof body.elapsedMs !== "number" || body.elapsedMs < MIN_FILL_MS) return NextResponse.json({ ok: true });
  if (looksRandomMessage(clean(body.message))) return NextResponse.json({ ok: true });

  const name = clean(body.name);
  const email = clean(body.email);
  const phone = clean(body.phone).replace(/[^\d\s-]/g, "");
  const dialCode = clean(body.dialCode).replace(/[^\d+]/g, "");
  const country = clean(body.country);
  const property = clean(body.property);
  const message = clean(body.message);
  const sourceUrl = clean(body.sourceUrl) || `https://${req.headers.get("host") || ""}/`;

  if (!name || (!(body.formPurpose === "audit" && !email) && !/^\S+@\S+\.\S+$/.test(email)) || phone.replace(/\D/g, "").length < 6) {
    return NextResponse.json({ error: "Name, a valid email and a phone number are required" }, { status: 422 });
  }

  const problem = nameError(name) || (dialCode === "+91" ? phoneError(dialCode, phone) : null);
  if (problem) return NextResponse.json({ error: problem }, { status: 422 });

  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "unknown";
  const now = Date.now();
  prune(now);
  const fullPhone = `${dialCode}${phone.replace(/\D/g, "")}`;
  if (recentPhones.has(fullPhone)) return NextResponse.json({ ok: true });
  const ipTimes = recentByIp.get(ip) ?? [];
  if (ipTimes.length >= MAX_PER_IP) return NextResponse.json({ ok: true });
  if (!(await turnstilePasses(clean(body.turnstileToken), ip))) {
    return NextResponse.json({ error: "Please complete the security check and try again." }, { status: 422 });
  }
  recentPhones.set(fullPhone, now);
  recentByIp.set(ip, [...ipTimes, now]);

  const description = [
    `Country page: ${country}`,
    property && `Property: ${property}`,
    message && `Message: ${message}`,
  ]
    .filter(Boolean)
    .join("\n");

  try {
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        Domain: DOMAIN,
        email,
        Name: name,
        Contact: `${dialCode}${phone.replace(/\s|-/g, "")}`,
        Description: description,
        created_from: "webform",
        source_url: sourceUrl,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { Status?: unknown };
    if (!res.ok || !data.Status) {
      console.error("Lead endpoint rejected enquiry", res.status, data);
      recentPhones.delete(fullPhone);
      return NextResponse.json({ error: "Delivery failed" }, { status: 502 });
    }
  } catch (err) {
    console.error("Lead endpoint unreachable", err);
    recentPhones.delete(fullPhone);
    return NextResponse.json({ error: "Delivery failed" }, { status: 502 });
  }

  return NextResponse.json({ ok: true });
}