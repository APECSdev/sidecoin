// apps/wallet/src/components/bitnames/BitnamesSearch.vue
//
// The Records-tab name resolver (owner order 2026-12-07 evening: "i still
// cannot search"). READ-ONLY: names are stored on-chain as blake3 HASHES
// (commit-reveal — the chain never sees the plaintext until registration),
// so resolution is a LOCAL hash match against the live registry list the
// node already serves (bitnames()). No new chain machinery needed.
//
// The WRITE side (setting a record value: profile/address/service fields)
// ships with the BitNameUpdate transaction flow — it stays honestly
// captioned as not-yet-wired rather than rendering dead inputs.

<script setup lang="ts">
import { ref, onMounted } from "vue";
import {
  getBitnamesRpcBase,
  listBitnames,
  bitnameHashHex,
  type BitnameRecord,
} from "../../api/bitnames";

const RPC_DEFAULT = "https://sidecoin.app/v1/bitnames";

const query = ref("");
const connecting = ref(false);
const connected = ref(false);
const connectionError = ref("");
const names = ref<Array<[string, BitnameRecord]>>([]);

const searchResult = ref<{
  name: string;
  nameHash: string;
  found: boolean;
  record: BitnameRecord | null;
} | null>(null);

async function connect(): Promise<void> {
  connecting.value = true;
  connectionError.value = "";
  try {
    names.value = await listBitnames();
    connected.value = true;
  } catch (err) {
    connectionError.value =
      err instanceof Error
        ? err.message
        : "Failed to reach the BitNames node";
  } finally {
    connecting.value = false;
  }
}

function resolve(): void {
  const name = query.value.trim();
  if (!name) return;
  const nameHash = bitnameHashHex(name);
  const hit = names.value.find(([hash]) => hash === nameHash) ?? null;
  searchResult.value = {
    name,
    nameHash,
    found: hit !== null,
    record: hit ? hit[1] : null,
  };
}

function hasRecordFields(record: BitnameRecord | null): boolean {
  if (!record) return false;
  return (
    record.commitment !== null ||
    record.socket_addr_v4 !== null ||
    record.socket_addr_v6 !== null ||
    record.encryption_pubkey !== null ||
    record.signing_pubkey !== null ||
    (record.paymail_fee_sats ?? null) !== null
  );
}

onMounted(() => {
  void connect();
});
</script>

<template>
  <div
    class="space-y-4 rounded-xl border border-gray-800 bg-gray-900 p-5"
    data-test="bitnames-search"
  >
    <h3 class="text-lg font-bold text-white">Resolve a BitName</h3>
    <p class="text-sm text-gray-400">
      Read-only on-chain lookup. Names are stored as hashes on-chain, so the
      resolver hashes your query locally and matches it against the live
      registry — nothing about your query leaves this browser unless it is
      already registered.
    </p>

    <div class="flex flex-wrap items-end gap-3">
      <label class="flex-1 space-y-1">
        <span class="text-sm font-semibold text-gray-200">Name</span>
        <input
          v-model="query"
          type="text"
          class="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-sm text-white placeholder:text-gray-600 focus:border-ecash-500 focus:outline-none"
          placeholder="e.g. sidecoin"
          data-test="bitnames-search-input"
          @keydown.enter="resolve"
        />
      </label>
      <button
        type="button"
        class="rounded-lg bg-ecash-500 px-4 py-2 text-sm font-bold text-gray-950 hover:bg-ecash-400 disabled:opacity-50"
        :disabled="connecting || !connected"
        data-test="bitnames-search-btn"
        @click="resolve"
      >
        {{ connecting ? "Connecting…" : "Resolve" }}
      </button>
    </div>

    <p
      v-if="connected"
      class="text-xs text-gray-500"
      data-test="bitnames-search-status"
    >
      Connected to
      <span class="font-mono">{{ getBitnamesRpcBase() || RPC_DEFAULT }}</span>
      · {{ names.length }} name(s) registered.
    </p>
    <p v-else-if="connectionError" class="text-sm text-red-400">
      {{ connectionError }}
    </p>

    <div
      v-if="searchResult"
      class="space-y-2 rounded-lg bg-gray-950 p-3"
      data-test="bitnames-search-result"
    >
      <p
        v-if="searchResult.found"
        class="text-sm font-semibold text-ecash-400"
        data-test="bitnames-search-registered"
      >
        “{{ searchResult.name }}” is registered.
      </p>
      <p v-else class="text-sm font-semibold text-yellow-400">
        “{{ searchResult.name }}” is not registered (or was never revealed —
        reservations are hidden until registration).
      </p>
      <p class="break-all font-mono text-xs text-gray-400">
        name hash {{ searchResult.nameHash }}
      </p>
      <p v-if="searchResult.record" class="font-mono text-xs text-gray-400">
        seq {{ searchResult.record.seq_id }}
      </p>
      <p
        v-if="searchResult.found && !hasRecordFields(searchResult.record)"
        class="text-sm text-gray-500"
      >
        No records set yet — the owner can attach a profile, address, or
        service record once the record-update flow ships.
      </p>
    </div>

    <p class="text-xs text-gray-500">
      Setting a record value (profile, address, service) is the BitName
      update transaction — not wired yet.
    </p>
  </div>
</template>
