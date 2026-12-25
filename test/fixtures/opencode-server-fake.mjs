import http from "node:http";
import fs from "node:fs";

const args = process.argv.slice(2);
const portIndex = args.indexOf("--port");
const port = portIndex >= 0 ? Number(args[portIndex + 1]) : 0;
const token = "test-secret";
const sessionId = process.env.FAKE_OC_SESSION || "ses_fake_resume";
const missing = process.env.FAKE_OC_MISSING === "1";
const history = process.env.FAKE_OC_HISTORY ?? "HISTORY-TEXT";
const permissions = process.env.FAKE_OC_PERMS
  ? JSON.parse(process.env.FAKE_OC_PERMS)
  : [
      {
        id: "per_hist_1",
        sessionID: sessionId,
        action: "edit",
        resources: ["readme.md"],
        metadata: {
          files: [{ file: "readme.md", patch: "@@ -1 +1 @@\n-a\n+b" }],
        },
      },
    ];
const logFile = process.env.FAKE_OC_LOG || "";

const auth = `Basic ${Buffer.from(`opencode:${token}`).toString("base64")}`;

const log = (method, url, status) => {
  if (!logFile) return;
  fs.appendFileSync(logFile, `${method} ${url} ${status}\n`, "utf8");
};

const json = (res, status, body, method, url) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
  log(method, url, status);
};

const server = http.createServer((req, res) => {
  const method = req.method || "GET";
  const url = req.url || "/";
  const pathname = url.split("?")[0];

  if (req.headers.authorization !== auth) {
    return json(res, 401, { message: "unauthorized" }, method, url);
  }
  if (method === "GET" && pathname === "/api/info") {
    return json(res, 200, { data: { version: "fake-2.5.1" } }, method, url);
  }
  if (method === "GET" && pathname === "/api/event") {
    log(method, url, 200);
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    res.write(`data: ${JSON.stringify({ id: "evt_connected", type: "server.connected", data: {} })}\n\n`);
    setTimeout(() => {
      const firstPermission = permissions[0];
      if (firstPermission) {
        res.write(
          `data: ${JSON.stringify({
            id: "evt_dup_perm",
            type: "permission.asked",
            data: firstPermission,
          })}\n\n`,
        );
      }
      res.write(
        `data: ${JSON.stringify({
          id: "evt_live_perm",
          type: "permission.asked",
          data: {
            id: "per_live_1",
            sessionID: sessionId,
            action: "bash",
            resources: ["echo live"],
          },
        })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({
          id: "evt_live_text",
          type: "session.text.delta",
          data: { sessionID: sessionId, delta: "!LIVE", messageID: "msg_live" },
        })}\n\n`,
      );
    }, 60);
    req.on("close", () => res.end());
    return;
  }
  if (method === "GET" && pathname === `/api/session/${sessionId}`) {
    if (missing) {
      return json(res, 404, { message: "session not found" }, method, url);
    }
    return json(
      res,
      200,
      { data: { id: sessionId, location: { directory: process.cwd() } } },
      method,
      url,
    );
  }
  if (method === "GET" && /^\/api\/session\/[^/]+\/message$/.test(pathname)) {
    return json(
      res,
      200,
      {
        data: [
          { id: "msg_u1", type: "user", time: { created: 1 }, text: "hello" },
          {
            id: "msg_a1",
            type: "assistant",
            time: { created: 2 },
            content: [
              { type: "reasoning", text: "thinking" },
              { type: "text", text: history },
            ],
          },
        ],
        cursor: { previous: null, next: null },
      },
      method,
      url,
    );
  }
  if (method === "GET" && /^\/api\/session\/[^/]+\/permission$/.test(pathname)) {
    return json(res, 200, { data: permissions }, method, url);
  }
  if (method === "POST" && /^\/api\/session\/[^/]+\/permission\/[^/]+\/reply$/.test(pathname)) {
    return json(res, 200, { data: { ok: true } }, method, url);
  }
  return json(res, 404, { message: "not found" }, method, url);
});

server.listen(port, "127.0.0.1", () => {
  console.log(`INFO server listening on http://127.0.0.1:${port}`);
  console.log(`INFO server password ${token}`);
});
