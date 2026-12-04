# We All Have So Much in Common

## Saving tickets on the published Vercel site

New tickets must be saved on the server or Community will only show them in the browser that created them.

**Easiest: GitHub token**

1. GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained token**
2. Resource owner: your account · Repository: this repo only · Permissions: **Contents = Read and write**
3. In Vercel → **Settings → Environment Variables**, add:
   - `GITHUB_TOKEN` = that token
4. Redeploy the site.

Vercel already knows the repo name from the Git integration, so ticket saves update `media-data/tickets.json` and Community keeps them.

**Optional:** a Vercel Blob store (`BLOB_READ_WRITE_TOKEN`) also works for ticket storage.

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
