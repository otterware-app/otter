import { z } from "zod";
import { attempt, evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DEFAULT_API_URL } from "@otter/contracts/drive";

const profileFields = z.looseObject({
  apiUrl: z.string(),
  accessToken: z.string().nullish(),
  apiKey: z.string().nullish(),
  folderId: z.string().nullish(),
  /** Read compatibility with CLI profiles created before personal drives. */
  organizationId: z.string().nullish(),
});
export type Profile = z.infer<typeof profileFields>;
const profileSchema = z.custom<Profile>((value) => profileFields.safeParse(value).success);

export function mergeProfile(existing: Profile | undefined, update: Partial<Profile>): Profile {
  const profile: Profile = {
    apiUrl: DEFAULT_API_URL,
    ...existing,
    ...update,
  };
  if (
    Object.prototype.hasOwnProperty.call(update, "accessToken") &&
    update.accessToken === undefined
  ) {
    delete profile.accessToken;
  }
  if (Object.prototype.hasOwnProperty.call(update, "apiKey") && update.apiKey === undefined) {
    delete profile.apiKey;
  }
  return profile;
}

const configSchema = z.looseObject({
  activeProfile: z.string(),
  profiles: z.record(z.string(), z.unknown()),
});
type ConfigFile = z.infer<typeof configSchema>;
const storedConfig = z.custom<ConfigFile>((value) => configSchema.safeParse(value).success);

const defaultConfig = (): ConfigFile => ({
  activeProfile: "default",
  profiles: { default: { apiUrl: DEFAULT_API_URL } },
});

export function configPath(): string {
  const root = process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
  return join(root, "otterdrive", "config.json");
}

const readProfiles = (path: string) =>
  attempt(() => readFile(path, "utf8")).pipe(
    Effect.flatMap((text) => evaluate(() => storedConfig.parse(JSON.parse(text)))),
    Effect.catch((error) =>
      "code" in error && error.code === "ENOENT" ? Effect.succeed(null) : Effect.fail(error),
    ),
  );
export const readConfig = Effect.fnUntraced(function* () {
  const current = yield* readProfiles(configPath());
  if (current) return current;
  // Copy legacy profiles once; subsequent logout must not resurrect old tokens.
  const config = yield* readProfiles(
    join(dirname(dirname(configPath())), "otterware", "config.json"),
  );
  if (!config) return defaultConfig();
  for (const [name, value] of Object.entries(config.profiles)) {
    const profile = profileSchema.safeParse(value).data;
    if (profile) config.profiles[name] = { ...profile, apiUrl: migrateApiUrl(profile.apiUrl) };
  }
  yield* writeConfig(config);
  return config;
});

function migrateApiUrl(url: string): string {
  return /^https:\/\/(?:app|drive)\.otterware\.dev\/?$/.test(url) ? DEFAULT_API_URL : url;
}

const writeConfig = Effect.fnUntraced(function* (
  config: ConfigFile,
): Effect.fn.Return<void, Error> {
  const path = configPath();
  const temporary = `${path}.${process.pid}.tmp`;
  yield* attempt(() => mkdir(dirname(path), { recursive: true, mode: 0o700 }));
  yield* attempt(() =>
    writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`, {
      mode: 0o600,
    }),
  );
  yield* attempt(() => rename(temporary, path));
  yield* attempt(() => chmod(path, 0o600));
}, Effect.uninterruptible);

export const getProfile = Effect.fnUntraced(function* (name?: string): Effect.fn.Return<
  {
    name: string;
    profile: Profile;
  },
  Error
> {
  const config = yield* readConfig();
  const profileName =
    name ?? process.env.OTTERDRIVE_PROFILE ?? process.env.OTTERWARE_PROFILE ?? config.activeProfile;
  const stored = yield* evaluate(() =>
    profileSchema.parse(config.profiles[profileName] ?? { apiUrl: DEFAULT_API_URL }),
  );
  const profile: Profile = {
    ...stored,
    apiUrl: migrateApiUrl(process.env.OTTERDRIVE_URL ?? process.env.OTTERWARE_URL ?? stored.apiUrl),
  };
  profile.folderId ??= profile.organizationId;
  const token = process.env.OTTERDRIVE_TOKEN ?? process.env.OTTERWARE_TOKEN;
  if (token) {
    delete profile.apiKey;
    delete profile.accessToken;
    if (token.startsWith("otw_")) profile.apiKey = token;
    else profile.accessToken = token;
  }
  const folder =
    process.env.OTTERDRIVE_FOLDER ??
    process.env.OTTERWARE_FOLDER ??
    process.env.OTTERDRIVE_ORGANIZATION ??
    process.env.OTTERWARE_ORGANIZATION;
  if (folder) {
    profile.folderId = folder;
  }
  return { name: profileName, profile };
});

export const updateProfile = Effect.fnUntraced(function* (
  name: string,
  update: Partial<Profile>,
  makeActive = true,
): Effect.fn.Return<Profile, Error> {
  const config = yield* readConfig();
  const stored = yield* evaluate(() => profileSchema.optional().parse(config.profiles[name]));
  const profile = mergeProfile(stored, update);
  config.profiles[name] = profile;
  if (makeActive) config.activeProfile = name;
  yield* writeConfig(config);
  return profile;
});

export const clearCredentials = Effect.fnUntraced(function* (
  name: string,
): Effect.fn.Return<void, Error> {
  const config = yield* readConfig();
  const profile = yield* evaluate(() => profileSchema.optional().parse(config.profiles[name]));
  if (profile) {
    delete profile.accessToken;
    delete profile.apiKey;
    config.profiles[name] = profile;
    yield* writeConfig(config);
  }
});
