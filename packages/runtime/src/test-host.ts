import * as Context from "effect/Context";
import type { Platform } from "./platform.ts";
import { hostServices } from "./services.ts";
import { RuntimeResources, Resources, resources } from "./scope.ts";

const hosts = new WeakMap<Resources, Platform>();
const fixture = Context.get(Context.empty(), RuntimeResources);

export function testHost() {
  const instance = resources();
  const host = hosts.get(instance);
  if (!host || !instance.active) throw new Error("Core is not running.");
  return host;
}

export function useTestBackend(host: Platform, instance: Resources) {
  hosts.set(instance, host);
  fixture.current = instance;
}

type TestHost = Partial<Omit<Platform, "files" | "secrets" | "google" | "microsoft">> & {
  [K in "files" | "secrets" | "google" | "microsoft"]?: Partial<NonNullable<Platform[K]>>;
};

export function setTestHost(host: TestHost) {
  if (hosts.get(fixture.current) === host && fixture.current.active) return;
  fixture.current.active = false;
  const fixtureHost = host as Platform;
  useTestBackend(fixtureHost, new Resources(hostServices(fixtureHost)));
}

export function resetTestHost() {
  const { current } = fixture;
  current.active = false;
  const host = hosts.get(current);
  if (host) setTestHost(host);
  else fixture.current = new Resources();
}

export function openTestHost(host: Platform) {
  setTestHost(host);
  const started = fixture.current;
  return () => {
    started.active = false;
    if (fixture.current === started) fixture.current = new Resources();
  };
}
