import { SqliteDatabase } from "../../server/sqlite-db.mjs";
import { handleChildRoutes } from "../../server/api/routes/child.js";
import { handleParentRoutes } from "../../server/api/routes/parent.js";
import { handleSharedRoutes } from "../../server/api/routes/shared.js";

const DB = new SqliteDatabase(process.argv[2]);
const env = { DB, ENVIRONMENT: "test" };
process.on("message", async ({ path, input, role = "child", childId = "c" }) => {
  const actor = role === "child" ? { role, id: childId, parent_id: "p", displayName: "C" } : { role, id: "p", type: "user" };
  const method = role === "child" ? "POST" : "PATCH";
  const handler = role === "child" ? handleChildRoutes : path.endsWith("/refund") ? handleSharedRoutes : handleParentRoutes;
  try {
    const result = await handler(path, method, new Request("http://localhost/api" + path, { method, body: JSON.stringify(input || {}) }), env, actor);
    process.send({ status: result.status, body: await result.json() });
  } catch (error) {
    process.send(error instanceof Response ? { status: error.status } : { error: String(error.stack || error) });
  } finally { DB.close(); process.disconnect(); }
});
process.send({ ready: true });
