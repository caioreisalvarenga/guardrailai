import { Redis } from "ioredis";
import { config } from "./config.js";

export interface RedisLike {
  get(key: string): Promise<string | null>;
  set(...args: any[]): Promise<any>;
  incr(key: string): Promise<number>;
  del(...keys: string[]): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  pttl(key: string): Promise<number>;
  eval(script: string, numkeys: number, ...args: (string | number)[]): Promise<any>;
  ping(): Promise<string>;
  on(event: string, listener: (...args: any[]) => void): void;
  quit(): Promise<any>;
}

let client: RedisLike | null = null;
let redisHealthy = true;

export function getRedis(): RedisLike {
  if (client) return client;
  const instance = new Redis(config.redisUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
  });
  instance.on("error", (err: Error) => {
    redisHealthy = false;
    console.error("[redis] error", err.message);
  });
  instance.on("connect", () => {
    redisHealthy = true;
    console.log("[redis] connected");
  });
  instance.on("end", () => {
    redisHealthy = false;
  });
  instance.connect().catch((err: Error) => {
    redisHealthy = false;
    console.error("[redis] initial connect failed", err.message);
  });
  client = instance as unknown as RedisLike;
  return client;
}

export function isRedisHealthy(): boolean {
  return redisHealthy;
}

export function setRedisHealthy(value: boolean): void {
  redisHealthy = value;
}

export async function closeRedis(): Promise<void> {
  if (client) {
    await client.quit();
    client = null;
  }
}
