import { creationFee, rewardFee } from "./constants";
import { Address } from "./types";
import dotenv from "dotenv";
import {
  Addresses,
  Assets,
  Credential,
  Lucid,
  Network,
  Utxo,
  fromUnit
} from "@spacebudz/lucid";
import {
  CardanoAddressPaymentCredential,
  CardanoAddressStakeCredential
} from "./plutus";

dotenv.config();

function validatorSettings(githoneyAddr: string) {
  console.log("validatorSettings", githoneyAddr);
  return {
    githoneyAddress: bech32ToAddressType(githoneyAddr),
    creationFee: creationFee,
    rewardFee: rewardFee
  };
}

function bech32ToAddressType(addr: string): Address {
  const addressDetails = Addresses.inspect(addr);
  if (!addressDetails.payment) {
    throw new Error("Invalid address");
  }
  return {
    paymentCredential: {
      VerificationKey: [addressDetails.payment.hash]
    },
    stakeCredential: addressDetails.delegation
      ? {
          Inline: [
            {
              VerificationKey: [addressDetails.delegation.hash]
            }
          ]
        }
      : null
  };
}

function cardanoCredentialToCredential(
  credential: CardanoAddressPaymentCredential
): Credential {
  let hash: string;
  if ("VerificationKey" in credential) {
    hash = (credential.VerificationKey as [string])[0];
  } else {
    hash = (
      (credential as unknown as { Script: [string] }).Script as [string]
    )[0];
  }
  return Addresses.keyHashToCredential(hash);
}

function cardanoStakingCredToCredential(
  credential: CardanoAddressStakeCredential
) {
  if ("Inline" in credential) {
    return cardanoCredentialToCredential(credential.Inline[0]);
  } else {
    throw new Error("Invalid credential");
  }
}

/**
 * Obtiene el hash del paymentCredential, sea VerificationKey o Script.
 * @param paymentCredential Credential de pago.
 * @returns El hash como string.
 */
function keyPairsToAddress(network: Network, cardanoAddress: Address): string {
  return Addresses.credentialToAddress(
    network,
    cardanoCredentialToCredential(cardanoAddress.paymentCredential),
    cardanoAddress.stakeCredential
      ? cardanoStakingCredToCredential(cardanoAddress.stakeCredential)
      : undefined
  );
}

function clearZeroAssets(assets: Assets): Assets {
  const keys = Object.keys(assets);
  for (let k = 0; k < keys.length; k++) {
    if (assets[keys[k]] === BigInt(0)) {
      delete assets[keys[k]];
    }
  }
  return assets;
}

function extractBountyIdTokenUnit(
  assets: Assets,
  mintingPolicyid: string
): string {
  let bountyIdTokenUnit = "";
  Object.keys(assets).forEach((unit) => {
    if (mintingPolicyid === fromUnit(unit).policyId) {
      bountyIdTokenUnit = unit;
    }
  });
  return bountyIdTokenUnit;
}

// ADA kept aside, beyond the deposit, for the change output, the fees and the
// minimum ADA of the bounty output.
const SPARE_LOVELACE = 10_000_000n;
// The same when the ADA comes from UTxOs with tokens. It is lower because their
// tokens go to the change, and too many don't fit in a transaction.
const SPARE_LOVELACE_WITH_TOKENS = 3_000_000n;
// The protocol's price for each byte of an output (`coinsPerUtxoByte`).
const LOVELACE_PER_BYTE = 4_310n;
// What an input adds to the size of a transaction, approximately.
const INPUT_BYTES = 40;

/**
 * The bytes that the tokens in `assets` add to an output. A flat size per token
 * would be several times too much for small NFTs of one policy.
 * @param assets The assets of the output.
 * @returns The bytes, 0 if `assets` holds no token.
 */
function tokenBytes(assets: Assets): number {
  // Bytes of a CBOR integer, or of the header of a string of length `n`.
  const headSize = (n: bigint) =>
    n < 24n ? 1 : n < 1n << 8n ? 2 : n < 1n << 16n ? 3 : n < 1n << 32n ? 5 : 9;
  const policies = new Set<string>();
  let bytes = 0;
  for (const [unit, amount] of Object.entries(assets)) {
    if (unit === "lovelace") continue;
    const { policyId } = fromUnit(unit);
    policies.add(policyId);
    const nameSize = (unit.length - policyId.length) / 2;
    bytes += nameSize + headSize(BigInt(nameSize)) + headSize(amount);
  }
  // Each policy adds its 28-byte ID and up to 6 bytes of headers.
  return bytes + 34 * policies.size;
}

/**
 * Picks the UTxOs that cover every token in `assets`, largest amount first.
 * Lovelace is ignored: `selectDepositUtxos` adds the ADA.
 * @param utxos The UTxOs to pick from.
 * @param assets The assets to cover.
 * @returns The picked UTxOs, empty if `assets` holds no token.
 */
function selectTokenUtxos(utxos: Utxo[], assets: Assets): Utxo[] {
  const selected = new Set<Utxo>();
  for (const [unit, amount] of Object.entries(assets)) {
    if (unit === "lovelace") continue;
    const amountIn = (utxo: Utxo) => utxo.assets[unit] ?? 0n;
    let covered = [...selected].reduce((sum, u) => sum + amountIn(u), 0n);
    const candidates = utxos
      .filter((utxo) => amountIn(utxo) > 0n && !selected.has(utxo))
      .sort((a, b) => Number(amountIn(b) - amountIn(a)));
    for (const utxo of candidates) {
      if (covered >= amount) break;
      selected.add(utxo);
      covered += amountIn(utxo);
    }
    if (covered < amount) {
      throw new Error(
        `Not enough of token ${unit} in the wallet: ${covered} of ${amount}`
      );
    }
  }
  return [...selected];
}

/**
 * Picks the wallet inputs of a deposit that has tokens: the UTxOs that cover
 * the tokens, and enough ADA for Lucid to balance in one round. When it needs
 * another round after running the script, Lucid can leave out the collateral.
 * The UTxOs that give the most ADA for their size go first.
 * @param utxos The wallet's UTxOs.
 * @param deposit The assets to deposit.
 * @returns The picked UTxOs, empty if `deposit` holds no token.
 */
function selectDepositUtxos(utxos: Utxo[], deposit: Assets): Utxo[] {
  const selected = selectTokenUtxos(utxos, deposit);
  if (selected.length === 0) return [];

  // The ADA of a UTxO beyond what its tokens need in the change.
  const spareLovelace = ({ assets }: Utxo) =>
    (assets.lovelace ?? 0n) - LOVELACE_PER_BYTE * BigInt(tokenBytes(assets));
  const sparePerByte = (utxo: Utxo) =>
    Number(spareLovelace(utxo)) / (INPUT_BYTES + tokenBytes(utxo.assets));
  let spare =
    selected.reduce((sum, utxo) => sum + spareLovelace(utxo), 0n) -
    (deposit.lovelace ?? 0n);
  const candidates = utxos
    .filter((utxo) => !selected.includes(utxo) && spareLovelace(utxo) > 0n)
    .sort((a, b) => sparePerByte(b) - sparePerByte(a));
  for (const utxo of candidates) {
    const hasTokens = tokenBytes(utxo.assets) > 0;
    if (spare >= (hasTokens ? SPARE_LOVELACE_WITH_TOKENS : SPARE_LOVELACE)) {
      continue;
    }
    selected.push(utxo);
    spare += spareLovelace(utxo);
  }
  // Lucid looks up the datum of any input with a datum hash, and fails if it was
  // never published. Inputs from a wallet don't need it.
  return selected.map((utxo) =>
    utxo.datumHash ? { ...utxo, datumHash: undefined, datum: undefined } : utxo
  );
}

export {
  validatorSettings,
  bech32ToAddressType,
  keyPairsToAddress,
  clearZeroAssets,
  extractBountyIdTokenUnit,
  selectDepositUtxos,
  selectTokenUtxos,
  cardanoCredentialToCredential,
  cardanoStakingCredToCredential
};
