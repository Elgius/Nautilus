import assert from "node:assert/strict";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { it } from "node:test";
import { matchHas } from "next/dist/shared/lib/router/utils/prepare-destination";
import config from "../next.config";

it("redirects only exact legacy workspace views from the homepage", async () => {
  const redirects = await config.redirects?.();
  const rule = redirects?.find(({ source }) => source === "/");
  assert.ok(rule?.has);
  assert.equal(rule.destination, "/workspace");
  assert.equal(rule.permanent, true);
  const request = new IncomingMessage(new Socket());
  for (const view of ["Overview", "Kanban", "Calendar", "Rooms", "Agents", "Documents", "Knowledge", "Activity", "Settings"]) {
    assert.ok(matchHas(request, { view }, rule.has), view);
  }
  for (const view of ["ShowRoomsDemo", "OverviewVideo", "AccountSettings", "rooms", ""]) {
    assert.equal(matchHas(request, { view }, rule.has), false, view);
  }
  assert.equal(matchHas(request, {}, rule.has), false);
});
