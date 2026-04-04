import { createServer } from "node:http";
import mysql from "mysql2/promise";

const pool = mysql.createPool({
  host: process.env.MYSQL_HOST || "localhost",
  port: Number(process.env.MYSQL_PORT || 3306),
  user: process.env.MYSQL_USER || "root",
  password: process.env.MYSQL_PASSWORD || "root",
  database: process.env.MYSQL_DATABASE || "example_db",
  waitForConnections: true,
  connectionLimit: 5,
});

// Wait for MySQL to be ready
async function waitForMySQL() {
  let retries = 30;
  while (retries > 0) {
    try {
      await pool.query("SELECT 1");
      return;
    } catch {
      retries--;
      if (retries === 0) throw new Error("MySQL did not start in time");
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

// Seed data
async function seed() {
  await pool.query(
    "CREATE TABLE IF NOT EXISTS users (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(255) NOT NULL, email VARCHAR(255) NOT NULL)"
  );

  await pool.query(
    "INSERT IGNORE INTO users (id, name, email) VALUES (1, 'Alice', 'alice@example.com'), (2, 'Bob', 'bob@example.com'), (3, 'Charlie', 'charlie@example.com')"
  );
}

// Request handler
async function handler(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const path = url.pathname;

  try {
    // GET /health
    if (req.method === "GET" && path === "/health") {
      json(res, 200, { status: "ok" });
      return;
    }

    // GET /users
    if (req.method === "GET" && path === "/users") {
      const [rows] = await pool.query("SELECT * FROM users");
      json(res, 200, rows);
      return;
    }

    // POST /users
    if (req.method === "POST" && path === "/users") {
      const body = await readBody(req);
      const { name, email } = JSON.parse(body);
      const [result] = await pool.query(
        "INSERT INTO users (name, email) VALUES (?, ?)",
        [name, email]
      );
      json(res, 201, { id: result.insertId, name, email });
      return;
    }

    // GET /users/:id — uses execute() for prepared statement
    const userMatch = path.match(/^\/users\/(\d+)$/);
    if (req.method === "GET" && userMatch) {
      const [rows] = await pool.execute("SELECT * FROM users WHERE id = ?", [
        Number(userMatch[1]),
      ]);
      if (rows.length === 0) {
        json(res, 404, { error: "User not found" });
      } else {
        json(res, 200, rows[0]);
      }
      return;
    }

    // GET /error — intentional error to demonstrate error spans
    if (req.method === "GET" && path === "/error") {
      await pool.query("SELECT * FROM nonexistent_table_xyz");
      return;
    }

    json(res, 404, { error: "Not found" });
  } catch (err) {
    json(res, 500, { error: err.message });
  }
}

function json(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data, null, 2));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

// Start
const PORT = Number(process.env.PORT || 3000);
const server = createServer(handler);

await waitForMySQL();
console.log("Connected to MySQL");

await seed();
console.log("Database seeded");

server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
  console.log(`\nTry these endpoints:`);
  console.log(`  curl http://localhost:${PORT}/users`);
  console.log(`  curl http://localhost:${PORT}/users/1`);
  console.log(
    `  curl -X POST http://localhost:${PORT}/users -H "Content-Type: application/json" -d '{"name":"Dave","email":"dave@example.com"}'`
  );
  console.log(`  curl http://localhost:${PORT}/error`);
});

// Graceful shutdown
function shutdownServer() {
  console.log("\nShutting down...");
  server.close();
  pool.end();
}

process.on("SIGTERM", shutdownServer);
process.on("SIGINT", shutdownServer);
