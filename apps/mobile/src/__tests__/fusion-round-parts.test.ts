// apps/mobile/src/__tests__/fusion-round-parts.test.ts
//
// The RN large-frame bypass regression pin (2026-12-05): the serve
// re-publishes each round event in <= 8 KB slices on kind 21018; the
// runner collects the slices by roundKey and injects the reassembled
// content as a synthetic 21015 into the inbox — the phase loop's
// normal round route then drives the signature path WITHOUT any large
// frame crossing the RN WebSocket bridge (which kills the JS runtime —
// five device captures).

import { FusionRunner } from "../fusion/runner";

// The runner's private collector is exercised through onEvent — the
// subscription entry point — with the real (unmocked) runner module.
// The pool + AsyncStorage layers are stubbed at the module boundary.
/* eslint-disable @typescript-eslint/no-explicit-any */

const flush = async (): Promise<void> => new Promise((r) => setTimeout(r, 10));

function makeRunner(): { runner: FusionRunner; emit: (e: unknown) => void } {
  const emit = (e: unknown): void => {
    void e;
  };
  const runner = new FusionRunner({
    mnemonic: "test test test test test test test test test test test junk",
    network: "signet",
    emit,
  } as never);
  return { runner, emit };
}

function partEvent(
  roundKeyHex: string,
  index: number,
  of: number,
  chunk: string,
): never {
  return {
    id: `part-${index}`,
    pubkey: "pin",
    created_at: 1_000,
    kind: 21018,
    tags: [],
    sig: "sig",
    content: JSON.stringify({
      v: 1,
      roundKey: roundKeyHex,
      part: index,
      of,
      chunk,
    }),
  } as never;
}

describe("the fusion round-parts reassembly (the RN large-frame bypass)", () => {
  test("slices reassemble in order and inject a synthetic 21015", async () => {
    const { runner } = makeRunner();
    const priv = runner as never as {
      onEvent(event: never): void;
      inbox: never[];
      roundParts: Map<string, { of: number; chunks: Map<number, string> }>;
    };
    const roundKey = "ab".repeat(32);
    const full = JSON.stringify({
      v: 1,
      roundKey,
      sessionHash: "cd".repeat(32),
      list: [],
      tx: { inputs: [], outputs: [] },
    });
    const mid = Math.floor(full.length / 2);
    const slices = [full.slice(0, mid), full.slice(mid)];

    priv.onEvent(partEvent(roundKey, 0, 2, slices[0]!) as never);
    // One part alone must NOT produce a round event.
    expect(priv.inbox.length).toBe(0);
    expect(priv.roundParts.get(roundKey)?.chunks.size).toBe(1);

    priv.onEvent(partEvent(roundKey, 1, 2, slices[1]!) as never);
    await flush();
    expect(priv.inbox.length).toBe(1);
    const injected = priv.inbox[0] as { kind: number; content: string };
    expect(injected.kind).toBe(21015);
    expect(injected.content).toBe(full);
    // The collector entry is consumed.
    expect(priv.roundParts.has(roundKey)).toBe(false);
  });

  test("duplicate slices are idempotent and malformed parts are dropped", async () => {
    const { runner } = makeRunner();
    const priv = runner as never as {
      onEvent(event: never): void;
      inbox: never[];
    };
    const roundKey = "ef".repeat(32);
    priv.onEvent(partEvent(roundKey, 0, 3, "chunk-0") as never);
    priv.onEvent(partEvent(roundKey, 0, 3, "chunk-0") as never);
    expect(priv.inbox.length).toBe(0);

    // Malformed content never throws.
    priv.onEvent({
      id: "bad",
      kind: 21018,
      content: "{not json",
      tags: [],
      pubkey: "pin",
      created_at: 1,
      sig: "s",
    } as never);
    // Out-of-range indices are dropped.
    priv.onEvent(partEvent(roundKey, 7, 3, "bad") as never);
    expect(priv.inbox.length).toBe(0);
    await flush();
  });
});
