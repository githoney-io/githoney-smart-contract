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
import { selectDepositUtxos } from "../../src/utils";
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

    // The out refs of the collateral inputs (key 13 of the transaction body).
    const collateralOf = (cbor: string): string[] => {
      const [, count, items] =
        cbor.match(
          /0dd901028([1-3])((?:825820[0-9a-f]{64}(?:[01][0-9a-f]|18[0-9a-f]{2}))+)/
        ) ?? [];
      const refs =
        items?.match(/825820[0-9a-f]{64}(?:18[0-9a-f]{2}|[01][0-9a-f])/g) ?? [];
      return refs.slice(0, Number(count ?? 0));
    };

    // Each entry of `sponsorUtxos` is one UTxO at the sponsor's address.
    const bountyWithSponsor = async (
      bountyRewards: Assets,
      sponsorUtxos: Assets[],
      sponsorDatumHash?: string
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
          assets,
          outputData: sponsorDatumHash ? { Hash: sponsorDatumHash } : undefined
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

      // The emulator accepts a script transaction without collateral, and a node
      // doesn't, so every deposit checks it here.
      const buildDeposit = async (rewards: Assets): Promise<string> => {
        const depositTx = await addRewards(
          settingsUtxo,
          bountyUtxo,
          ACCOUNT_0.address,
          rewards,
          testLucid
        );
        expect(collateralOf(depositTx), "collateral inputs").to.not.be.empty;
        return depositTx;
      };
      const deposit = async (rewards: Assets): Promise<Utxo> =>
        submit(await buildDeposit(rewards), ACCOUNT_0.seedPhrase);
      return { bountyUtxo, buildDeposit, deposit, testEmulator, testLucid };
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

    const manyTokens = (count: number): Assets =>
      Object.fromEntries(
        Array.from({ length: count }, (_, i) => [
          toUnit(
            tokens[0].policy_id.slice(0, -2) + (10 + i),
            fromText(`nft${i}`)
          ),
          1n
        ])
      );
    const nftsOfOnePolicy = (count: number): Assets =>
      Object.fromEntries(
        Array.from({ length: count }, (_, i) => [
          toUnit(tokens[0].policy_id.slice(0, -2) + "00", fromText(`nft${i}`)),
          1n
        ])
      );
    // NFTs that differ between groups, so that they add up in the change.
    const nfts = (
      group: number,
      count: number,
      policies: number,
      nameBytes: number
    ): Assets =>
      Object.fromEntries(
        Array.from({ length: count }, (_, i) => [
          (group * 1_000 + (i % policies)).toString(16).padStart(56, "0") +
            i.toString(16).padStart(nameBytes * 2, "0"),
          1n
        ])
      );
    // Little ADA to spare in each, and too many tokens for one transaction.
    const tokenHeavyWallet: Assets[] = [
      { lovelace: 3_000_000n, [tokenAUnit]: 1_000n },
      ...Array.from({ length: 8 }, (_, i) => ({
        lovelace: 11_590_000n,
        ...nfts(i, 60, 60, 5)
      }))
    ];
    const depositShapes: {
      name: string;
      bounty?: Assets;
      wallet: Assets[];
      reward: Assets;
    }[] = [
      {
        name: "a token UTxO that pays for all but the script fee",
        wallet: [
          { lovelace: 1_500_000n, [tokenAUnit]: 1_000n },
          ...adaOnlyUtxos
        ],
        reward: { [tokenAUnit]: 50n }
      },
      {
        name: "a large ADA UTxO that also holds the token",
        wallet: [
          { lovelace: 1_500_000n, [tokenAUnit]: 1_000n },
          { lovelace: 500_000_000n, [tokenAUnit]: 60n },
          ...adaOnlyUtxos
        ],
        reward: { [tokenAUnit]: 50n }
      },
      {
        name: "ADA and all of the token, leaving little ADA",
        wallet: [{ lovelace: 3_000_000n, [tokenAUnit]: 100n }, ...adaOnlyUtxos],
        reward: { lovelace: 2_000_000n, [tokenAUnit]: 100n }
      },
      {
        name: "all of the token",
        wallet: [{ lovelace: 1_200_000n, [tokenAUnit]: 100n }, ...adaOnlyUtxos],
        reward: { [tokenAUnit]: 100n }
      },
      {
        name: "a token UTxO with many other tokens",
        wallet: [
          { lovelace: 15_525_000n, [tokenAUnit]: 1_000n, ...manyTokens(85) },
          ...adaOnlyUtxos
        ],
        reward: { [tokenAUnit]: 50n }
      },
      {
        name: "the wallet's other ADA beside many NFTs",
        wallet: [
          { lovelace: 3_000_000n, [tokenAUnit]: 100n },
          { lovelace: 10_000_000n, ...nftsOfOnePolicy(30) }
        ],
        reward: { lovelace: 2_000_000n, [tokenAUnit]: 100n }
      },
      {
        name: "the wallet's other ADA beside 100 NFTs, near their minimum",
        wallet: [
          { lovelace: 1_200_000n, [tokenAUnit]: 100n },
          { lovelace: 6_000_000n, ...nftsOfOnePolicy(100) }
        ],
        reward: { [tokenAUnit]: 100n }
      },
      {
        name: "a token UTxO that is also the wallet's largest ADA UTxO",
        wallet: [
          { lovelace: 11_200_000n, [tokenAUnit]: 100n },
          ...adaOnlyUtxos
        ],
        reward: { lovelace: 10_000_000n, [tokenAUnit]: 100n }
      },
      {
        name: "less ADA in the wallet than the margin",
        wallet: [{ lovelace: 6_000_000n, [tokenAUnit]: 1_000n }],
        reward: { [tokenAUnit]: 50n }
      },
      {
        name: "ADA first and a token",
        wallet: [
          { lovelace: 1_200_000n, [tokenAUnit]: 1_000n },
          ...adaOnlyUtxos
        ],
        reward: { lovelace: 2_000_000n, [tokenAUnit]: 50n }
      },
      {
        name: "a second token that the first one's UTxO covers in part",
        bounty: { [tokenAUnit]: 100n, [tokenBUnit]: 100n },
        wallet: [
          { lovelace: 1_300_000n, [tokenAUnit]: 80n, [tokenBUnit]: 60n },
          { lovelace: 1_200_000n, [tokenBUnit]: 40n },
          ...adaOnlyUtxos
        ],
        reward: { [tokenAUnit]: 70n, [tokenBUnit]: 100n }
      },
      {
        name: "ADA only beside many tokens, up to what the bounty holds",
        wallet: tokenHeavyWallet,
        reward: { [tokenAUnit]: 50n }
      },
      {
        name: "ADA only beside many tokens, above what the bounty holds",
        wallet: tokenHeavyWallet,
        reward: { [tokenAUnit]: 101n }
      },
      {
        name: "ADA only beside many tokens with long names",
        wallet: [
          { lovelace: 3_000_000n, [tokenAUnit]: 1_000n },
          ...Array.from({ length: 5 }, (_, i) => ({
            lovelace: 10_100_000n,
            ...nfts(i, 80, 8, 20)
          }))
        ],
        reward: { [tokenAUnit]: 150n }
      },
      {
        name: "UTxOs with many tokens and small ADA-only ones",
        wallet: [
          { lovelace: 1_200_000n, [tokenAUnit]: 1_000n },
          ...Array.from({ length: 3 }, (_, i) => ({
            lovelace: 22_700_000n,
            ...nfts(i, 100, 100, 8)
          })),
          ...Array.from({ length: 12 }, () => ({ lovelace: 3_500_000n }))
        ],
        reward: { [tokenAUnit]: 150n }
      },
      {
        name: "the wallet's other ADA beside NFTs with 12-byte names",
        wallet: [
          { lovelace: 1_200_000n, [tokenAUnit]: 100n },
          { lovelace: 6_000_000n, ...nfts(0, 60, 1, 12) }
        ],
        reward: { [tokenAUnit]: 100n }
      },
      {
        name: "the wallet's other ADA beside NFTs with 32-byte names",
        wallet: [
          { lovelace: 1_200_000n, [tokenAUnit]: 100n },
          { lovelace: 16_200_000n, ...nfts(0, 100, 1, 32) }
        ],
        reward: { [tokenAUnit]: 100n }
      },
      {
        name: "much ADA beside an NFT and hundreds of small UTxOs",
        wallet: [
          { lovelace: 1_200_000n, [tokenAUnit]: 1_000n },
          { lovelace: 1_000_000_000n, ...nfts(0, 1, 1, 5) },
          ...Array.from({ length: 500 }, () => ({ lovelace: 1_200_000n }))
        ],
        reward: { lovelace: 700_000_000n, [tokenAUnit]: 50n }
      }
    ];
    depositShapes.forEach(({ name, bounty, wallet, reward }) => {
      it(`Add Rewards with ${name}`, async () => {
        const { bountyUtxo, deposit } = await bountyWithSponsor(
          bounty ?? { [tokenAUnit]: 100n },
          wallet
        );
        const newBountyUtxo = await deposit(reward);
        expect(newBountyUtxo.assets).to.deep.equal(
          plus(bountyUtxo.assets, reward)
        );
      });
    });

    it("Add Rewards from UTxOs with an unpublished datum hash", async () => {
      const { bountyUtxo, deposit } = await bountyWithSponsor(
        { [tokenAUnit]: 100n },
        [{ lovelace: 1_200_000n, [tokenAUnit]: 1_000n }, ...adaOnlyUtxos],
        "ab".repeat(32)
      );
      const reward = { [tokenAUnit]: 50n };
      const newBountyUtxo = await deposit(reward);
      expect(newBountyUtxo.assets).to.deep.equal(
        plus(bountyUtxo.assets, reward)
      );
    });

    [{ lovelace: 2_000_000n }, { [tokenAUnit]: 50n }].forEach((reward) => {
      it(`Add Rewards of ${Object.keys(reward)[0] === "lovelace" ? "ADA" : "a token"} while another wallet is selected`, async () => {
        const { bountyUtxo, deposit, testEmulator, testLucid } =
          await bountyWithSponsor({ [tokenAUnit]: 100n }, [
            { lovelace: 1_200_000n, [tokenAUnit]: 1_000n },
            ...adaOnlyUtxos
          ]);
        const otherUtxos = await testLucid.utxosAt(ACCOUNT_MANTAINER.address);

        // Swap the wallet on both reads.
        const getUtxos = testEmulator.getUtxos.bind(testEmulator);
        let reads = 0;
        testEmulator.getUtxos = async (addressOrCredential) => {
          reads += 1;
          if (reads === 2) testEmulator.getUtxos = getUtxos;
          const utxos = await getUtxos(addressOrCredential);
          testLucid.selectReadOnlyWallet({
            address: ACCOUNT_MANTAINER.address
          });
          return utxos;
        };
        const newBountyUtxo = await deposit(reward);
        expect(newBountyUtxo.assets).to.deep.equal(
          plus(bountyUtxo.assets, reward)
        );
        expect(
          await testLucid.utxosAt(ACCOUNT_MANTAINER.address)
        ).to.deep.equal(otherUtxos);
      });
    });

    it("Add Rewards leaves the caller's wallet selected", async () => {
      const { buildDeposit, testLucid } = await bountyWithSponsor(
        { [tokenAUnit]: 100n },
        [{ lovelace: 1_200_000n, [tokenAUnit]: 1_000n }, ...adaOnlyUtxos]
      );
      testLucid.selectReadOnlyWallet({ address: ACCOUNT_MANTAINER.address });
      await buildDeposit({ [tokenAUnit]: 50n });
      expect(await testLucid.wallet.address()).to.equal(
        ACCOUNT_MANTAINER.address
      );
    });

    it("Add Rewards with a provider that doesn't name its network", async () => {
      const { bountyUtxo, deposit, testEmulator } = await bountyWithSponsor(
        { [tokenAUnit]: 100n },
        [{ lovelace: 1_200_000n, [tokenAUnit]: 1_000n }, ...adaOnlyUtxos]
      );
      testEmulator.network = undefined;
      const reward = { [tokenAUnit]: 50n };
      const newBountyUtxo = await deposit(reward);
      expect(newBountyUtxo.assets).to.deep.equal(
        plus(bountyUtxo.assets, reward)
      );
    });

    describe("Selection of the wallet's UTxOs", () => {
      const walletUtxo = (assets: Assets, outputIndex: number): Utxo => ({
        txHash: "00".repeat(32),
        outputIndex,
        address: ACCOUNT_0.address,
        assets
      });

      it("Takes the largest token UTxOs and stops when they cover", () => {
        const utxos = [10n, 20n, 1_000n].map((amount, i) =>
          walletUtxo({ lovelace: 20_000_000n, [tokenAUnit]: amount }, i)
        );
        expect(selectDepositUtxos(utxos, { [tokenAUnit]: 50n })).to.deep.equal([
          utxos[2]
        ]);
      });

      it("Adds no more ADA than the deposit needs", () => {
        const utxos = [
          walletUtxo({ lovelace: 1_200_000n, [tokenAUnit]: 100n }, 0),
          ...[10n, 30n, 20n].map((ada, i) =>
            walletUtxo({ lovelace: ada * 1_000_000n }, i + 1)
          )
        ];
        expect(selectDepositUtxos(utxos, { [tokenAUnit]: 50n })).to.deep.equal([
          utxos[0],
          utxos[2]
        ]);
        expect(
          selectDepositUtxos(utxos, {
            lovelace: 35_000_000n,
            [tokenAUnit]: 50n
          })
        ).to.deep.equal([utxos[0], utxos[2], utxos[3]]);
      });

      it("Adds ADA when less than 10 would be left after the deposit", () => {
        const utxos = [
          walletUtxo({ lovelace: 11_500_000n, [tokenAUnit]: 100n }, 0),
          walletUtxo({ lovelace: 20_000_000n }, 1)
        ];
        expect(
          selectDepositUtxos(utxos, { lovelace: 2_000_000n, [tokenAUnit]: 50n })
        ).to.deep.equal(utxos);
        expect(
          selectDepositUtxos(utxos, { lovelace: 1_000_000n, [tokenAUnit]: 50n })
        ).to.deep.equal([utxos[0]]);
      });

      it("Doesn't count on the ADA that other tokens need", () => {
        const utxos = [
          walletUtxo(
            {
              lovelace: 15_000_000n,
              [tokenAUnit]: 100n,
              ...manyTokens(85)
            },
            0
          ),
          walletUtxo({ lovelace: 50_000_000n }, 1)
        ];
        expect(selectDepositUtxos(utxos, { [tokenAUnit]: 50n })).to.deep.equal(
          utxos
        );
      });

      it("Takes the UTxOs with the most spare ADA for their size first", () => {
        const utxos = [
          walletUtxo({ lovelace: 1_200_000n, [tokenAUnit]: 100n }, 0),
          walletUtxo({ lovelace: 30_000_000n, ...manyTokens(85) }, 1),
          walletUtxo({ lovelace: 5_000_000n }, 2),
          walletUtxo({ lovelace: 500_000_000n, ...manyTokens(1) }, 3)
        ];
        const reward = { [tokenAUnit]: 50n };
        expect(selectDepositUtxos(utxos, reward)).to.deep.equal([
          utxos[0],
          utxos[3]
        ]);
        expect(selectDepositUtxos(utxos.slice(0, 3), reward)).to.deep.equal([
          utxos[0],
          utxos[2]
        ]);
      });

      it("Takes UTxOs with tokens only until 3 ADA are left", () => {
        const reward = { lovelace: 2_000_000n, [tokenAUnit]: 50n };
        const wallet = (lovelace: bigint) => [
          walletUtxo({ lovelace, [tokenAUnit]: 100n }, 0),
          walletUtxo({ lovelace: 20_000_000n, ...manyTokens(1) }, 1)
        ];
        const enough = wallet(5_300_000n);
        expect(selectDepositUtxos(enough, reward)).to.deep.equal([enough[0]]);
        const short = wallet(5_100_000n);
        expect(selectDepositUtxos(short, reward)).to.deep.equal(short);
      });

      it("Takes ADA-only UTxOs after skipping one with tokens", () => {
        const utxos = [
          walletUtxo({ lovelace: 5_000_000n, [tokenAUnit]: 100n }, 0),
          walletUtxo({ lovelace: 20_000_000n, ...manyTokens(1) }, 1),
          walletUtxo({ lovelace: 6_000_000n }, 2)
        ];
        expect(selectDepositUtxos(utxos, { [tokenAUnit]: 50n })).to.deep.equal([
          utxos[0],
          utxos[2]
        ]);
      });

      it("Takes what there is when the wallet is short of ADA", () => {
        const utxos = [
          walletUtxo({ lovelace: 6_000_000n, [tokenAUnit]: 1_000n }, 0)
        ];
        expect(selectDepositUtxos(utxos, { [tokenAUnit]: 50n })).to.deep.equal(
          utxos
        );
      });

      it("Skips UTxOs whose ADA is all needed by their tokens", () => {
        const utxos = [
          walletUtxo({ lovelace: 2_500_000n, [tokenAUnit]: 1_000n }, 0),
          walletUtxo({ lovelace: 7_000_000n, ...manyTokens(40) }, 1)
        ];
        expect(selectDepositUtxos(utxos, { [tokenAUnit]: 50n })).to.deep.equal([
          utxos[0]
        ]);
      });

      it("Takes nothing for an ADA-only deposit", () => {
        const utxos = [walletUtxo({ lovelace: 10_000_000n }, 0)];
        expect(
          selectDepositUtxos(utxos, { lovelace: 5_000_000n })
        ).to.deep.equal([]);
      });
    });
  });
});
