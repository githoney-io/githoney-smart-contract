import { describe, it } from "mocha";
import {
  Assets,
  Emulator,
  fromText,
  Lucid,
  OutRef,
  toUnit,
  Utxo
} from "@spacebudz/lucid";
import {
  deployUtxo,
  newAssign,
  newBounty,
  newMerge,
  signAndSubmit
} from "../utils";
import {
  ACCOUNT_0,
  ACCOUNT_ADMIN,
  ACCOUNT_GITHONEY,
  bounty_id,
  emulator,
  tokenAUnit,
  lucid,
  tokens,
  ACCOUNT_MANTAINER
} from "../emulatorConfig";
import { addRewards } from "../../src/operations/bounties/addRewards";
import { createBounty } from "../../src/operations/bounties/create";
import { deploySettings } from "../../src/operations/settings/deploy";
import { expect } from "chai";
import logger from "../../src/logger";

describe("Add Rewards tests", async () => {
  it("Add Rewards with same token", async () => {
    const { settingsUtxo } = await deployUtxo(lucid);
    const createTxIdId = await newBounty(lucid, settingsUtxo);

    const bountyOutRef: OutRef = { txHash: createTxIdId, outputIndex: 0 };
    const reward = {
      lovelace: 50n
    };
    const addRewardsTx = await addRewards(
      settingsUtxo,
      bountyOutRef,
      ACCOUNT_0.address,
      reward,
      lucid
    );
    emulator.awaitBlock(3);

    lucid.selectWalletFromSeed(ACCOUNT_0.seedPhrase);
    await signAndSubmit(lucid, addRewardsTx);
  });

  it("Add Rewards with different token", async () => {
    const { settingsUtxo } = await deployUtxo(lucid);
    const createTxIdId = await newBounty(lucid, settingsUtxo);

    const bountyOutRef: OutRef = { txHash: createTxIdId, outputIndex: 0 };
    const reward = {
      [tokenAUnit]: 75n
    };
    const addRewardsTx = await addRewards(
      settingsUtxo,
      bountyOutRef,
      ACCOUNT_0.address,
      reward,
      lucid
    );
    emulator.awaitBlock(3);

    lucid.selectWalletFromSeed(ACCOUNT_0.seedPhrase);
    await signAndSubmit(lucid, addRewardsTx);
  });

  it("Add Rewards with already merged bounty", async () => {
    const { settingsUtxo } = await deployUtxo(lucid);
    try {
      const createTxId = await newBounty(lucid, settingsUtxo);
      const createOutRef: OutRef = { txHash: createTxId, outputIndex: 0 };

      const assignTxId = await newAssign(lucid, createOutRef, settingsUtxo);
      const assignOutRef: OutRef = { txHash: assignTxId, outputIndex: 0 };

      const mergeTxId = await newMerge(lucid, assignOutRef, settingsUtxo);
      const mergeOutRef: OutRef = { txHash: mergeTxId, outputIndex: 0 };

      const reward = {
        [tokenAUnit]: 75n
      };
      await addRewards(
        settingsUtxo,
        mergeOutRef,
        ACCOUNT_0.address,
        reward,
        lucid
      );
    } catch (e) {
      const error = e as Error;
      logger.error(error.message);
      expect(error.message).to.equal("Bounty already merged");
    }
  });

  it("Add Rewards With too many assets", async () => {
    const { settingsUtxo } = await deployUtxo(lucid);
    const createTxIdId = await newBounty(lucid, settingsUtxo);

    const bountyOutRef: OutRef = { txHash: createTxIdId, outputIndex: 0 };
    const reward: Assets = {
      lovelace: 50n
    };
    tokens.forEach((token) => {
      reward[toUnit(token.policy_id, fromText(token.asset_name))] = 1000n;
    });
    try {
      await addRewards(
        settingsUtxo,
        bountyOutRef,
        ACCOUNT_MANTAINER.address,
        reward,
        lucid
      );
    } catch (e) {
      const error = e as Error;
      logger.error(error.message);
      expect(error.message).to.equal("Too many assets, max 15");
    }
  });

  describe("Token inputs from the sponsor's wallet", () => {
    const tokenBUnit = toUnit(tokens[0].policy_id, fromText("tokenB"));
    const adaOnlyUtxos: Assets[] = Array.from({ length: 12 }, () => ({
      lovelace: 10_000_000n
    }));

    // Each entry of `sponsorUtxos` is one UTxO at the sponsor's address.
    const bountyWithSponsor = async (
      bountyRewards: Assets,
      sponsorUtxos: Assets[]
    ) => {
      const testEmulator = new Emulator([
        ACCOUNT_GITHONEY,
        ACCOUNT_MANTAINER,
        {
          address: ACCOUNT_MANTAINER.address,
          assets: { lovelace: 10_000_000n, ...bountyRewards }
        },
        ...sponsorUtxos.map((assets) => ({
          address: ACCOUNT_0.address,
          assets
        }))
      ]);
      const testLucid = new Lucid({ provider: testEmulator });
      const submit = async (cbor: string, seedPhrase: string) => {
        testLucid.selectWalletFromSeed(seedPhrase);
        const signed = await (await testLucid.fromTx(cbor)).sign().commit();
        const txHash = await signed.submit();
        testEmulator.awaitBlock(3);
        const [utxo] = await testLucid.utxosByOutRef([
          { txHash, outputIndex: 0 }
        ]);
        return utxo;
      };

      const { cbor } = await deploySettings(
        ACCOUNT_GITHONEY.address,
        testLucid
      );
      const settingsUtxo = await submit(cbor, ACCOUNT_GITHONEY.seedPhrase);
      const createTx = await createBounty(
        settingsUtxo,
        ACCOUNT_MANTAINER.address,
        ACCOUNT_ADMIN.address,
        bountyRewards,
        BigInt(Date.now() + 1000 * 60 * 60 * 24 * 2),
        bounty_id,
        testLucid
      );
      const bountyUtxo = await submit(createTx, ACCOUNT_MANTAINER.seedPhrase);

      const deposit = async (rewards: Assets): Promise<Utxo> =>
        submit(
          await addRewards(
            settingsUtxo,
            bountyUtxo,
            ACCOUNT_0.address,
            rewards,
            testLucid
          ),
          ACCOUNT_0.seedPhrase
        );
      return { bountyUtxo, deposit };
    };

    const plus = (assets: Assets, added: Assets): Assets => {
      const total = { ...assets };
      Object.entries(added).forEach(([unit, amount]) => {
        total[unit] = (total[unit] ?? 0n) + amount;
      });
      return total;
    };

    [1n, 50n, 100n].forEach((amount) => {
      it(`Add Rewards of ${amount} when the bounty already holds 100`, async () => {
        const { bountyUtxo, deposit } = await bountyWithSponsor(
          { [tokenAUnit]: 100n },
          [{ lovelace: 1_200_000n, [tokenAUnit]: 1_000n }, ...adaOnlyUtxos]
        );
        const reward = { [tokenAUnit]: amount };
        const newBountyUtxo = await deposit(reward);
        expect(newBountyUtxo.assets).to.deep.equal(
          plus(bountyUtxo.assets, reward)
        );
      });
    });

    it("Add Rewards that need two token UTxOs", async () => {
      const { bountyUtxo, deposit } = await bountyWithSponsor(
        { [tokenAUnit]: 100n },
        [
          { lovelace: 1_200_000n, [tokenAUnit]: 30n },
          { lovelace: 1_200_000n, [tokenAUnit]: 40n },
          ...adaOnlyUtxos
        ]
      );
      const reward = { [tokenAUnit]: 60n };
      const newBountyUtxo = await deposit(reward);
      expect(newBountyUtxo.assets).to.deep.equal(
        plus(bountyUtxo.assets, reward)
      );
    });

    it("Add Rewards of two tokens held in one UTxO", async () => {
      const { bountyUtxo, deposit } = await bountyWithSponsor(
        { [tokenAUnit]: 100n, [tokenBUnit]: 100n },
        [
          { lovelace: 1_300_000n, [tokenAUnit]: 80n, [tokenBUnit]: 90n },
          ...adaOnlyUtxos
        ]
      );
      const reward = { [tokenAUnit]: 70n, [tokenBUnit]: 60n };
      const newBountyUtxo = await deposit(reward);
      expect(newBountyUtxo.assets).to.deep.equal(
        plus(bountyUtxo.assets, reward)
      );
    });

    it("Add Rewards with not enough of the token", async () => {
      const { deposit } = await bountyWithSponsor({ [tokenAUnit]: 100n }, [
        { lovelace: 1_200_000n, [tokenAUnit]: 30n },
        ...adaOnlyUtxos
      ]);
      let message = "";
      try {
        await deposit({ [tokenAUnit]: 31n });
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).to.contain("Not enough").and.to.contain(tokenAUnit);
    });
  });
});
