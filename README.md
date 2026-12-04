# We All Have So Much in Common

## Saving designs and voice memos on the published site

Edits are kept in this browser (design, texts, voice memos) after you close the tab.

To also save them on the server (so phones / other computers can load the same edits):

1. In the Vercel project → **Storage** → create a **Blob** store and connect it to the project.
2. Confirm `BLOB_READ_WRITE_TOKEN` appears under **Settings → Environment Variables**.
3. Redeploy the site.

## Email on the published Vercel site

Tickets are emailed by the site from **one fixed Gmail address** to whatever address the visitor enters. No custom domain needed.

1. Use a Gmail account and turn on **2-Step Verification**.
2. Create an [App Password](https://myaccount.google.com/apppasswords) (Google Account → Security → App passwords).
3. In the Vercel project → **Settings → Environment Variables**, add:
   - `SMTP_HOST` = `smtp.gmail.com`
   - `SMTP_PORT` = `587`
   - `SMTP_USER` = your full Gmail address (e.g. `you@gmail.com`)
   - `SMTP_PASS` = the 16-character app password (not your normal Gmail password)
   - `EMAIL_FROM` = `We All Have So Much in Common <you@gmail.com>` (same Gmail)
4. Redeploy the site.

Anyone can then receive a ticket JPEG; it will show as sent from that Gmail.
