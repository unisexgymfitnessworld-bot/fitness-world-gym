# UptimeRobot monitoring

## Live setup

- Website monitor: `https://fitness-world-gymos.vercel.app/` — UptimeRobot showed the site up after setup.
- Worker monitor: [GymOS Worker health](https://dashboard.uptimerobot.com/monitors/805235139) checks `https://fitness-world-gymos-api.unisexgymfitnessworld.workers.dev/health`. The live UptimeRobot monitor currently reports **Down (401)** because its free-plan check uses HEAD, while the deployed Worker accepts GET only. A HEAD fix is implemented and tested locally but is not deployed yet.
- Interval: **5 minutes** for both monitors.
- Email alerts: the Worker monitor has the account contact attached (`unisexgymfitnessworld@gmail.com`). UptimeRobot displayed **Test notification sent** after the test action. Inbox receipt was not checked.
- Alert recipient: **developer address not attached to UptimeRobot**. The free account's monitor editor shows that adding team email recipients requires a Team or Scale plan.
- Independent developer watchdog: the existing [Apps Script project](https://script.google.com/home/projects/1BLDa3R7lFoGXzx_pv0iCdEXAVMLsu8-n_P1B9LehOWfg6ipuLEMIdp_N/edit) has one `checkGymOsWorkerHealth` time trigger set to every 5 minutes. Its trigger list showed a recent run with 0% error rate. It sends outage and recovery notices to `digimartrix26@gmail.com` after two failed GET checks. `testGymOsDeveloperAlert` completed successfully in Apps Script; recipient inbox receipt has not been independently checked.

## Alert routing limit

The intended developer recipient is `digimartrix26@gmail.com`. UptimeRobot does not send to this address on the current free plan. The independent Apps Script watchdog handles developer Worker alerts. A paid UptimeRobot plan would be needed to attach that developer address directly there.

## Coverage boundary

The website and Worker `/health` endpoint now have separate external checks. These checks do not independently verify Supabase, WhatsApp gateway, SMSGate, or VPS. The Worker checks the VPS gateway and disk every ten minutes and records/emails incidents through the configured mailer. If the Worker fails, its scheduled checks stop, while the independent Worker UptimeRobot monitor can still detect that its `/health` endpoint is unavailable.

The website monitor showed Up, and a direct GET to Worker health returned HTTP 200. A direct HEAD returned HTTP 401, matching UptimeRobot's false Down incident. Deploy the tested HEAD route change in `workers/gymos-api/src/index.js`, confirm HEAD returns HTTP 200, then wait for UptimeRobot's next 5-minute check to show Up before production sign-off.

Worker endpoint:

```text
https://fitness-world-gymos-api.unisexgymfitnessworld.workers.dev/health
```

