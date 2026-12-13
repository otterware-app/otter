import { normalizeSearchText } from "../search-text";
import type { AppModule } from "./types";

export const COMPACT_MODULE_COUNT = 8;

export function moduleTerms({ owner, manifest }: AppModule) {
  return [manifest.description, owner.id, owner.name];
}

export function groupModules(modules: readonly AppModule[]) {
  const builtIn: AppModule[] = [];
  const installed: AppModule[] = [];
  for (const module of modules) {
    if (module.owner.permissions) installed.push(module);
    else builtIn.push(module);
  }
  installed.sort(
    (left, right) =>
      left.manifest.title.localeCompare(right.manifest.title) ||
      left.owner.id.localeCompare(right.owner.id),
  );
  return { builtIn, installed };
}

export function filterModules(modules: readonly AppModule[], query: string) {
  const text = normalizeSearchText(query);
  if (!text) return modules;
  const tokens = text.split(" ");
  return modules.filter((module) => {
    const fields = [module.manifest.title, ...moduleTerms(module)].map(normalizeSearchText);
    return tokens.every((token) => fields.some((field) => field.includes(token)));
  });
}

export function railLayout(modules: readonly AppModule[], mode: AppModule["mode"]) {
  if (modules.length <= COMPACT_MODULE_COUNT) return { buttons: modules, more: [] };
  const buttons = modules.slice(0, COMPACT_MODULE_COUNT - 1);
  const more = modules.slice(buttons.length);
  const active = more.find((module) => module.mode === mode);
  if (active) buttons.push(active);
  return { buttons, more };
}
