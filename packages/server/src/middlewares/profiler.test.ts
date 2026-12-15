import http from "http";
import { AddressInfo } from "net";
import express from "express";
import profilerMiddleware from "./profiler";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("profilerMiddleware", () => {
  let server: http.Server;
  let base: string;
  let logged: string[];

  beforeAll(async () => {
    const app = express();
    app.use(profilerMiddleware);
    const router = express.Router();
    router.get("/:id/slow", async (req, res) => {
      await sleep(Number(req.query.ms));
      if (!res.destroyed) {
        res.json({});
      }
    });
    app.use("/api/v1/entities", router);
    server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => new Promise((resolve) => server.close(resolve)));

  beforeEach(() => {
    logged = [];
    jest.spyOn(console, "log").mockImplementation((line) => logged.push(line));
  });

  afterEach(() => jest.restoreAllMocks());

  test("logs method, route, query parameter names, status and requests in flight", async () => {
    await Promise.all([
      fetch(`${base}/api/v1/entities/e1/slow?ms=250&labelOrId=secret`),
      fetch(`${base}/api/v1/entities/e2/slow?ms=10`),
    ]);
    await sleep(20);

    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(
      /Slow query\(\d+ms\): GET \/api\/v1\/entities\/:id\/slow \?ms,labelOrId status=200 inFlight=[12]$/
    );
    expect(logged[0]).not.toContain("secret");
  });

  test("logs a request the client gave up on", async () => {
    await fetch(`${base}/api/v1/entities/e1/slow?ms=1000`, {
      signal: AbortSignal.timeout(300),
    }).catch(() => undefined);
    await sleep(50);

    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(/GET \/api\/v1\/entities\/:id\/slow \?ms status=aborted inFlight=1$/);
  });
});
