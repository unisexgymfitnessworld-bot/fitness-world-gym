import { app } from "./app.js";
import { env } from "./lib/env.js";
import { logger } from "./lib/logger.js";
import { startExpireStatusJob } from "./jobs/expireStatus.js";

app.listen(env.PORT, () => {
  startExpireStatusJob();
  logger.info({ port: env.PORT }, "Fitness World local API listening; scheduled reminders run in the Cloudflare Worker");
});
