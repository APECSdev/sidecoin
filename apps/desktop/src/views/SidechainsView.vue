<!-- apps/desktop/src/views/SidechainsView.vue -->
<!--
  Desktop port of the web wallet's SidechainsView (the Platforms hub).
  Kept 1:1 at the port commit: the registry-driven platform grid
  (LAUNCH_SIDECHAINS — the mainnet slot map — merged with the local
  PLATFORMS scaffolds), the featured trio + "More platforms" toggle,
  the status/slot/use-case badges, and the per-slot derived receive
  addresses (Thunder/BitAssets drivechain derivation; no EVM slot
  remains on mainnet). Template re-skinned in Material 3 tokens.

  Deliberately NOT ported yet (each arrives with the item that ports its
  system): the Sidecoin PRO entitlements treatment (ProBadge, locked/
  unlocked card states, the Go PRO banner — entitlements system) and the
  per-card platform-detail links (PlatformDetailView is not ported; the
  links return with it).
-->

<script setup lang="ts">
import { computed, ref, onMounted } from "vue";
import {
  LAUNCH_SIDECHAINS,
  deriveDrivechainAddress,
  deriveEvmAddress,
} from "@sidecoin/shared";
import { loadWallet } from "../keystore";
import { PLATFORMS, getPlatformById } from "../data/platforms";

interface WalletSidechainSummary {
  slot: number | null;
  id: string;
  displayName: string;
  description: string;
  status: string;
}

// Slots for which we can derive a verified receive address from the
// stored mnemonic. Each entry names the derivation scheme to use.
//   9 → Thunder (SLIP-0010 ed25519 + blake3 + base58, slot-independent)
//   4 → BitAssets (same drivechain scheme; signet-pending on mainnet)
// Slots the wallet derives preview addresses for. Slot 88 was
// a once-reserved EVM slot; on MAINNET slot 88 activated as SIDEPOPOT
// (registry 2026-11-29), and Snowside is REMOVED (owner order 2026-11-30)
// and no EVM slot remains — the EVM set is empty until an EVM
// sidechain activates under its own slot. Thunder (9) and
// BitAssets (4, signet-pending) keep their drivechain derivations.
const ADDRESS_DERIVATION_SLOTS = new Set<number>([9, 4]);
const EVM_ADDRESS_SLOTS = new Set<number>([]);

// Featured platforms lead the grid, in this order. Every other registered
// sidechain is rendered under the collapsible "More platforms" section.
const PLATFORM_DISPLAY_PRIORITY: Record<string, number> = {
  // Owner order 2026-12-15: BitNames leads the featured grid, BEFORE
  // Thunder.
  bitnames: 0,
  thunder: 1,
  flush: 2,
  // Owner order 2026-12-15: Hivemind (Truthcoin) joins the featured
  // grid after Flush and AHEAD of zSide.
  truthcoin: 3,
  zside: 4,
};

const sidechains = ref<WalletSidechainSummary[]>([]);
const loading = ref(true);
const error = ref<string | null>(null);

// Per-slot derived receive address (one per sidechain with a derivation
// scheme). Keyed by slot so each derivable sidechain displays its own
// addresses instead of sharing a single L2 address string.
const derivedAddresses = ref<Record<number, string>>({});
const addressError = ref("");
const copiedSlot = ref<number | null>(null);

function byDisplayPriority(
  a: { sidechain: WalletSidechainSummary; index: number },
  b: { sidechain: WalletSidechainSummary; index: number },
): number {
  const aPriority = PLATFORM_DISPLAY_PRIORITY[a.sidechain.id] ?? 100 + a.index;
  const bPriority = PLATFORM_DISPLAY_PRIORITY[b.sidechain.id] ?? 100 + b.index;
  return aPriority - bPriority;
}

// Featured grid: only the platforms named in PLATFORM_DISPLAY_PRIORITY.
const featuredSidechains = computed(() => {
  return sidechains.value
    .map((sidechain, index) => ({ sidechain, index }))
    .filter((entry) => entry.sidechain.id in PLATFORM_DISPLAY_PRIORITY)
    .sort(byDisplayPriority)
    .map((entry) => entry.sidechain);
});

// Everything else — revealed by the "More platforms" toggle.
const moreSidechains = computed(() => {
  return sidechains.value
    .map((sidechain, index) => ({ sidechain, index }))
    .filter((entry) => !(entry.sidechain.id in PLATFORM_DISPLAY_PRIORITY))
    .sort(byDisplayPriority)
    .map((entry) => entry.sidechain);
});

const showMore = ref(false);

// The grid renders the featured platforms, then appends the remainder once
// the "More platforms" toggle is expanded. A single grid keeps the card
// markup from being duplicated.
const visibleSidechains = computed(() =>
  showMore.value
    ? [...featuredSidechains.value, ...moreSidechains.value]
    : featuredSidechains.value,
);

onMounted(async () => {
  const wallet = loadWallet();
  if (wallet) {
    try {
      derivedAddresses.value = deriveAddresses(wallet.mnemonic);
    } catch (e) {
      console.error("[SidechainsView] Failed to derive sidechain addresses:", e);
      addressError.value =
        "Unable to derive a sidechain address from the stored key.";
    }
  }

  // The platform grid is driven by the CANONICAL sidechain registry
  // (@sidecoin/shared LAUNCH_SIDECHAINS — the mainnet slot map, verified
  // against the live mainnet drivechain index 2026-11-29), merged with the
  // local PLATFORMS scaffolds for detail copy. The old adapter
  // getSidechains() call served the stale test-network chain list and is
  // gone; the registry is static, so there is no network failure path.
  sidechains.value = mergePlatformSidechains(LAUNCH_SIDECHAINS);
  loading.value = false;
});

/**
 * Derive a verified receive address for every slot that has a derivation
 * scheme wired up (Thunder/BitAssets drivechain).
 *
 * Each scheme uses its own index convention:
 *   Thunder / BitAssets: index 1 (get_new_address starts at 1)

 */
function deriveAddresses(mnemonic: string): Record<number, string> {
  const out: Record<number, string> = {};
  for (const slot of ADDRESS_DERIVATION_SLOTS) {
    try {
      if (EVM_ADDRESS_SLOTS.has(slot)) {
        out[slot] = deriveEvmAddress(mnemonic, 0);
      } else {
        out[slot] = deriveDrivechainAddress(mnemonic, 1);
      }
    } catch (e) {
      console.error(`[SidechainsView] Failed to derive address for slot ${slot}:`, e);
    }
  }
  return out;
}

function mergePlatformSidechains(
  registrySidechains: readonly {
    slot: number | null;
    id: string;
    displayName: string;
    description: string;
    status: string;
  }[],
): WalletSidechainSummary[] {
  const byId = new Map<string, WalletSidechainSummary>();

  for (const sidechain of registrySidechains) {
    byId.set(sidechain.id, sidechain);
  }

  for (const platform of PLATFORMS) {
    if (!byId.has(platform.id)) {
      byId.set(platform.id, {
        slot: platform.slot,
        id: platform.id,
        displayName: platform.displayName,
        description: platform.description,
        status: platform.status,
      });
    }
  }

  return Array.from(byId.values());
}

function isVerified(slot: number | null): boolean {
  return slot != null && ADDRESS_DERIVATION_SLOTS.has(slot) && derivedAddresses.value[slot] != null && derivedAddresses.value[slot] !== "";
}

/**
 * Look up the derived receive address for a slot (or empty string).
 * Used in the template so a null slot never reaches the index lookup.
 */
function addressFor(slot: number | null): string {
  if (slot == null) return "";
  return derivedAddresses.value[slot] ?? "";
}

function platformUseCase(id: string): string {
  return getPlatformById(id)?.primaryUseCase ?? "Platform";
}

function platformTagline(id: string): string {
  return getPlatformById(id)?.tagline ?? "";
}

function platformStatusLabel(status: string): string {
  if (status === "active") return "Active";
  if (status === "coming soon") return "Coming Soon";
  return "Proposed";
}

function slotLabel(slot: number | null): string {
  return slot == null ? "Slot TBD" : `Slot ${slot}`;
}

async function copyAddress(slot: number | null) {
  if (slot == null) return;
  const addr = derivedAddresses.value[slot];
  if (!addr) return;
  try {
    await navigator.clipboard.writeText(addr);
    copiedSlot.value = slot;
    setTimeout(() => {
      copiedSlot.value = null;
    }, 2000);
  } catch (e) {
    console.error("[SidechainsView] Failed to copy:", e);
  }
}
</script>

<template>
  <div>
    <section class="mb-6 rounded-medium border border-outline-variant bg-surface-container p-5">
      <div class="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
        <div>
          <p class="text-label-large uppercase tracking-widest text-primary">
            Drivechains Financial Hub
          </p>
          <h2 class="mt-1 text-headline-medium font-medium text-on-surface">Platforms</h2>
          <p class="mt-2 max-w-3xl text-body-medium text-on-surface-variant">
            Every registered Drivechain platform — the free L2L sidechains,
            the community proposals, and the live mainnet slot map, straight
            from the canonical sidechain registry.
          </p>
        </div>
      </div>
    </section>

    <div
      v-if="addressError"
      class="mb-4 rounded-medium border border-outline-variant bg-tertiary-container p-3 text-body-small text-on-tertiary-container"
    >
      {{ addressError }}
    </div>

    <div v-if="loading" class="text-body-medium text-on-surface-variant">Loading platforms…</div>

    <div
      v-else-if="error"
      class="rounded-medium border border-error/40 bg-error-container/40 p-4 text-on-error-container"
    >
      <p class="text-title-small">Error loading platforms</p>
      <p class="mt-1 text-body-medium">{{ error }}</p>
    </div>

    <div v-else class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <div
        v-for="sc in visibleSidechains"
        :key="sc.id"
        class="rounded-medium border border-outline-variant bg-surface-container p-4"
      >
        <div class="flex items-start justify-between gap-3">
          <div>
            <h3 class="text-title-medium font-medium text-on-surface">{{ sc.displayName }}</h3>
            <p class="mt-1 text-body-small text-on-surface-variant">{{ platformTagline(sc.id) }}</p>
          </div>

          <div class="flex shrink-0 flex-col items-end gap-2">
            <span
              class="rounded-full px-2 py-0.5 text-label-small"
              :class="
                sc.status === 'active'
                  ? 'bg-primary-container text-on-primary-container'
                  : 'bg-surface-container-highest text-on-surface-variant'
              "
            >
              {{ platformStatusLabel(sc.status) }}
            </span>
          </div>
        </div>

        <p class="mt-3 text-body-medium text-on-surface-variant">{{ sc.description }}</p>

        <div class="mt-3 flex items-center justify-between">
          <p class="font-mono text-body-small text-on-surface-variant">{{ slotLabel(sc.slot) }}</p>
          <span class="rounded-full bg-surface-container-highest px-2 py-0.5 text-label-small text-on-surface-variant">
            {{ platformUseCase(sc.id) }}
          </span>
        </div>

        <div
          v-if="isVerified(sc.slot)"
          class="mt-3 border-t border-outline-variant pt-3"
        >
          <p class="mb-1 text-body-small text-on-surface-variant">Your Receive Address</p>
          <p class="break-all font-mono text-body-small text-primary">
            {{ addressFor(sc.slot) }}
          </p>
          <button
            class="m3-state mt-2 rounded-full border border-outline px-3 py-1 text-label-medium text-primary"
            @click="copyAddress(sc.slot)"
          >
            {{ copiedSlot === sc.slot ? "Copied ✓" : "Copy Address" }}
          </button>
        </div>
      </div>
    </div>

    <div v-if="!loading && !error && moreSidechains.length > 0" class="mt-4">
      <button
        class="m3-state rounded-full border border-outline px-3 py-2 text-label-large text-primary"
        @click="showMore = !showMore"
      >
        {{ showMore ? "Show fewer platforms" : `More platforms (${moreSidechains.length})` }}
      </button>
    </div>
  </div>
</template>
