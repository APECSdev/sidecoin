<!--
  apps/web/src/components/connect/ConnectFlow.vue

  The live eCash Connect surface for sidecoin.app/connect.

  Contract (documented in EIP-1337, Reference implementations —
  github.com/APECSdev/ecash-connect):
    GET  /v1/connect/offer   -> { "uri": "ecashconnect://connect?v=1&domain=…&path=…&proto=https&chal=…&cookie=…&name=…", "cookie": "…", "expiresAt": "ISO-8601" }
    GET  /v1/connect/status?cookie=…  -> { "status": "pending" } | { "status": "connected", "pubkey": "<hex>", "npub": "<npub>" } | { "status": "expired" }

  The Sidecoin Android wallet scans the QR, signs the domain-bound challenge
  with its NIP-06 key, and responds DIRECTLY to the platform (NexID-style),
  bypassing this browser entirely. This page only polls for the result.

  Graceful degradation: until the sidecoin-api connect routes ship, the
  offer fetch fails and the component shows the SPEC'S EXAMPLE offer QR —
  clearly labelled as a demo — so the page is genuinely useful the moment
  the backend lands, and honest until then.
-->
<template>
  <div
    class="mx-auto max-w-xl rounded-2xl border border-gray-800 bg-gray-950 p-8 shadow-2xl"
    data-testid="connect-flow"
  >
    <!-- ── Loading ─────────────────────────────────────── -->
    <div v-if="phase === 'loading'" class="py-16 text-center">
      <p class="text-sm text-gray-400">Preparing your connect code…</p>
    </div>

    <!-- ── Pending: show the offer QR ───────────────────── -->
    <div v-else-if="phase === 'pending'" class="text-center">
      <h2 class="text-xl font-bold text-white">Scan with your Sidecoin app</h2>
      <p class="mt-1 text-sm text-gray-400">
        Open Sidecoin on your phone → tap Connect → point the camera here.
      </p>
      <div
        class="mx-auto mt-6 w-fit rounded-2xl border border-ecash-600 bg-ecash-50 p-5"
      >
        <QrCode
          :value="offerUri ?? ''"
          :size="280"
          level="M"
          background="#f0fdf4"
          foreground="#030712"
        />
      </div>
      <p class="mt-4 text-sm text-gray-500">
        Connecting to
        <span class="font-mono text-gray-300">sidecoin.app</span> as your
        eCash Identity. The code is single-use and expires with this session.
      </p>
      <p v-if="errorMsg" class="mt-2 text-sm text-amber-400">{{ errorMsg }}</p>
    </div>

    <!-- ── Connected ───────────────────────────────────── -->
    <div v-else-if="phase === 'connected'" class="text-center">
      <p class="text-4xl">✅</p>
      <h2 class="mt-3 text-xl font-bold text-white">Wallet connected</h2>
      <p class="mt-1 text-sm text-gray-400">
        This session is now bound to your eCash Identity:
      </p>
      <code
        class="mt-3 block break-all rounded-lg border border-gray-800 bg-gray-900 px-3 py-2 font-mono text-sm text-ecash-300"
        >{{ npub ?? "" }}</code
      >
      <a
        href="/pro"
        class="mt-6 inline-block rounded-lg bg-ecash-600 px-6 py-3 text-sm font-semibold text-white no-underline transition-colors hover:bg-ecash-500 hover:no-underline"
        >Continue to Sidecoin PRO →</a
      >
    </div>

    <!-- ── Expired ─────────────────────────────────────── -->
    <div v-else-if="phase === 'expired'" class="text-center">
      <h2 class="text-xl font-bold text-white">Code expired</h2>
      <p class="mt-1 text-sm text-gray-400">
        Connect codes are single-use. Get a fresh one and scan again.
      </p>
      <button
        type="button"
        class="mt-5 rounded-lg border border-ecash-500/60 bg-ecash-950/40 px-6 py-3 text-sm font-semibold text-ecash-200 transition-colors hover:bg-ecash-900/60"
        @click="requestOffer"
      >
        Get a new code
      </button>
    </div>

    <!-- ── Unavailable: backend not shipped yet ────────── -->
    <div v-else class="text-center">
      <h2 class="text-xl font-bold text-white">eCash Connect preview</h2>
      <p class="mt-1 text-sm text-gray-400">
        Live connect sessions begin with the next Sidecoin app release. This is
        the spec's example offer — the exact code the app will scan:
      </p>
      <div
        class="mx-auto mt-6 w-fit rounded-2xl border border-ecash-600 bg-ecash-50 p-5"
      >
        <QrCode
          :value="EXAMPLE_URI"
          :size="280"
          level="M"
          background="#f0fdf4"
          foreground="#030712"
        />
      </div>
      <p class="mt-4 text-sm text-gray-500">
        How it works &amp; open review:
        <a
          href="/ecash-connect"
          class="text-ecash-300 underline hover:text-ecash-200"
          >sidecoin.app/ecash-connect</a
        >
      </p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import QrCode from "qrcode.vue";

type Phase = "loading" | "pending" | "connected" | "expired" | "unavailable";

/**
 * The spec's canonical example offer — MUST stay byte-identical to the
 * example documented in EIP-1337 §3 (and to the example QR asset).
 */
const EXAMPLE_URI =
  "ecashconnect://connect?v=1&domain=sidecoin.app&path=/v1/connect&proto=https&chal=Xk3vLpQ7RdN2mWz9YbTfHcJ5sGaEuVi1&cookie=1e0f2d3c4b5a69788796a5b4c3d2e1f0&name=Sidecoin%20PRO";

const phase = ref<Phase>("loading");
const offerUri = ref<string | null>(null);
const cookie = ref<string>("");
const expiresAt = ref<number | null>(null);
const npub = ref<string | null>(null);
const errorMsg = ref<string | null>(null);

let pollTimer: ReturnType<typeof setInterval> | null = null;
let pollInFlight = false;

function stopPolling(): void {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

/** Fetch a fresh connect offer from the platform. */
async function requestOffer(): Promise<void> {
  phase.value = "loading";
  errorMsg.value = null;
  stopPolling();

  try {
    const res = await fetch("/v1/connect/offer", {
      headers: { accept: "application/json" },
    });
    if (!res.ok) {
      // No live backend yet (or transient failure) -> honest preview state.
      phase.value = "unavailable";
      return;
    }
    const body = (await res.json()) as {
      uri?: string;
      cookie?: string;
      expiresAt?: string;
    };
    if (typeof body.uri !== "string" || typeof body.cookie !== "string") {
      phase.value = "unavailable";
      return;
    }
    offerUri.value = body.uri;
    cookie.value = body.cookie;
    expiresAt.value =
      typeof body.expiresAt === "string"
        ? Date.parse(body.expiresAt)
        : null;
    if (Number.isNaN(expiresAt.value)) expiresAt.value = null;
    phase.value = "pending";
    pollTimer = setInterval(pollStatus, 2500);
  } catch {
    phase.value = "unavailable";
  }
}

/** Poll the platform for the wallet's response. */
async function pollStatus(): Promise<void> {
  if (pollInFlight || cookie.value === "") return;
  pollInFlight = true;

  try {
    const url = `/v1/connect/status?cookie=${encodeURIComponent(cookie.value)}`;
    const res = await fetch(url, { headers: { accept: "application/json" } });
    if (!res.ok) return;
    const body = (await res.json()) as {
      status?: string;
      pubkey?: string;
      npub?: string;
    };

    if (body.status === "connected") {
      npub.value = typeof body.npub === "string" ? body.npub : null;
      phase.value = "connected";
      stopPolling();
    } else if (body.status === "expired") {
      phase.value = "expired";
      stopPolling();
    } else if (
      expiresAt.value !== null &&
      Date.now() > expiresAt.value
    ) {
      phase.value = "expired";
      stopPolling();
    }
  } catch {
    // Transient network error: keep polling silently.
  } finally {
    pollInFlight = false;
  }
}

onMounted(() => {
  void requestOffer();
});

onBeforeUnmount(() => {
  stopPolling();
});
</script>
