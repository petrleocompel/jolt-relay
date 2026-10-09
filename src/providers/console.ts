import { tokenSuffix } from "#/protocol/ids";
import type {
  ProviderName,
  ProviderResult,
  ProviderTarget,
  PushProvider,
  RelayMessage,
} from "#/providers/types";

/**
 * Dev/test stand-in. Logs what would have gone to the provider so the whole
 * flow — server registration, device registration, limits, stats — runs
 * without any Apple or Google credentials. Always reports success, and
 * never logs more than a token's last characters or anything of the
 * envelope but its size.
 */
export class ConsoleProvider implements PushProvider {
  readonly live = false;

  constructor(
    readonly name: ProviderName,
    private readonly log: (message: string) => void = console.log,
  ) {}

  async send(target: ProviderTarget, message: RelayMessage): Promise<ProviderResult> {
    const size = Buffer.byteLength(JSON.stringify(message.envelope));
    this.log(
      `[push:${this.name}] ${message.kind} from ${message.serverId} -> ${target.appId}` +
        `${target.environment ? ` (${target.environment})` : ""} token ${tokenSuffix(target.token)}, ` +
        `envelope ${size} B, ttl ${message.ttlSeconds}s`,
    );
    return { status: "ok" };
  }

  async close(): Promise<void> {}
}
