import { LocalKeyWrapper, type KeyWrapper } from "./index.ts";
import { KmsKeyWrapper } from "./kms.ts";

/** The environment variables that decide which KeyWrapper a service uses. */
export interface KeyWrapperEnv {
  INKWISE_ENV?: string;
  KMS_KEY_NAME?: string;
  LOCAL_KEK_BASE64?: string;
}

const DEPLOYED = new Set(["staging", "production"]);
const LOCAL_ONLY = "LocalKeyWrapper is for local development only";

/** Throws when a deployed environment would use the local wrapper (Requirement 7.7). */
export function assertKeyWrapperAllowed(inkwiseEnv: string | undefined, wrapper: KeyWrapper): void {
  if (DEPLOYED.has(inkwiseEnv ?? "") && wrapper instanceof LocalKeyWrapper) throw new Error(LOCAL_ONLY);
}

/**
 * Cloud KMS whenever `KMS_KEY_NAME` is set; otherwise the local wrapper, which staging and
 * production refuse at startup. Call once at service start so a bad config stops the service.
 */
export function selectKeyWrapper(env: KeyWrapperEnv): KeyWrapper {
  if (env.KMS_KEY_NAME) return new KmsKeyWrapper(env.KMS_KEY_NAME);
  if (DEPLOYED.has(env.INKWISE_ENV ?? "")) throw new Error(LOCAL_ONLY);
  if (!env.LOCAL_KEK_BASE64)
    throw new Error("Set KMS_KEY_NAME or LOCAL_KEK_BASE64 to choose how data keys are wrapped");
  const wrapper = new LocalKeyWrapper(Buffer.from(env.LOCAL_KEK_BASE64, "base64"));
  assertKeyWrapperAllowed(env.INKWISE_ENV, wrapper);
  return wrapper;
}
