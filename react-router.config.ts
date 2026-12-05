import "dotenv/config";
import type { Config } from "@react-router/dev/config";
import { allowedActionHosts } from "./app/lib/application-origin.mjs";

export default { ssr: true, allowedActionOrigins: allowedActionHosts() } satisfies Config;
