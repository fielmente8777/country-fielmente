"use client";

import Script from "next/script";
import { useEffect } from "react";

/* Same Tag Manager container as lp.fielmente.com and fielmente.com, so Google Ads
   counts form leads, WhatsApp clicks and call clicks from these sites too. */
export const GTM_ID = "GTM-WQ5LPRNM";

type DataLayerWindow = typeof window & { dataLayer?: Record<string, unknown>[] };

export function pushEvent(event: Record<string, unknown>) {
  const target = window as DataLayerWindow;
  target.dataLayer = target.dataLayer || [];
  target.dataLayer.push(event);
}

/* Push an event and wait (up to timeoutMs) for Tag Manager to send its tags, so a
   redirect straight after a lead does not cut the conversion tag off. */
export function pushEventThen(event: Record<string, unknown>, next: () => void, timeoutMs = 1200) {
  let done = false;
  const go = () => { if (!done) { done = true; next(); } };
  pushEvent({ ...event, eventCallback: go, eventTimeout: timeoutMs });
  setTimeout(go, timeoutMs + 200);
}

export default function Tracking() {
  useEffect(() => {
    // Click events with the same names lp.fielmente.com sends.
    const onClick = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest?.("a");
      if (!link) return;
      const href = link.getAttribute("href") || "";
      if (href.startsWith("tel:")) pushEvent({ event: "click_call" });
      else if (href.includes("wa.me") || href.includes("api.whatsapp.com")) pushEvent({ event: "click_whatsapp" });
      else if (href.startsWith("#")) pushEvent({ event: "cta_click", cta_text: (link.textContent || "").trim().slice(0, 40) });
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  return (
    <>
      <Script
        id="google-tag-manager"
        strategy="afterInteractive"
        dangerouslySetInnerHTML={{
          __html: `(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer','${GTM_ID}');`,
        }}
      />
      <noscript>
        <iframe src={`https://www.googletagmanager.com/ns.html?id=${GTM_ID}`} height="0" width="0" style={{ display: "none", visibility: "hidden" }} />
      </noscript>
    </>
  );
}
