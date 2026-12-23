// A small client for the real Fractara gateway, for the seeded loot scenario.
// It speaks Phoenix V2 text frames: [join_ref, ref, topic, event, payload].
import { randomUUID } from "node:crypto";

const SOCKET_PATH = "/socket/websocket?vsn=2.0.0";
// Offering only the text protocol keeps every frame JSON.
const TEXT_PROTOCOL = "fractara.v1";
const TOKEN_PROTOCOL = "fractara.token.";
const SESSION_TOPIC = "session:bootstrap";
// The overworld refuses a join without this one. Every other capability is
// left out, so combat stays in the legacy JSON events.
const CAPABILITIES = ["aoi_interest_v3"];

const COMPATIBILITY_REVISION = 2;
const RECOVERY_PROTOCOL_REVISION = 1;
const CLIENT_VERSION = "9.9.9";
const CLIENT_RELEASE = "rend-loot-fixture";
const COMMAND_SCHEMA_VERSION = 1;

const CONFIG_TIMEOUT_MS = 5_000;
const DIAL_TIMEOUT_MS = 10_000;
const REPLY_TIMEOUT_MS = 20_000;
const JOIN_RETRY_BUDGET_MS = 20_000;
const MAX_JOIN_DELAY_MS = 250;
const HEARTBEAT_INTERVAL_MS = 10_000;
const HEARTBEAT_TIMEOUT_MS = 10_000;
const CLOSE_TIMEOUT_MS = 2_000;

/** Each supported command and the one payload field the gateway requires. */
const COMMAND_TARGETS: Readonly<Record<string, string>> = {
  "combat.throw_bolas": "mob_id",
  "combat.attack_mob": "mob_id",
  "inventory.pickup_world_item": "world_item_id",
};

type Fields = Record<string, unknown>;

export interface World {
  url: string;
  origin: string;
  token: string;
  character: { id: string; zone_id: string };
  mob: { id: string };
}

export interface WireEvent {
  topic: string;
  event: string;
  payload: any;
}

/** The gateway's own reply envelope, returned unchanged. */
export interface CommandAck {
  type: "command_ack";
  status: "accepted" | "rejected" | "duplicate";
  command_id: string;
  command_type: string;
  schema_version: number;
  received_at: string;
  server_context: { topic: string };
  result?: any;
  error?: { code: string; message: string; retryable: boolean; details: Fields };
}

export interface CommandReceipt {
  ack: CommandAck;
  command_id: string;
  actor_action_seq: number;
  session: { session_id: string; character_id: string; connected_at: string };
  projection: {
    topic: string;
    zone_id: string;
    catalog_hash: string;
    schema_version: number;
    /** Events given to onEvent before this ACK arrived. */
    events_before_ack: number;
  };
}

export interface Gateway {
  send(command: string, payload: Record<string, unknown>): Promise<CommandReceipt>;
  close(): Promise<void>;
}

interface Reply {
  status: string;
  response: unknown;
}

interface Pending {
  topic: string;
  resolve(reply: Reply): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const fieldsOf = (value: unknown): Fields => (isFields(value) ? value : {});

const isPositiveInteger = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;

function requireText(value: unknown, pattern: RegExp, message: string): string {
  if (typeof value !== "string" || !pattern.test(value)) throw new Error(message);
  return value;
}

/** Copies the world after checking it. Messages never repeat a given value. */
function checkWorld(world: World): World {
  const url = requireText(
    world?.url,
    /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/,
    "gateway url must be exactly http://127.0.0.1:<port>",
  );
  if (Number(url.slice(url.lastIndexOf(":") + 1)) > 65_535) throw new Error("gateway port is out of range");
  const origin = requireText(
    world.origin,
    /^http:\/\/(127\.0\.0\.1|localhost)(:[1-9]\d{0,4})?$/,
    "origin must be a loopback http origin without a path",
  );
  const token = requireText(world.token, /^[\w.~+/=-]{16,4096}$/, "token must be a seeded guest access token");
  const id = /^[\w.:-]{1,200}$/;
  return {
    url,
    origin,
    token,
    character: {
      id: requireText(world.character?.id, id, "character.id is missing or malformed"),
      zone_id: requireText(world.character?.zone_id, id, "character.zone_id is missing or malformed"),
    },
    mob: { id: requireText(world.mob?.id, /^[\w.:|-]{1,200}$/, "mob.id is missing or malformed") },
  };
}

/** Reads a rejection's code and message from either shape the gateway uses. */
function describeProblem(problem: unknown): string {
  if (typeof problem === "string") return problem;
  const { code, message } = fieldsOf(problem);
  return `${String(code ?? "unknown")}: ${String(message ?? "no message")}`;
}

/** The session topic is the only one whose messages carry credentials. */
function withoutCredentials(topic: string, payload: unknown): unknown {
  if (topic !== SESSION_TOPIC || !isFields(payload) || !isFields(payload.payload)) return payload;
  const inner = { ...payload.payload };
  for (const key of ["resume_token", "scope_token"]) if (key in inner) inner[key] = "[redacted]";
  return { ...payload, payload: inner };
}

/** One transport: request/reply matching, heartbeats, events and shutdown. */
class Transport {
  eventCount = 0;
  private readonly socket: WebSocket;
  private readonly pending = new Map<string, Pending>();
  private readonly finished: Promise<void>;
  private lastRef = 0;
  private heartbeat?: ReturnType<typeof setInterval>;
  private failure?: Error;
  private closing?: Promise<void>;
  private rejectOpen: (error: Error) => void = () => {};

  constructor(
    world: World,
    private readonly onEvent: (event: WireEvent) => void,
    private readonly onLost: (error: Error) => void,
  ) {
    const token = Buffer.from(world.token).toString("base64url");
    // Bun accepts headers here; the DOM constructor type does not know them.
    const options = { protocols: [TEXT_PROTOCOL, TOKEN_PROTOCOL + token], headers: { Origin: world.origin } };
    this.socket = new WebSocket(world.url.replace("http:", "ws:") + SOCKET_PATH, options as any);
    this.finished = new Promise((resolve) => {
      this.socket.addEventListener("close", (event) => {
        this.fail(new Error(`gateway closed the socket (${event.code}${event.reason ? `, ${event.reason}` : ""})`));
        resolve();
      });
    });
    this.socket.addEventListener("message", (event) => this.receive(event.data));
  }

  async open(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        this.rejectOpen = reject;
        this.socket.addEventListener("open", () => resolve());
        this.socket.addEventListener("error", () =>
          this.fail(new Error("gateway refused or dropped the WebSocket; check its token and allowed origin")),
        );
        timer = setTimeout(() => this.fail(new Error("gateway dial timed out")), DIAL_TIMEOUT_MS);
      });
    } finally {
      clearTimeout(timer);
    }
    this.heartbeat = setInterval(() => {
      this.request(null, "phoenix", "heartbeat", {}, HEARTBEAT_TIMEOUT_MS).catch((error) => this.fail(error));
    }, HEARTBEAT_INTERVAL_MS);
  }

  /** Joins a topic and returns its join_ref with the raw reply. */
  async join(topic: string, payload: Fields): Promise<{ joinRef: string; reply: Reply }> {
    const joinRef = String(this.lastRef + 1);
    return { joinRef, reply: await this.request(joinRef, topic, "phx_join", payload) };
  }

  request(joinRef: string | null, topic: string, event: string, payload: Fields, timeoutMs = REPLY_TIMEOUT_MS) {
    return new Promise<Reply>((resolve, reject) => {
      if (this.failure) return reject(this.failure);
      const ref = String(++this.lastRef);
      const timer = setTimeout(() => {
        this.pending.delete(ref);
        reject(new Error(`gateway did not answer ${event} on ${topic} within ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(ref, { topic, resolve, reject, timer });
      this.socket.send(JSON.stringify([joinRef, ref, topic, event, payload]));
    });
  }

  close(): Promise<void> {
    this.closing ??= this.shutDown();
    return this.closing;
  }

  private async shutDown(): Promise<void> {
    this.stop(new Error("gateway connection is closed"));
    if (this.socket.readyState === WebSocket.CLOSED) return;
    this.socket.close(1000, "client finished");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        (this.socket as any).terminate();
        resolve();
      }, CLOSE_TIMEOUT_MS);
    });
    await Promise.race([this.finished, expired]);
    clearTimeout(timer);
  }

  private receive(data: unknown): void {
    if (this.failure) return;
    let frame: unknown;
    try {
      frame = typeof data === "string" ? JSON.parse(data) : null;
    } catch {
      frame = null;
    }
    if (!Array.isArray(frame) || frame.length !== 5 || typeof frame[2] !== "string" || typeof frame[3] !== "string") {
      return this.fail(new Error("gateway sent a malformed frame"));
    }
    const [, ref, topic, event, payload] = frame;
    if (event === "phx_reply") return this.settle(ref, topic, payload);

    this.eventCount += 1;
    try {
      this.onEvent({ topic, event, payload: withoutCredentials(topic, payload) });
    } catch (error) {
      return this.fail(new Error("onEvent threw", { cause: error }));
    }
    // Losing any channel ends this scenario; the caller connects afresh.
    if (event === "phx_error" || event === "phx_close") this.fail(new Error(`gateway ended ${topic} (${event})`));
  }

  private settle(ref: unknown, topic: string, payload: unknown): void {
    const waiting = this.pending.get(String(ref));
    // A reply can arrive after its request timed out.
    if (!waiting || waiting.topic !== topic) return;
    this.pending.delete(String(ref));
    clearTimeout(waiting.timer);
    const { status, response } = fieldsOf(payload);
    waiting.resolve({ status: String(status), response });
  }

  /** Every ending except close() comes through here, and only the first counts. */
  private fail(error: Error): void {
    if (this.failure) return;
    this.stop(error);
    (this.socket as any).terminate();
    this.onLost(error);
  }

  private stop(error: Error): void {
    this.failure ??= error;
    clearInterval(this.heartbeat);
    this.rejectOpen(this.failure);
    for (const waiting of this.pending.values()) {
      clearTimeout(waiting.timer);
      waiting.reject(this.failure);
    }
    this.pending.clear();
  }
}

/**
 * The fields session.connect needs on a versioned gateway. This client passes
 * AOI rows on undecoded, so it accepts whichever schema the gateway announces;
 * the projection must check catalog_hash before decoding them.
 */
async function readCompatibility(url: string): Promise<Fields> {
  const response = await fetch(`${url}/api/config`, {
    redirect: "error",
    signal: AbortSignal.timeout(CONFIG_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`gateway config returned HTTP ${response.status}`);
  const config = fieldsOf(fieldsOf(await response.json()).config);
  const revision = config.client_compatibility_revision;
  // Zero is an unversioned local gateway, which checks nothing.
  if (revision !== 0 && revision !== COMPATIBILITY_REVISION) {
    throw new Error(`gateway compatibility revision ${revision} is not ${COMPATIBILITY_REVISION}`);
  }
  if (config.recovery_protocol_revision !== RECOVERY_PROTOCOL_REVISION) {
    throw new Error(`gateway recovery protocol ${config.recovery_protocol_revision} is not ${RECOVERY_PROTOCOL_REVISION}`);
  }
  if (!isPositiveInteger(config.aoi_schema_version) || !isPositiveInteger(config.aoi_min_compatible_schema_version)) {
    throw new Error("gateway announced no AOI schema range");
  }
  return {
    client_release_sha: CLIENT_RELEASE,
    client_version: CLIENT_VERSION,
    client_compatibility_revision: COMPATIBILITY_REVISION,
    recovery_protocol_revision: RECOVERY_PROTOCOL_REVISION,
    client_catalog_hash: config.aoi_catalog_hash,
    client_aoi_schema_version: config.aoi_schema_version,
    client_aoi_min_schema_version: config.aoi_min_compatible_schema_version,
  };
}

async function openSession(transport: Transport, characterId: string, compatibility: Fields) {
  const { joinRef, reply } = await transport.join(SESSION_TOPIC, {});
  if (reply.status !== "ok") throw new Error(`session join failed: ${describeProblem(fieldsOf(reply.response).reason)}`);
  // No resume token: every connect makes a new session.
  const command = {
    command_id: `rend-connect-${randomUUID()}`,
    command_type: "session.connect",
    schema_version: COMMAND_SCHEMA_VERSION,
    character_id: characterId,
    payload: compatibility,
  };
  const { response } = await transport.request(joinRef, SESSION_TOPIC, "client_command", command);
  const ack = readAck(response, command.command_id);
  if (ack.status !== "accepted") throw new Error(`session.connect ${ack.status}: ${describeProblem(ack.error)}`);
  const { session_id, character_id, connected_at } = fieldsOf(ack.result);
  if (typeof session_id !== "string" || !session_id || character_id !== characterId) {
    throw new Error("session.connect returned another session");
  }
  return { session_id, character_id: characterId, connected_at: String(connected_at) };
}

/** Joins a scoped topic, waiting out a zone the gateway says is still loading. */
async function joinScope(transport: Transport, topic: string, payload: Fields) {
  const deadline = performance.now() + JOIN_RETRY_BUDGET_MS;
  for (let delay = 20; ; delay = Math.min(delay * 2, MAX_JOIN_DELAY_MS)) {
    const { joinRef, reply } = await transport.join(topic, payload);
    if (reply.status === "ok") return { joinRef, joined: fieldsOf(reply.response) };
    const { reason } = fieldsOf(reply.response);
    if (fieldsOf(reason).retryable !== true || performance.now() + delay > deadline) {
      throw new Error(`${topic} join failed: ${describeProblem(reason)}`);
    }
    await Bun.sleep(delay);
  }
}

function readAck(response: unknown, commandId: string): CommandAck {
  const ack = fieldsOf(response);
  const known = ack.status === "accepted" || ack.status === "rejected" || ack.status === "duplicate";
  if (ack.type !== "command_ack" || !known) {
    throw new Error(`gateway sent no command ACK: ${describeProblem(ack.reason)}`);
  }
  // The gateway blanks the id when it rejects an envelope it could not read.
  if (ack.command_id !== commandId && !(ack.status === "rejected" && ack.command_id === "")) {
    throw new Error("gateway acknowledged another command");
  }
  return ack as unknown as CommandAck;
}

function checkCommand(world: World, command: string, payload: unknown): asserts payload is Fields {
  const target = Object.hasOwn(COMMAND_TARGETS, command) ? COMMAND_TARGETS[command] : undefined;
  if (!target) throw new Error(`unsupported command; use one of ${Object.keys(COMMAND_TARGETS).join(", ")}`);
  if (!isFields(payload) || typeof payload[target] !== "string" || !payload[target]) {
    throw new Error(`${command} needs a ${target} string`);
  }
  if (target === "mob_id" && payload.mob_id !== world.mob.id) throw new Error(`${command} may only target the seeded mob`);
}

/**
 * Opens a new transport and a new session, then joins the character and its
 * overworld zone. `onEvent` starts receiving before this resolves. `onLost` is
 * called at most once, when the connection ends for any reason but close(),
 * even while idle or still connecting. To reconnect, close the old connection
 * and call this again.
 */
export async function connect(
  world: World,
  onEvent: (event: WireEvent) => void,
  onLost: (error: Error) => void = () => {},
): Promise<Gateway> {
  const seeded = checkWorld(world);
  const compatibility = await readCompatibility(seeded.url);
  const transport = new Transport(seeded, onEvent, onLost);
  try {
    await transport.open();
    const session = await openSession(transport, seeded.character.id, compatibility);
    const scope = { session_id: session.session_id };
    await joinScope(transport, `character:${session.character_id}`, scope);
    const topic = `overworld:${seeded.character.zone_id}`;
    const { joinRef, joined } = await joinScope(transport, topic, { ...scope, capabilities: CAPABILITIES });
    const aoi = fieldsOf(joined.aoi_v3);
    const zone = {
      topic,
      zone_id: String(joined.zone_id),
      catalog_hash: String(aoi.catalog_hash),
      schema_version: Number(aoi.schema_version),
    };

    let lastSequence = 0;
    const syncSequence = (value: unknown) => {
      if (Number.isSafeInteger(value)) lastSequence = Math.max(lastSequence, value as number);
    };
    syncSequence(joined.last_actor_action_seq);

    return {
      async send(command, payload) {
        checkCommand(seeded, command, payload);
        const envelope = {
          command_id: `rend-${randomUUID()}`,
          command_type: command,
          schema_version: COMMAND_SCHEMA_VERSION,
          actor_action_seq: ++lastSequence,
          payload,
        };
        const { response } = await transport.request(joinRef, topic, "client_command", envelope);
        const events_before_ack = transport.eventCount;
        const ack = readAck(response, envelope.command_id);
        syncSequence(fieldsOf(ack.result).actor_action_seq);
        syncSequence(fieldsOf(ack.error?.details).last_actor_action_seq);
        return {
          ack,
          command_id: envelope.command_id,
          actor_action_seq: envelope.actor_action_seq,
          session: { ...session },
          projection: { ...zone, events_before_ack },
        };
      },
      close: () => transport.close(),
    };
  } catch (error) {
    await transport.close();
    throw error;
  }
}
