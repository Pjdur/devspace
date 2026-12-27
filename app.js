const http = require("http");
const express = require("express");
const path = require("path");
const cookieParser = require("cookie-parser");
const logger = require("morgan");
const { WebSocketServer } = require("ws");
const { getSessionForUpgrade } = require("./lib/terminal");

const app = express();
const PORT = 3000;

const runRouter = require("./routes/run");
const authRouter = require("./routes/auth");
const projectsRouter = require("./routes/projects");
const { initializeAuth, getUser } = require("./lib/auth");
const { cleanupStaleSandboxes } = require("./lib/sandbox");

app.use(logger("dev"));
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());

app.get("/", (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!getUser(req)) {
    return res.sendFile(path.join(__dirname, "views", "login.html"));
  }
  return res.sendFile(path.join(__dirname, "views", "index.html"));
});

app.get("/login", (req, res) => {
  res.set("Cache-Control", "no-store");
  if (getUser(req)) {
    return res.redirect("/");
  }
  return res.sendFile(path.join(__dirname, "views", "login.html"));
});

app.use(express.static(path.join(__dirname, "public")));
app.use(
  "/monaco",
  express.static(path.join(__dirname, "node_modules", "monaco-editor", "min")),
);
app.use(
  "/xterm",
  express.static(path.join(__dirname, "node_modules", "@xterm", "xterm")),
);
app.use(
  "/xterm-fit",
  express.static(path.join(__dirname, "node_modules", "@xterm", "addon-fit")),
);

app.use("/api/auth", authRouter);
app.use("/api/projects", projectsRouter);
app.use("/api/terminal", runRouter);

const server = http.createServer(app);
const terminalSockets = new WebSocketServer({
  noServer: true,
  maxPayload: 1024 * 1024,
  perMessageDeflate: false,
});

server.on("upgrade", (req, socket, head) => {
  const session = getSessionForUpgrade(req);
  if (!session) {
    socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }

  terminalSockets.handleUpgrade(req, socket, head, (webSocket) => {
    session.attach(webSocket);
  });
});

initializeAuth()
  .then(async () => {
    await cleanupStaleSandboxes();
    server.listen(PORT, "127.0.0.1", () => {
      console.log(`Server running on port ${PORT}`);
    });
  })
  .catch((error) => {
    console.error("Could not initialize DevSpace storage:", error);
    process.exitCode = 1;
  });
