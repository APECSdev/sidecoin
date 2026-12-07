// apps/wallet/src/__tests__/BitnamesSearch.test.ts
//
// Tests for the Records-tab BitName resolver (owner order 2026-12-07
// evening: "i still cannot search"). Resolution is a LOCAL blake3 hash
// match against the live registry list — the chain stores hashes, so no
// new chain machinery exists or is needed. The write side (record values)
// ships with the BitNameUpdate flow and stays honestly captioned.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import BitnamesSearch from "../components/bitnames/BitnamesSearch.vue";
import { bitnames } from "@sidecoin/shared";

// The two LIVE on-chain registered name hashes (public chain data):
// 2b2d… = "sidecoin" (blake3("sidecoin"), parity-proven). The second live
// name (cf06…) is NOT "Sidecoin" — blake3("Sidecoin") = dc34db9c…, verified
// 2026-12-07 evening. The plaintext behind cf06 is unknown to the chain
// (hash-only by design) and does not match any obvious variant probed;
// only whoever built that registration knows the string.
const SIDECOIN_HASH =
  "2b2d2753017d4366fe39df993bf562dc788d82258b9d93b0c5dce2da62e4406d";
const SECOND_LIVE_HASH =
  "cf06c550846742caf97a91d8686b0844efd5659196d424598135c342f3f82378";

function stubRegistryFetch(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        method: string;
        params: unknown[];
      };
      if (body.method === "bitnames") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: [
              [
                SIDECOIN_HASH,
                {
                  seq_id: "1739-0029",
                  commitment: null,
                  socket_addr_v4: null,
                  socket_addr_v6: null,
                  encryption_pubkey: null,
                  signing_pubkey: null,
                  paymail_fee_sats: null,
                },
              ],
              [
                SECOND_LIVE_HASH,
                {
                  seq_id: "1739-0129",
                  commitment: null,
                  socket_addr_v4: null,
                  socket_addr_v6: null,
                  encryption_pubkey: null,
                  signing_pubkey: null,
                  paymail_fee_sats: null,
                },
              ],
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, error: { message: "unmocked" } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }),
  );
}

async function mountSearch() {
  const wrapper = mount(BitnamesSearch);
  await flushPromises();
  return wrapper;
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("BitnamesSearch (Records tab resolver)", () => {
  it("loads the registry on mount and shows the live count", async () => {
    stubRegistryFetch();
    const wrapper = await mountSearch();
    expect(
      wrapper.find('[data-test="bitnames-search-status"]').text(),
    ).toContain("2 name(s) registered");
    wrapper.unmount();
  });

  it("resolves a registered name with its hash + seq", async () => {
    stubRegistryFetch();
    const wrapper = await mountSearch();
    await wrapper
      .find('[data-test="bitnames-search-input"]')
      .setValue("sidecoin");
    await wrapper.find('[data-test="bitnames-search-btn"]').trigger("click");

    const result = wrapper.find('[data-test="bitnames-search-result"]');
    expect(result.text()).toContain("is registered");
    expect(result.text()).toContain(SIDECOIN_HASH);
    expect(result.text()).toContain("1739-0029");
    // All-null record → the honest no-records note.
    expect(result.text()).toContain("No records set yet");
    wrapper.unmount();
  });

  it("treats byte-case as DIFFERENT names — “Sidecoin” is NOT the live lowercase name", async () => {
    stubRegistryFetch();
    const wrapper = await mountSearch();
    await wrapper
      .find('[data-test="bitnames-search-input"]')
      .setValue("Sidecoin");
    await wrapper.find('[data-test="bitnames-search-btn"]').trigger("click");

    const result = wrapper.find('[data-test="bitnames-search-result"]');
    // blake3("Sidecoin") = dc34… — a name the chain has never seen; the
    // registry's second entry (cf06…) belongs to a different string.
    expect(result.text()).toContain("is not registered");
    expect(result.text()).toContain(
      bitnames.bitnameHashHex("Sidecoin"),
    );
    wrapper.unmount();
  });

  it("reports an unregistered name honestly", async () => {
    stubRegistryFetch();
    const wrapper = await mountSearch();
    await wrapper
      .find('[data-test="bitnames-search-input"]')
      .setValue("NotAnotherBitnamesClone");
    await wrapper.find('[data-test="bitnames-search-btn"]').trigger("click");

    const result = wrapper.find('[data-test="bitnames-search-result"]');
    expect(result.text()).toContain("is not registered");
    // The hash the chain WOULD see — the local blake3 of the query.
    expect(result.text()).toContain(
      bitnames.bitnameHashHex("NotAnotherBitnamesClone"),
    );
    wrapper.unmount();
  });

  it("says the write side (record values) is not wired yet", async () => {
    stubRegistryFetch();
    const wrapper = await mountSearch();
    expect(wrapper.text()).toContain("not wired yet");
    wrapper.unmount();
  });
});
