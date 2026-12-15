import { Response, Request, NextFunction } from "express";

const threshold = 200; // 200 ms

// Slow query logging is on unless LOG_SLOW_QUERIES explicitly disables it; an
// unset variable leaves it enabled.
const enabled = !["0", "false", "no", "off"].includes(
  (process.env.LOG_SLOW_QUERIES || "").trim().toLowerCase()
);

// requests being served right now, this one included; a slow request that
// started among many others points to contention, not to its own cost
let inFlight = 0;

/**
 * The slow-log line of a request. A request that never reached a route (it
 * waited in a middleware) is logged by its path. Only the names of the query
 * parameters are logged: their values hold what researchers type into search.
 */
export function slowLogLine(
  req: Request,
  elapsed: number,
  status: number | "aborted",
  inFlightAtStart: number
): string {
  const path = req.route?.path
    ? req.baseUrl + req.route.path
    : req.originalUrl.split("?")[0];
  const params = Object.keys(req.query || {});
  return `[${new Date().toUTCString()}] Slow query(${elapsed}ms): ${req.method} ${path}${
    params.length ? ` ?${params.join(",")}` : ""
  } status=${status} inFlight=${inFlightAtStart}`;
}

export default function profilerMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (!enabled) {
    next();
    return;
  }

  const start = Date.now();
  const inFlightAtStart = ++inFlight;
  // "close" fires both for a finished response and for one the client gave up
  // on, so cancelled requests are logged too
  res.once("close", () => {
    inFlight--;
    const elapsed = Date.now() - start;
    if (elapsed > threshold) {
      console.log(
        slowLogLine(
          req,
          elapsed,
          res.writableFinished ? res.statusCode : "aborted",
          inFlightAtStart
        )
      );
    }
  });

  next();
}
