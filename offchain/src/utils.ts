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

/**
 * Picks the UTxOs that cover every token in `assets`, largest amount first.
 * Lovelace is ignored: Lucid's coin selection takes care of it.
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

export {
  validatorSettings,
  bech32ToAddressType,
  keyPairsToAddress,
  clearZeroAssets,
  extractBountyIdTokenUnit,
  selectTokenUtxos,
  cardanoCredentialToCredential,
  cardanoStakingCredToCredential
};
