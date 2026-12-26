/*
 * Copyright (c) 2026 Aergic Labs, LLC
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/**
 * Manifest pins: settings that pick an executable, route traffic, or drive a
 * credential policy must not be settable from a workspace, and the
 * restricted list must keep covering the remaining policy settings. Vendor
 * overlays only change display metadata, so the base manifest governs.
 */

import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";

const root = path.join(__dirname, "..", "..");
const pkg = JSON.parse(
  fs.readFileSync(path.join(root, "package.json"), "utf-8"),
) as {
  capabilities?: {
    untrustedWorkspaces?: {
      supported?: string;
      restrictedConfigurations?: string[];
    };
  };
  contributes?: {
    configuration?: { properties?: Record<string, { scope?: string }> };
  };
  __strip?: unknown;
};

const props = pkg.contributes?.configuration?.properties ?? {};

const APPLICATION_SCOPED = [
  "zygos.sshPath",
  "zygos.configFile",
  "zygos.defaultExtensions",
  "zygos.httpProxy",
  "zygos.httpsProxy",
  "zygos.forwardAuthToken",
  "zygos.serverDownload",
];

const RESTRICTED = [
  "zygos.askpass",
  "zygos.askpassCacheTtl",
  "zygos.askpassKeyRotationDays",
  "zygos.fileLog",
  "zygos.sessionKeyRotationDays",
  "zygos.usePersistentSession",
  "zygos.usePersistentConnection",
];

describe("manifest scopes", () => {
  for (const key of APPLICATION_SCOPED) {
    it(`${key} is application scoped`, () => {
      expect(props[key], `${key} missing from the manifest`).toBeDefined();
      expect(props[key].scope).toBe("application");
    });
  }
});

describe("auth file forwarding", () => {
  it("defaults to prompt (per-host consent)", () => {
    const def = (props["zygos.forwardAuthToken"] as { default?: unknown })?.default;
    expect(def).toBe("prompt");
  });
});

describe("workspace trust capability", () => {
  it("declares limited untrusted-workspace support", () => {
    expect(pkg.capabilities?.untrustedWorkspaces?.supported).toBe("limited");
  });

  it("restricts the credential and logging policy settings", () => {
    const restricted =
      pkg.capabilities?.untrustedWorkspaces?.restrictedConfigurations ?? [];
    for (const key of RESTRICTED) {
      expect(restricted, `${key} is not restricted`).toContain(key);
    }
  });

  it("every restricted key exists in the manifest", () => {
    const restricted =
      pkg.capabilities?.untrustedWorkspaces?.restrictedConfigurations ?? [];
    for (const key of restricted) {
      expect(props[key], `${key} is restricted but not declared`).toBeDefined();
    }
  });
});

describe("vendor overlays", () => {
  for (const target of ["kiro", "vscodium"]) {
    const vendorPath = path.join(root, "vendor", target, "package.json");
    if (!fs.existsSync(vendorPath)) continue;
    const vendor = JSON.parse(fs.readFileSync(vendorPath, "utf-8")) as {
      contributes?: {
        configuration?: {
          properties?: Record<string, { scope?: string }>;
        };
      };
    };
    const vendorProps = vendor.contributes?.configuration?.properties ?? {};
    it(`${target} overlay does not relax application scopes`, () => {
      for (const [key, def] of Object.entries(vendorProps)) {
        expect(props[key], `${key} is not in the base manifest`).toBeDefined();
        if (props[key]?.scope === "application") {
          expect(def.scope, `${key} loses its application scope`).toBe(
            "application",
          );
        }
      }
    });
  }
});
