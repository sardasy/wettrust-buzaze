import { ImapFlow } from "imapflow";

export interface FetchedImapMessage {
  uid: bigint;
  rawBytes: Uint8Array;
  internalDate?: Date;
}

export interface ImapMailboxOpenResult {
  uidValidity: bigint;
  exists: number;
}

/**
 * Strictly read-only IMAP port:
 * - Opens mailbox with readOnly: true
 * - Fetches raw MIME source without setting \Seen (peek)
 * - Never moves, deletes, or mutates flags
 */
export interface ImapClientPort {
  connect(): Promise<void>;
  openMailboxReadOnly(folder: string): Promise<ImapMailboxOpenResult>;
  fetchSince(sinceDate: Date): Promise<FetchedImapMessage[]>;
  fetchAfterUid(lastUid: bigint): Promise<FetchedImapMessage[]>;
  close(): Promise<void>;
}

export interface ImapConnectionConfig {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  password: string;
}

export class ImapFlowReadOnlyAdapter implements ImapClientPort {
  private client: ImapFlow;
  private lockRelease: (() => void) | null = null;

  constructor(cfg: ImapConnectionConfig) {
    this.client = new ImapFlow({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      auth: {
        user: cfg.username,
        pass: cfg.password,
      },
      logger: false,
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 30_000,
    });
  }

  async connect(): Promise<void> {
    await this.client.connect();
  }

  async openMailboxReadOnly(folder: string): Promise<ImapMailboxOpenResult> {
    // readOnly: true guarantees EXAMINE instead of SELECT so \Seen flags and mailbox state are untouched
    const lock = await this.client.getMailboxLock(folder, { readOnly: true });
    this.lockRelease = () => lock.release();
    const mb = this.client.mailbox;
    const uidValidity = mb && typeof mb !== "boolean" && mb.uidValidity ? BigInt(mb.uidValidity) : BigInt(0);
    const exists = mb && typeof mb !== "boolean" && typeof mb.exists === "number" ? mb.exists : 0;
    return { uidValidity, exists };
  }

  async fetchSince(sinceDate: Date): Promise<FetchedImapMessage[]> {
    const uids = await this.client.search({ since: sinceDate }, { uid: true });
    if (!uids || uids.length === 0) return [];
    return this.fetchUids(uids);
  }

  async fetchAfterUid(lastUid: bigint): Promise<FetchedImapMessage[]> {
    const nextUid = Number(lastUid) + 1;
    const range = `${nextUid}:*`;
    const list = await this.client.fetchAll(range, { uid: true, source: true, internalDate: true }, { uid: true });
    const results: FetchedImapMessage[] = [];
    for (const msg of list) {
      const uid = BigInt(msg.uid);
      if (uid <= lastUid) continue;
      if (!msg.source) continue;
      results.push({
        uid,
        rawBytes: new Uint8Array(msg.source),
        internalDate: msg.internalDate instanceof Date ? msg.internalDate : undefined,
      });
    }
    return results.sort((a, b) => (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0));
  }

  private async fetchUids(uids: number[]): Promise<FetchedImapMessage[]> {
    const sorted = [...uids].sort((a, b) => a - b);
    const list = await this.client.fetchAll(sorted, { uid: true, source: true, internalDate: true }, { uid: true });
    const results: FetchedImapMessage[] = [];
    for (const msg of list) {
      if (!msg.source) continue;
      results.push({
        uid: BigInt(msg.uid),
        rawBytes: new Uint8Array(msg.source),
        internalDate: msg.internalDate instanceof Date ? msg.internalDate : undefined,
      });
    }
    return results.sort((a, b) => (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0));
  }

  async close(): Promise<void> {
    try {
      if (this.lockRelease) {
        this.lockRelease();
        this.lockRelease = null;
      }
    } finally {
      try {
        await this.client.logout();
      } catch {
        this.client.close();
      }
    }
  }
}
