# We All Have So Much in Common

## Saving designs and voice memos on the published site

Edits are kept in this browser (design, texts, voice memos) after you close the tab.

To also save them on the server (so phones / other computers can load the same edits):

1. In the Vercel project → **Storage** → create a **Blob** store and connect it to the project.
2. Confirm `BLOB_READ_WRITE_TOKEN` appears under **Settings → Environment Variables**.
3. Redeploy the site.

## Email on the published Vercel site

Ticket emails are sent by the website itself (not your personal Mail app) through [Resend](https://resend.com).

1. Create a free Resend account and API key.
2. In the Vercel project → **Settings → Environment Variables**, add:
   - `RESEND_API_KEY` = your Resend key
   - `EMAIL_FROM` = `We All Have So Much in Common <onboarding@resend.dev>`  
     (or your verified domain address once you add one in Resend)
3. Redeploy the site.

With only `onboarding@resend.dev`, Resend may only deliver to the email on your Resend account until you verify a custom domain. After you verify a domain, set `EMAIL_FROM` to something like `Tickets <tickets@yourdomain.com>` so anyone can receive ticket JPEGs.
