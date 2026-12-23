// Runs the client against a loopback stand-in built from the gateway's source.
// It checks framing and shutdown, not game rules or the real server.
import { afterEach, expect, test } from "bun:test";
import { connect, type WireEvent, type World } from "./gateway";

const TOKEN = "seeded-guest-token-0123456789-abcdefghijk";
const ORIGIN = "http://127.0.0.1:5480";
const ZONE_TOPIC = "overworld:overworld";

type Frame = [string | null, string | null, string, string, any];
type Peer = { send(text: string): unknown; close(code?: number, reason?: string): void };
type Answer = (frame: Frame, peer: Peer) => { status: string; response: unknown } | null | undefined;

const servers: Array<{ stop(force?: boolean): unknown }> = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

const push = (peer: Peer, topic: string, event: string, payload: unknown) =>
  peer.send(JSON.stringify([null, null, topic, event, payload]));

function ack(command: any, topic: string, status: string, extra: object) {
  return {
    type: "command_ack", status, command_id: command.command_id, command_type: command.command_type,
    schema_version: command.schema_version, received_at: "2026-01-01T00:00:00Z", server_context: { topic }, ...extra,
  };
}

/** `answer` may take over any frame: undefined uses the default, null stays silent. */
function fakeGateway({ answer, accept = true, config = {} }: { answer?: Answer; accept?: boolean; config?: object } = {}) {
  const frames: Frame[] = [];
  const upgrades: Array<{ path: string; origin: string | null; protocols: string[] }> = [];
  let sessions = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, server) {
      const url = new URL(request.url);
      if (url.pathname === "/api/config") {
        return Response.json({ config: {
          client_compatibility_revision: 2, recovery_protocol_revision: 1, aoi_catalog_hash: "catalog",
          aoi_schema_version: 122, aoi_min_compatible_schema_version: 117, ...config,
        } });
      }
      upgrades.push({
        path: url.pathname + url.search,
        origin: request.headers.get("origin"),
        protocols: (request.headers.get("sec-websocket-protocol") ?? "").split(",").map((part) => part.trim()),
      });
      if (!accept) return new Response("forbidden", { status: 403 });
      if (server.upgrade(request, { headers: { "Sec-WebSocket-Protocol": "fractara.v1" } } as any)) return undefined;
      return new Response("upgrade required", { status: 426 });
    },
    websocket: {
      message(peer, data) {
        const frame = JSON.parse(String(data)) as Frame;
        frames.push(frame);
        const [joinRef, ref, topic, event, payload] = frame;
        const reply = (value: { status: string; response: unknown }) =>
          peer.send(JSON.stringify([joinRef, ref, topic, "phx_reply", value]));
        const chosen = answer?.(frame, peer as Peer);
        if (chosen === null) return;
        if (chosen) return void reply(chosen);
        if (payload.command_type === "session.connect") {
          const session_id = `session-${++sessions}`;
          const secrets = { session_id, resume_token: "resume-secret", scope_token: "scope-secret" };
          const result = { ...secrets, character_id: payload.character_id, connected_at: "2026-01-01T00:00:00Z" };
          reply({ status: "ok", response: ack(payload, topic, "accepted", { result }) });
          push(peer as Peer, topic, "snapshot", { type: "snapshot", snapshot_type: "session.resume", payload: secrets });
        } else if (topic === ZONE_TOPIC && event === "phx_join") {
          reply({ status: "ok", response: {
            scope: "overworld", zone_id: "overworld", last_actor_action_seq: 7, capabilities: [],
            aoi_v3: { catalog_hash: "catalog", schema_version: 122, min_compatible_schema_version: 117 },
          } });
          push(peer as Peer, topic, "state_update", { type: "state_update", update_type: "overworld.state.v3", payload: {} });
        } else if (event === "client_command") {
          reply({ status: "ok", response: ack(payload, topic, "accepted", { result: { target: payload.payload } }) });
        } else {
          reply({ status: "ok", response: {} });
        }
      },
    },
  });
  servers.push(server);
  const world: World = {
    url: `http://127.0.0.1:${server.port}`, origin: ORIGIN, token: TOKEN,
    character: { id: "character-1", zone_id: "overworld" }, mob: { id: "geomob|14ae73ebc55ceca3" },
  };
  return { world, frames, upgrades };
}

test("joins in order, sends the three commands and returns their ACKs", async () => {
  const { world, frames, upgrades } = fakeGateway();
  const events: WireEvent[] = [];
  const gateway = await connect(world, (event) => events.push(event));

  expect(upgrades).toEqual([{
    path: "/socket/websocket?vsn=2.0.0",
    origin: ORIGIN,
    protocols: ["fractara.v1", `fractara.token.${Buffer.from(TOKEN).toString("base64url")}`],
  }]);
  expect(frames.map((frame) => [frame[2], frame[3]])).toEqual([
    ["session:bootstrap", "phx_join"],
    ["session:bootstrap", "client_command"],
    ["character:character-1", "phx_join"],
    [ZONE_TOPIC, "phx_join"],
  ]);
  expect(frames[1][4]).toMatchObject({
    character_id: "character-1",
    payload: { client_compatibility_revision: 2, client_aoi_schema_version: 122, client_aoi_min_schema_version: 117 },
  });
  expect(frames[3][0]).toBe(frames[3][1]);
  expect(frames[3][4]).toEqual({ session_id: "session-1", capabilities: ["aoi_interest_v3"] });

  const bolas = await gateway.send("combat.throw_bolas", { mob_id: "geomob|14ae73ebc55ceca3" });
  const attack = await gateway.send("combat.attack_mob", { mob_id: "geomob|14ae73ebc55ceca3" });
  const pickup = await gateway.send("inventory.pickup_world_item", { world_item_id: "item-1" });
  expect([bolas, attack, pickup].map((receipt) => receipt.actor_action_seq)).toEqual([8, 9, 10]);
  expect(pickup.ack).toMatchObject({ status: "accepted", result: { target: { world_item_id: "item-1" } } });
  expect(pickup.session.session_id).toBe("session-1");
  expect(pickup.projection).toEqual({
    topic: ZONE_TOPIC, zone_id: "overworld", catalog_hash: "catalog", schema_version: 122, events_before_ack: 2,
  });
  expect(frames[4]).toEqual([frames[3][0], frames[4][1], ZONE_TOPIC, "client_command", {
    command_id: bolas.command_id, command_type: "combat.throw_bolas", schema_version: 1,
    actor_action_seq: 8, payload: { mob_id: "geomob|14ae73ebc55ceca3" },
  }]);

  expect(events.map((event) => event.event)).toEqual(["snapshot", "state_update"]);
  expect(events[0].payload.payload).toEqual({
    session_id: "session-1", resume_token: "[redacted]", scope_token: "[redacted]",
  });
  await gateway.close();
});

test("returns a rejection as an ACK and catches up its action sequence", async () => {
  const { world } = fakeGateway({
    answer: ([, , topic, , payload]) => {
      if (payload.command_type !== "combat.attack_mob") return undefined;
      const error = { code: "combat.stale_action_seq", message: "stale", retryable: false, details: { last_actor_action_seq: 40 } };
      return { status: "error", response: ack(payload, topic, "rejected", { error }) };
    },
  });
  const gateway = await connect(world, () => {});
  const rejected = await gateway.send("combat.attack_mob", { mob_id: "geomob|14ae73ebc55ceca3" });
  expect(rejected.ack).toMatchObject({ status: "rejected", error: { code: "combat.stale_action_seq" } });
  expect((await gateway.send("combat.throw_bolas", { mob_id: "geomob|14ae73ebc55ceca3" })).actor_action_seq).toBe(41);
  await gateway.close();
});

test("retries only the joins the gateway calls retryable", async () => {
  let refusals = 2;
  const refuse = (retryable: boolean) => ({
    status: "error",
    response: { reason: { code: "world.zone_unavailable", message: "loading", retryable, details: {} } },
  });
  const loading = fakeGateway({
    answer: ([, , topic, event]) => (topic === ZONE_TOPIC && event === "phx_join" && refusals-- > 0 ? refuse(true) : undefined),
  });
  const gateway = await connect(loading.world, () => {});
  expect(loading.frames.filter((frame) => frame[2] === ZONE_TOPIC)).toHaveLength(3);
  await gateway.close();

  const refused = fakeGateway({ answer: ([, , topic]) => (topic === ZONE_TOPIC ? refuse(false) : undefined) });
  await expect(connect(refused.world, () => {})).rejects.toThrow("world.zone_unavailable");
  expect(refused.frames.filter((frame) => frame[2] === ZONE_TOPIC)).toHaveLength(1);
});

test("refuses unsafe endpoints and commands before sending anything", async () => {
  const { world, frames, upgrades } = fakeGateway();
  const bad: Array<Partial<World>> = [
    { url: "https://127.0.0.1:4000" }, { url: "http://localhost:4000" }, { url: `${world.url}/` },
    { url: "http://127.0.0.1:70000" }, { url: "http://127.0.0.1:80@example.com" }, { url: `${world.url}\n` },
    { origin: "https://example.com" }, { origin: `${ORIGIN}\r\nX: y` }, { token: "short" },
    { character: { id: "", zone_id: "overworld" } }, { mob: { id: "a b" } },
  ];
  for (const change of bad) await expect(connect({ ...world, ...change }, () => {})).rejects.toThrow();
  expect(upgrades).toHaveLength(0);

  const gateway = await connect(world, () => {});
  const sent = frames.length;
  await expect(gateway.send("movement.start", {})).rejects.toThrow("unsupported command");
  await expect(gateway.send("toString", {})).rejects.toThrow("unsupported command");
  await expect(gateway.send("combat.attack_mob", { mob_id: "other" })).rejects.toThrow("seeded mob");
  await expect(gateway.send("inventory.pickup_world_item", {})).rejects.toThrow("world_item_id");
  expect(frames).toHaveLength(sent);
  await gateway.close();
});

test("reports a refused socket or an unknown contract without the token", async () => {
  for (const options of [{ accept: false }, { config: { client_compatibility_revision: 3 } }]) {
    const error = await connect(fakeGateway(options).world, () => {}).then(() => undefined, (reason) => reason as Error);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).not.toContain(TOKEN);
    expect(String(error)).not.toContain(Buffer.from(TOKEN).toString("base64url"));
  }
});

test("a lost socket rejects the waiting command, and a new connect gets a new session", async () => {
  let drop = true;
  const { world } = fakeGateway({
    answer: ([, , , , payload], peer) => {
      if (payload.command_type !== "combat.attack_mob" || !drop) return undefined;
      drop = false;
      peer.close(1000, "server shutdown");
      return null;
    },
  });
  const first = await connect(world, () => {});
  await expect(first.send("combat.attack_mob", { mob_id: "geomob|14ae73ebc55ceca3" })).rejects.toThrow("server shutdown");
  await expect(first.send("combat.attack_mob", { mob_id: "geomob|14ae73ebc55ceca3" })).rejects.toThrow("server shutdown");
  await first.close();

  const second = await connect(world, () => {});
  expect((await second.send("combat.attack_mob", { mob_id: "geomob|14ae73ebc55ceca3" })).session.session_id).toBe("session-2");
  await second.close();
  await second.close();
  await expect(second.send("combat.attack_mob", { mob_id: "geomob|14ae73ebc55ceca3" })).rejects.toThrow("closed");
});

test("an idle connection reports its loss once, even when the server closes cleanly", async () => {
  const endings: Array<[(peer: Peer) => void, string]> = [
    [(peer) => peer.close(1000, "server shutdown"), "server shutdown"],
    [(peer) => push(peer, ZONE_TOPIC, "phx_error", {}), "phx_error"],
    [(peer) => peer.send("not json"), "malformed frame"],
  ];
  for (const [end, reason] of endings) {
    let peer!: Peer;
    const { world } = fakeGateway({ answer: (_frame, from) => void (peer = from) });
    const losses: Error[] = [];
    const { promise: lost, resolve } = Promise.withResolvers<void>();
    const gateway = await connect(world, () => {}, (error) => {
      losses.push(error);
      resolve();
    });
    expect(losses).toHaveLength(0);
    end(peer);
    await lost;
    await expect(gateway.send("combat.attack_mob", { mob_id: world.mob.id })).rejects.toThrow(reason);
    await gateway.close();
    expect(losses.map(({ message }) => message)).toEqual([expect.stringContaining(reason)]);
  }
});

test("closing on purpose is not a loss", async () => {
  const { world } = fakeGateway();
  const losses: Error[] = [];
  const gateway = await connect(world, () => {}, (error) => losses.push(error));
  // close() resolves after the socket's own close event.
  await gateway.close();
  await Bun.sleep(0);
  expect(losses).toEqual([]);
});
