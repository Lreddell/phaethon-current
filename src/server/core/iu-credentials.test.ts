import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { HostOp } from "#shared/host.ts";
import { tempHome } from "../../../tests/harness.ts";
import { setHost, type Host } from "../host.ts";
import { resetMemoryKeychain } from "./secrets.ts";
import { ensureVault } from "./vault.ts";
import {
  clearIuCredentials,
  getIuCredentialsSecret,
  getIuCredentialsStatus,
  isDuoHost,
  isIuLoginHost,
  saveIuCredentials,
  setIuCredentialsAutoFill,
  tryAutofillIuWindow,
} from "./iu-credentials.ts";

const env = tempHome();
afterAll(() => env.cleanup());
beforeAll(() => ensureVault());
beforeEach(() => resetMemoryKeychain());

describe("iu-credentials", () => {
  it("stores credentials in keychain and never exposes the password in status", () => {
    expect(getIuCredentialsStatus()).toEqual({ saved: false, username: null, autoFill: true, updatedAt: null });

    const status = saveIuCredentials({ username: "jvicari", password: "super-secret-password" });
    expect(status.saved).toBe(true);
    expect(status.username).toBe("jvicari");
    expect(status.autoFill).toBe(true);
    expect("password" in status).toBe(false);

    const secret = getIuCredentialsSecret();
    expect(secret?.username).toBe("jvicari");
    expect(secret?.password).toBe("super-secret-password");

    // Updating autoFill or username without password preserves the saved password.
    const toggled = setIuCredentialsAutoFill(false);
    expect(toggled.autoFill).toBe(false);
    expect(getIuCredentialsSecret()?.password).toBe("super-secret-password");

    const renamed = saveIuCredentials({ username: "jvicari2" });
    expect(renamed.username).toBe("jvicari2");
    expect(getIuCredentialsSecret()?.password).toBe("super-secret-password");

    const cleared = clearIuCredentials();
    expect(cleared.saved).toBe(false);
    expect(getIuCredentialsSecret()).toBeNull();
  });

  it("refuses blank username or password on first save", () => {
    expect(() => saveIuCredentials({ username: "   ", password: "pw" })).toThrow(/IU username/);
    expect(() => saveIuCredentials({ username: "jvicari" })).toThrow(/IU password/);
  });

  it("only autofills on allowlisted IU Login hosts and at most once per window", async () => {
    saveIuCredentials({ username: "jvicari", password: "pw", autoFill: true });
    const calls: HostOp[] = [];
    const fakeHost: Host = {
      available: true,
      call: async <T>(op: HostOp) => {
        calls.push(op);
        return { filled: true, submitted: true } as T;
      },
      on: () => () => {},
    };
    setHost(fakeHost);

    const state = { attempted: false };
    // Untrusted host must never receive credentials.
    const blocked = await tryAutofillIuWindow(1, "https://evil.example.com/login", state);
    expect(blocked).toEqual({ filled: false, submitted: false });
    expect(calls).toHaveLength(0);
    expect(state.attempted).toBe(false);

    // Allowlisted IU IdP host receives one fill.
    const ok = await tryAutofillIuWindow(1, "https://idp.login.iu.edu/idp/profile/SAML2/Redirect/SSO", state);
    expect(ok).toEqual({ filled: true, submitted: true });
    expect(calls).toHaveLength(1);
    expect(state.attempted).toBe(true);

    // Second automatic attempt in same window is blocked to prevent wrong-password lockouts.
    const second = await tryAutofillIuWindow(1, "https://idp.login.iu.edu/idp/profile/SAML2/Redirect/SSO", state);
    expect(second).toEqual({ filled: false, submitted: false });
    expect(calls).toHaveLength(1);

    // Explicit force (user clicked "Use saved IU login") is allowed once requested.
    const forced = await tryAutofillIuWindow(1, "https://idp.login.iu.edu/idp/profile/SAML2/Redirect/SSO", state, { force: true });
    expect(forced).toEqual({ filled: true, submitted: true });
    expect(calls).toHaveLength(2);
  });

  it("identifies IU login and Duo hosts accurately", () => {
    expect(isIuLoginHost("idp.login.iu.edu")).toBe(true);
    expect(isIuLoginHost("cas.iu.edu")).toBe(true);
    expect(isIuLoginHost("idp.login.iu.edu.evil.com")).toBe(false);
    expect(isDuoHost("api-1234abcd.duosecurity.com")).toBe(true);
    expect(isDuoHost("iu.instructure.com")).toBe(false);
  });
});
