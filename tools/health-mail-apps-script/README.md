# Independent health alert email

Create a Google Apps Script project with Code.gs. Set HEALTH_MAIL_SECRET in Script Properties to a strong random secret. Deploy as a web app executing as the owner, with access set to anyone. Authorize MailApp with the sending account. Set HEALTH_MAIL_SCRIPT_URL to the deployment's /exec URL and HEALTH_MAIL_SECRET to the same value in the Cloudflare Worker secrets. The endpoint verifies signed requests and rejects expired payloads. Keep the secret private. Google daily email quotas apply. No mail is sent until a confirmed incident occurs. Existing Resend configuration remains an alternative.

## Rotate an exposed mail secret

1. In Apps Script, update the `HEALTH_MAIL_SECRET` Script Property with a new random value and deploy a new web-app version.
2. In the Worker directory, run `npx wrangler secret put HEALTH_MAIL_SCRIPT_URL` and `npx wrangler secret put HEALTH_MAIL_SECRET`, entering the new deployment URL and the same secret at the prompts. Never paste the secret into chat, source files, or shell command arguments.
3. The Worker prefers the signed `HEALTH_MAIL_*` configuration if both it and the legacy `GYMOS_MAIL_*` pair are present. Confirm an incident delivery through the dashboard's recorded status before removing the legacy pair with `npx wrangler secret delete GYMOS_MAIL_SECRET` and `npx wrangler secret delete GYMOS_MAIL_SCRIPT_URL`.
