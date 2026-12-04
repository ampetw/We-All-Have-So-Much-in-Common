# We All Have So Much in Common

## Email on the published Vercel site

Ticket emails are sent by the website itself (not your personal Mail app) through [Resend](https://resend.com).

1. Create a free Resend account and API key.
2. In the Vercel project → **Settings → Environment Variables**, add:
   - `RESEND_API_KEY` = your Resend key
   - `EMAIL_FROM` = `We All Have So Much in Common <onboarding@resend.dev>`  
     (or your verified domain address once you add one in Resend)
3. Redeploy the site.

With only `onboarding@resend.dev`, Resend may only deliver to the email on your Resend account until you verify a custom domain. After you verify a domain, set `EMAIL_FROM` to something like `Tickets <tickets@yourdomain.com>` so anyone can receive ticket JPEGs.
