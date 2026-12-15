import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { invitationPath, loginPath, postLoginPath, safeReturnTo } from "../lib/auth-routing";
import { canManageOrganization, initials } from "../lib/auth-types";

describe("authentication navigation", () => {
  it("rejects external, protocol-relative and executable login destinations", () => {
    for (const path of [
      "https://other.example",
      "//other.example",
      "javascript:alert(1)",
      "/\\other.example",
      "/%2f%2fother.example",
      "/api/auth/sign-out",
      "/login",
      "/unknown",
    ]) {
      assert.equal(safeReturnTo(path), "/workspace", path);
    }
  });
  it("preserves legitimate workspace and invitation destinations", () => {
    assert.equal(safeReturnTo("/workspace?view=Agents"), "/workspace?view=Agents");
    assert.equal(safeReturnTo("/?view=Agents"), "/workspace?view=Agents");
    assert.equal(safeReturnTo("/dashboard"), "/dashboard");
    assert.equal(safeReturnTo("/room-id=launch?document=brief"), "/room-id=launch?document=brief");
    assert.equal(
      safeReturnTo("/accept-invitation?invitationId=test"),
      "/accept-invitation?invitationId=test",
    );
    assert.equal(safeReturnTo(null), "/workspace");
  });
  it("keeps document links through sign-in and organization selection", () => {
    for (const next of ["/room-id=launch?document=brief", "/room-id=launch?document=a%26b%2Bc"]) {
      assert.equal(postLoginPath(next, true), next);
      const picker = new URL(postLoginPath(next, false), "https://nautilus.invalid");
      assert.equal(picker.pathname, "/organizations");
      assert.equal(safeReturnTo(picker.searchParams.get("next")), next);
      // Reauthentication from the picker must not wrap it in a second picker.
      assert.equal(postLoginPath(picker.pathname + picker.search, false), picker.pathname + picker.search);
    }
  });
  it("defaults to the workspace for missing or unsafe picker destinations", () => {
    for (const next of [null, "//external.example", "/login", "/api/auth/sign-out"]) {
      assert.equal(postLoginPath(next, false), "/organizations");
      assert.equal(postLoginPath(next, true), "/workspace");
      assert.equal(safeReturnTo(next), "/workspace");
    }
  });
  it("preserves planner destinations after login", () => {
    for (const path of ["/calendar", "/kanban"]) {
      assert.equal(safeReturnTo(path), path);
      assert.equal(safeReturnTo(`${path}?view=week`), `${path}?view=week`);
      assert.equal(safeReturnTo(`${path}/unknown`), "/workspace");
    }
  });
  it("encodes invitation IDs without allowing additional query parameters", () => {
    assert.equal(
      invitationPath("id&next=//other.example"),
      "/accept-invitation?invitationId=id%26next%3D%2F%2Fother.example",
    );
    assert.equal(loginPath("test"), "/login?invitationId=test");
    assert.equal(loginPath(), "/login");
  });
});

describe("workspace identity", () => {
  it("only offers organisation management to owners and admins", () => {
    assert.equal(canManageOrganization("member"), false);
    assert.equal(canManageOrganization(undefined), false);
    assert.equal(canManageOrganization("owner"), true);
    assert.equal(canManageOrganization("member,admin"), true);
    assert.equal(canManageOrganization("superadmin"), false);
  });
  it("uses the signed-in user's initials", () => {
    assert.equal(initials("Jamie Davis"), "JD");
    assert.equal(initials("  Morgan  "), "M");
    assert.equal(initials(""), "U");
  });
});
