import app from "./app";
import { logger } from "./lib/logger";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

if (!process.env["REPL_ID"]) {
  logger.warn(
    "REPL_ID is not set. The OIDC login flow requires REPL_ID as the client_id. " +
    "Authentication will not work until this is set.",
  );
}

if (!process.env["AI_INTEGRATIONS_OPENAI_BASE_URL"]) {
  logger.warn(
    "AI_INTEGRATIONS_OPENAI_BASE_URL is not set. Agent runs will attempt to reach api.openai.com " +
    "and will fail unless a real OpenAI API key is also provided. " +
    "In Replit: add the OpenAI AI Integration to this project.",
  );
}

if (!process.env["AI_INTEGRATIONS_OPENAI_API_KEY"]) {
  logger.warn(
    "AI_INTEGRATIONS_OPENAI_API_KEY is not set. Agent runs will use the 'placeholder' key and " +
    "will fail with HTTP 401. In Replit: add the OpenAI AI Integration to this project.",
  );
}

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
});
