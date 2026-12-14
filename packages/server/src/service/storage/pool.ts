import { createPool, Pool, Options } from "generic-pool";
import { Db } from "./db";
import { storage } from "./instance";

export interface DbPoolOptions {
  max: number;
  /** names the pool in the log line printed when a caller has to queue for it */
  name?: string;
  acquireTimeoutMillis?: number;
  idleTimeoutMillis?: number;
}

/** Pool sizing from the environment, shared by the request and session pools. */
export const poolOptions: DbPoolOptions = {
  max: parseInt(process.env.DB_POOL_CONNECTIONS || "10") || 10,
  acquireTimeoutMillis: 10000,
  idleTimeoutMillis: 30000,
};

export default class DbPool {
  options: DbPoolOptions;
  pool: Pool<Db>;

  constructor(options: DbPoolOptions) {
    this.options = options;
    const factory = {
      create: this.create.bind(this),
      destroy: this.destroy.bind(this),
      validate: this.validate.bind(this),
    };

    const opts: Options = {
      max: options.max,
      min: 0,
      acquireTimeoutMillis: options.acquireTimeoutMillis || 10000,
      idleTimeoutMillis: options.idleTimeoutMillis || 30000,
      autostart: true,
      evictionRunIntervalMillis: 1000,
      numTestsPerEvictionRun: 3,
      testOnBorrow: true,
      // testOnReturn would re-ping a conn we just used successfully -
      // a wasted round-trip per request. testOnBorrow keeps the
      // stale-conn-in-pool safety net.
      testOnReturn: false,
    };

    this.pool = createPool<Db>(factory, opts);
  }

  async acquire(): Promise<Db> {
    const p = this.pool;
    // no idle connection and no room to open one: this caller queues until a
    // borrowed connection comes back
    if (p.available > 0 || p.spareResourceCapacity > 0) {
      return p.acquire();
    }
    const start = Date.now();
    const db = await p.acquire();
    console.warn(
      `[${new Date().toUTCString()}] DB pool full: ${this.options.name || "request"} pool waited ${Date.now() - start}ms max=${this.options.max} pending=${p.pending}`
    );
    return db;
  }

  async release(instance: Db): Promise<void> {
    await this.pool.release(instance);
  }

  async end(): Promise<void> {
    await this.pool.drain();
    await this.pool.clear();
  }

  async create(): Promise<Db> {
    const instance = new Db();
    await instance.initDb();
    return instance;
  }

  async destroy(instance: Db): Promise<void> {
    return instance.close();
  }

  async validate(instance: Db): Promise<boolean> {
    // the driver's open flag can lag behind reality when the server has closed
    // the socket; a cheap round-trip is the only way to confirm the conn is
    // actually usable before handing it out
    if (!storage.isOpen(instance.connection)) {
      return false;
    }
    try {
      await storage.ping(instance.connection);
      return true;
    } catch {
      return false;
    }
  }
}
