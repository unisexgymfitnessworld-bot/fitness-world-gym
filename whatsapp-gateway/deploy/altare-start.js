import { chmodSync } from "node:fs";

const settingsFile = new URL("./.fitness-world-gateway.env", import.meta.url);
process.umask(0o077);
chmodSync(settingsFile, 0o600);
process.loadEnvFile(settingsFile);

process.env.PORT = process.env.SERVER_PORT || process.env.PORT || "8000";
await import("./index.js");
