const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { BankChatDemo } = require("./bankChatDemo");
const { HttpError, readJson, sendError, sendJson } = require("../Routers/common");

const PUBLIC_DIR = path.join(__dirname, "public");
const STATIC_FILES = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/chat.js": { file: "chat.js", type: "text/javascript; charset=utf-8" },
  "/styles.css": { file: "styles.css", type: "text/css; charset=utf-8" },
};

function createChatbotServer({ demo }) {
  return http.createServer(async (request, response) => {
    try {
      const pathname = new URL(request.url, "http://localhost").pathname;
      const staticFile = STATIC_FILES[pathname];
      if (request.method === "GET" && staticFile) {
        response.writeHead(200, {
          "content-type": staticFile.type,
          "cache-control": "no-store",
        });
        response.end(fs.readFileSync(path.join(PUBLIC_DIR, staticFile.file)));
        return;
      }

      if (request.method === "GET" && pathname === "/api/status") {
        sendJson(response, 200, demo.getStatus());
        return;
      }
      if (request.method !== "POST") {
        throw new HttpError(404, "Route not found");
      }

      const body = await readJson(request);
      if (pathname === "/api/login") {
        sendJson(response, 200, await demo.login(body));
      } else if (pathname === "/api/logout") {
        sendJson(response, 200, await demo.logout());
      } else if (pathname === "/api/chat") {
        sendJson(response, 200, await demo.chat(body.message));
      } else if (pathname === "/api/transfer/confirm") {
        sendJson(response, 200, await demo.confirmTransfer(body.confirmationId));
      } else if (pathname === "/api/transfer/cancel") {
        sendJson(response, 200, await demo.cancelTransfer(body.confirmationId));
      } else {
        throw new HttpError(404, "Route not found");
      }
    } catch (error) {
      sendError(response, error);
    }
  });
}

async function main() {
  const demo = new BankChatDemo();
  await demo.connect();
  const server = createChatbotServer({ demo });
  const port = Number(process.env.CHATBOT_PORT || 3030);
  server.listen(port, "127.0.0.1", () => {
    console.log(`Bank chatbot demo listening at http://127.0.0.1:${port}`);
    console.log(`Using local Ollama model: ${demo.model}`);
  });

  const shutdown = () => {
    server.close(() => {
      demo.close().catch((error) => console.error("Failed to close MCP client:", error));
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

if (require.main === module) {
  main().catch((error) => {
    console.error("Failed to start bank chatbot demo:", error);
    process.exitCode = 1;
  });
}

module.exports = { createChatbotServer, main };
