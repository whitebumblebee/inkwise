import { describe, expect, it } from "vitest";
import { LocalKeyWrapper, newDataKey } from "./index.ts";
import { KmsKeyWrapper } from "./kms.ts";
import { assertKeyWrapperAllowed, selectKeyWrapper } from "./select.ts";

const KEY = "projects/p/locations/asia-southeast1/keyRings/inkwise/cryptoKeys/staging-dek-wrap";
const LOCAL_KEK_BASE64 = newDataKey().toString("base64");

describe("selectKeyWrapper", () => {
  it("uses Cloud KMS whenever KMS_KEY_NAME is set", () => {
    for (const INKWISE_ENV of ["local", "staging", "production"]) {
      expect(selectKeyWrapper({ INKWISE_ENV, KMS_KEY_NAME: KEY, LOCAL_KEK_BASE64 })).toBeInstanceOf(KmsKeyWrapper);
    }
  });

  it("uses the local wrapper in local development without KMS_KEY_NAME", () => {
    expect(selectKeyWrapper({ INKWISE_ENV: "local", LOCAL_KEK_BASE64 })).toBeInstanceOf(LocalKeyWrapper);
    expect(selectKeyWrapper({ LOCAL_KEK_BASE64 })).toBeInstanceOf(LocalKeyWrapper);
  });

  it("refuses to start in staging or production with the local wrapper", () => {
    for (const INKWISE_ENV of ["staging", "production"]) {
      expect(() => selectKeyWrapper({ INKWISE_ENV, LOCAL_KEK_BASE64 })).toThrow(
        "LocalKeyWrapper is for local development only",
      );
      expect(() => selectKeyWrapper({ INKWISE_ENV })).toThrow("LocalKeyWrapper is for local development only");
    }
  });

  it("says which variable is missing when neither key is configured locally", () => {
    expect(() => selectKeyWrapper({ INKWISE_ENV: "local" })).toThrow(/KMS_KEY_NAME or LOCAL_KEK_BASE64/);
  });
});

describe("assertKeyWrapperAllowed", () => {
  it("throws for a LocalKeyWrapper in staging or production and allows it locally", () => {
    const local = new LocalKeyWrapper(newDataKey());
    expect(() => assertKeyWrapperAllowed("staging", local)).toThrow("LocalKeyWrapper is for local development only");
    expect(() => assertKeyWrapperAllowed("production", local)).toThrow(
      "LocalKeyWrapper is for local development only",
    );
    expect(() => assertKeyWrapperAllowed("local", local)).not.toThrow();
    expect(() => assertKeyWrapperAllowed("production", new KmsKeyWrapper(KEY))).not.toThrow();
  });
});
