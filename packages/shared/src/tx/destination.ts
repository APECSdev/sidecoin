// packages/shared/src/tx/destination.ts
//
// Bitcoin-destination decoding for the split legs (and any sweep that
// must honor a user-supplied return address).
//
// The fork makes address formats IDENTICAL byte-for-byte on both chains
// (fast-facts 02: "A BTC address is an ECX address and vice versa"),
// so ONE decoder serves both legs. It accepts exactly the three
// standard, unencumbered script formats:
//
//   bech32 P2WPKH (witness v0, "bc1q…")  → 0014{20-byte key hash}
//   base58check P2PKH  ("1…", version 0)  → 76a914{20-byte key hash}88ac
//   base58check P2SH   ("3…", version 5)  → a914{20-byte script hash}87
//
// Legacy P2PKH/P2SH support exists because the BTC RETURN address is
// user-supplied, and many long-held Bitcoin wallets are legacy-only —
// forcing a bc1q destination there would push users toward third-party
// tools (the exact anti-pattern this flow exists to prevent). All three
// formats are standard on both chains, and the destination's format has
// NO effect on replay safety (that is decided by the eCash leg's
// marker + the input outpoints, not the output scripts).
//
// Not accepted: taproot (witness v1+, bech32m), testnet/other HRPs,
// wrong-version base58, bad checksums, non-standard scripts.

import { bech32, base58check } from "@scure/base";
import { sha256 } from "@noble/hashes/sha256";

/** The three destination script formats the split builder can emit. */
export type BitcoinDestinationFormat = "p2wpkh" | "p2pkh" | "p2sh";

/** A decoded, validated destination. */
export interface BitcoinDestination {
  readonly format: BitcoinDestinationFormat;
  /** The destination's scriptPubKey (as on-wire bytes). */
  readonly scriptPubKey: Uint8Array;
}

/** base58check codec (Bitcoin's checksummed base58). */
const b58check = base58check(sha256);

/**
 * Decode a Bitcoin(-fork-shared) destination address into its output
 * script. The bech32 HRP must match `expectedHrp` ("bc" for both
 * mainnets); base58check formats carry no network marker beyond their
 * version byte, which is checked explicitly. Returns null for anything
 * not in the accepted set — callers decide how to phrase the error.
 */
export function decodeBitcoinDestination(
  address: string,
  expectedHrp: string,
): BitcoinDestination | null {
  // --- bech32 P2WPKH (witness v0, 20-byte program) ---
  let bech32Result: { prefix: string; words: number[] } | null = null;
  try {
    bech32Result = bech32.decode(address as `${string}1${string}`);
  } catch {
    bech32Result = null; // not bech32 at all → try base58check below
  }
  if (bech32Result) {
    if (bech32Result.prefix !== expectedHrp) return null; // wrong network
    if (bech32Result.words[0] !== 0) return null; // taproot/other witness v1+
    const program = Uint8Array.from(bech32.fromWords(bech32Result.words.slice(1)));
    if (program.length !== 20) return null; // P2WSH / malformed program
    return {
      format: "p2wpkh",
      scriptPubKey: Uint8Array.from([0x00, 0x14, ...program]),
    };
  }

  // --- base58check legacy: P2PKH (version 0) / P2SH (version 5) ---
  let legacy: Uint8Array | null = null;
  try {
    legacy = b58check.decode(address);
  } catch {
    legacy = null; // bad base58 / bad checksum → garbage
  }
  if (!legacy || legacy.length !== 21) return null;
  if (legacy[0] === 0x00) {
    return {
      format: "p2pkh",
      scriptPubKey: Uint8Array.from([0x76, 0xa9, 0x14, ...legacy.slice(1), 0x88, 0xac]),
    };
  }
  if (legacy[0] === 0x05) {
    return {
      format: "p2sh",
      scriptPubKey: Uint8Array.from([0xa9, 0x14, ...legacy.slice(1), 0x87]),
    };
  }
  return null;
}

/** The on-wire script size (bytes) for each accepted destination format. */
export const DESTINATION_SCRIPT_BYTES: Record<BitcoinDestinationFormat, number> = {
  p2wpkh: 22,
  p2pkh: 25,
  p2sh: 23,
};
