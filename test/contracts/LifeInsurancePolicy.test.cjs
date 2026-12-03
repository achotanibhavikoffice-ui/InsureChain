const path = require("node:path");
const { expect } = require("chai");
const { ethers } = require("hardhat");
const snarkjs = require("snarkjs");

const DUMMY_A = [1n, 2n];
const DUMMY_B = [
  [3n, 4n],
  [5n, 6n],
];
const DUMMY_C = [7n, 8n];
const SAMPLE_NULLIFIER = 123456789012345678901234567890n;
const SAMPLE_NULLIFIER_2 = 987654321098765432109876543210n;

async function expectRevert(promise, expectedReason) {
  let reverted = false;
  try {
    await promise;
  } catch (err) {
    reverted = true;
    const message = err && err.message ? err.message : String(err);
    if (expectedReason) {
      expect(message).to.include(expectedReason);
    }
  }
  expect(reverted, `Expected transaction to revert with "${expectedReason}"`).to.equal(true);
}

function formatGroth16Proof(proof, publicSignals) {
  const a = [BigInt(proof.pi_a[0]), BigInt(proof.pi_a[1])];
  const b = [
    [BigInt(proof.pi_b[0][1]), BigInt(proof.pi_b[0][0])],
    [BigInt(proof.pi_b[1][1]), BigInt(proof.pi_b[1][0])],
  ];
  const c = [BigInt(proof.pi_c[0]), BigInt(proof.pi_c[1])];
  const signals = publicSignals.map((s) => BigInt(s));
  return { a, b, c, signals };
}

describe("InsureChain Tier-2 Smart Contracts & Groth16 ZKP", function () {
  let insurer;
  let applicant;
  let otherUser;
  let mockVerifier;
  let policyContract;

  beforeEach(async function () {
    [insurer, applicant, otherUser] = await ethers.getSigners();

    const MockVerifier = await ethers.getContractFactory("MockZKPVerifier");
    mockVerifier = await MockVerifier.deploy();
    await mockVerifier.waitForDeployment();

    const LifeInsurancePolicy = await ethers.getContractFactory("LifeInsurancePolicy");
    policyContract = await LifeInsurancePolicy.deploy(await mockVerifier.getAddress());
    await policyContract.waitForDeployment();
  });

  describe("Deployment, VerifierAdapter & Plan Registry", function () {
    it("reverts if deployed with the zero verifier address", async function () {
      const LifeInsurancePolicy = await ethers.getContractFactory("LifeInsurancePolicy");
      await expectRevert(
        LifeInsurancePolicy.deploy(ethers.ZeroAddress),
        "invalid verifier"
      );
    });

    it("VerifierAdapter rejects zero address and delegates 6-signal verifyProof", async function () {
      const VerifierAdapter = await ethers.getContractFactory("VerifierAdapter");
      await expectRevert(
        VerifierAdapter.deploy(ethers.ZeroAddress),
        "invalid verifier"
      );

      const adapter = await VerifierAdapter.deploy(await mockVerifier.getAddress());
      await adapter.waitForDeployment();

      const signals = [1n, SAMPLE_NULLIFIER, 300000n, 650n, 45n, BigInt(applicant.address)];
      expect(await adapter.verifyProof(DUMMY_A, DUMMY_B, DUMMY_C, signals)).to.equal(true);

      await mockVerifier.setAcceptProofs(false);
      expect(await adapter.verifyProof(DUMMY_A, DUMMY_B, DUMMY_C, signals)).to.equal(false);
    });

    it("pre-registers 6 insurer plans and restricts plan management to insurer", async function () {
      expect(await policyContract.insurer()).to.equal(insurer.address);
      expect(await policyContract.nextPlanId()).to.equal(6n);

      const licPlan = await policyContract.plans(1n);
      expect(licPlan.code).to.equal("lic");
      expect(licPlan.minIncome).to.equal(300000n);
      expect(licPlan.minCreditScore).to.equal(650n);
      expect(licPlan.maxMedicalRisk).to.equal(45n);
      expect(licPlan.active).to.equal(true);

      await expectRevert(
        policyContract.connect(applicant).registerPlan("rogue", 0n, 0n, 100n),
        "only insurer"
      );

      await expectRevert(
        policyContract.connect(applicant).updatePlan(1n, 0n, 0n, 100n, true),
        "only insurer"
      );

      await (await policyContract.connect(insurer).updatePlan(1n, 320000n, 660n, 45n, true)).wait();
      const updated = await policyContract.plans(1n);
      expect(updated.minIncome).to.equal(320000n);
      expect(updated.minCreditScore).to.equal(660n);
    });
  });

  describe("Policy Creation via On-Chain Plan Registry", function () {
    it("creates a Pending policy inheriting insurer-defined thresholds", async function () {
      await (await policyContract.connect(applicant).createPolicyForPlan(1n)).wait();

      expect(await policyContract.nextPolicyId()).to.equal(1n);
      const policy = await policyContract.policies(1n);
      expect(policy.holder).to.equal(applicant.address);
      expect(policy.planId).to.equal(1n);
      expect(policy.minIncome).to.equal(300000n);
      expect(policy.minCreditScore).to.equal(650n);
      expect(policy.maxMedicalRisk).to.equal(45n);
      expect(policy.nullifierHash).to.equal(0n);
      expect(policy.status).to.equal(1n); // Status.Pending

      const holderIds = await policyContract.getPolicyIds(applicant.address);
      expect(holderIds.map((id) => id.toString())).to.deep.equal(["1"]);
    });

    it("rejects creating a policy for an unknown or inactive plan", async function () {
      await expectRevert(
        policyContract.connect(applicant).createPolicyForPlan(99n),
        "inactive or unknown plan"
      );

      await (await policyContract.connect(insurer).updatePlan(6n, 300000n, 650n, 50n, false)).wait();
      await expectRevert(
        policyContract.connect(applicant).createPolicyForPlan(6n),
        "inactive or unknown plan"
      );
    });
  });

  describe("Wallet-Bound Proof Verification, Nullifier Replay Guard & Activation", function () {
    beforeEach(async function () {
      await (await policyContract.connect(applicant).createPolicyForPlan(1n)).wait();
    });

    it("transitions Pending -> PaymentDue -> Active and marks nullifier used", async function () {
      const signals = [1n, SAMPLE_NULLIFIER, 300000n, 650n, 45n, BigInt(applicant.address)];

      await (
        await policyContract
          .connect(applicant)
          .submitEligibilityProof(1n, DUMMY_A, DUMMY_B, DUMMY_C, signals)
      ).wait();

      let policy = await policyContract.policies(1n);
      expect(policy.status).to.equal(2n); // Status.PaymentDue
      expect(policy.nullifierHash).to.equal(SAMPLE_NULLIFIER);
      expect(await policyContract.usedNullifiers(SAMPLE_NULLIFIER)).to.equal(true);
      expect(await policyContract.isActive(1n)).to.equal(false);

      await (await policyContract.connect(applicant).payFirstPremium(1n)).wait();

      policy = await policyContract.policies(1n);
      expect(policy.status).to.equal(3n); // Status.Active
      expect(policy.activatedAt > 0n).to.equal(true);
      expect(await policyContract.isActive(1n)).to.equal(true);
    });

    it("blocks proof replay across policies using the same nullifier", async function () {
      const signals = [1n, SAMPLE_NULLIFIER, 300000n, 650n, 45n, BigInt(applicant.address)];
      await (
        await policyContract
          .connect(applicant)
          .submitEligibilityProof(1n, DUMMY_A, DUMMY_B, DUMMY_C, signals)
      ).wait();

      await (await policyContract.connect(applicant).createPolicyForPlan(1n)).wait();
      await expectRevert(
        policyContract
          .connect(applicant)
          .submitEligibilityProof(2n, DUMMY_A, DUMMY_B, DUMMY_C, signals),
        "proof nullifier already used"
      );

      // Fresh nullifier succeeds
      const freshSignals = [1n, SAMPLE_NULLIFIER_2, 300000n, 650n, 45n, BigInt(applicant.address)];
      await (
        await policyContract
          .connect(applicant)
          .submitEligibilityProof(2n, DUMMY_A, DUMMY_B, DUMMY_C, freshSignals)
      ).wait();
      expect((await policyContract.policies(2n)).status).to.equal(2n);
    });

    it("rejects proof bound to a different wallet address", async function () {
      const wrongWalletSignals = [1n, SAMPLE_NULLIFIER, 300000n, 650n, 45n, BigInt(otherUser.address)];
      await expectRevert(
        policyContract
          .connect(applicant)
          .submitEligibilityProof(1n, DUMMY_A, DUMMY_B, DUMMY_C, wrongWalletSignals),
        "proof not bound to caller wallet"
      );
    });

    it("rejects ineligible proofs, zero nullifier, threshold mismatches, and verifier rejection", async function () {
      await expectRevert(
        policyContract
          .connect(otherUser)
          .submitEligibilityProof(1n, DUMMY_A, DUMMY_B, DUMMY_C, [1n, SAMPLE_NULLIFIER, 300000n, 650n, 45n, BigInt(otherUser.address)]),
        "not policy holder"
      );

      await expectRevert(
        policyContract
          .connect(applicant)
          .submitEligibilityProof(1n, DUMMY_A, DUMMY_B, DUMMY_C, [0n, SAMPLE_NULLIFIER, 300000n, 650n, 45n, BigInt(applicant.address)]),
        "applicant is not eligible"
      );

      await expectRevert(
        policyContract
          .connect(applicant)
          .submitEligibilityProof(1n, DUMMY_A, DUMMY_B, DUMMY_C, [1n, 0n, 300000n, 650n, 45n, BigInt(applicant.address)]),
        "invalid nullifier"
      );

      await expectRevert(
        policyContract
          .connect(applicant)
          .submitEligibilityProof(1n, DUMMY_A, DUMMY_B, DUMMY_C, [1n, SAMPLE_NULLIFIER, 50000n, 650n, 45n, BigInt(applicant.address)]),
        "income threshold mismatch"
      );

      await expectRevert(
        policyContract
          .connect(applicant)
          .submitEligibilityProof(1n, DUMMY_A, DUMMY_B, DUMMY_C, [1n, SAMPLE_NULLIFIER, 300000n, 600n, 45n, BigInt(applicant.address)]),
        "credit threshold mismatch"
      );

      await expectRevert(
        policyContract
          .connect(applicant)
          .submitEligibilityProof(1n, DUMMY_A, DUMMY_B, DUMMY_C, [1n, SAMPLE_NULLIFIER, 300000n, 650n, 80n, BigInt(applicant.address)]),
        "medical threshold mismatch"
      );

      await mockVerifier.connect(insurer).setAcceptProofs(false);
      await expectRevert(
        policyContract
          .connect(applicant)
          .submitEligibilityProof(1n, DUMMY_A, DUMMY_B, DUMMY_C, [1n, SAMPLE_NULLIFIER, 300000n, 650n, 45n, BigInt(applicant.address)]),
        "invalid ZK proof"
      );
      expect((await policyContract.policies(1n)).status).to.equal(1n); // cleanly remains Pending on revert
    });
  });

  describe("End-to-End Real Groth16 Proof & BN254 Pairing Verification", function () {
    it("verifies a real Poseidon wallet-bound proof on-chain and rejects tampered proofs", async function () {
      const Groth16Verifier = await ethers.getContractFactory("Groth16Verifier");
      const realVerifier = await Groth16Verifier.deploy();
      await realVerifier.waitForDeployment();

      const LifeInsurancePolicy = await ethers.getContractFactory("LifeInsurancePolicy");
      const livePolicy = await LifeInsurancePolicy.deploy(await realVerifier.getAddress());
      await livePolicy.waitForDeployment();

      // Plan #1 (lic): minIncome=300000, minCreditScore=650, maxMedicalRisk=45
      await (await livePolicy.connect(applicant).createPolicyForPlan(1n)).wait();

      const wasmPath = path.resolve(__dirname, "../../public/zkp/LifeInsuranceEligibility.wasm");
      const zkeyPath = path.resolve(__dirname, "../../public/zkp/LifeInsuranceEligibility_final.zkey");

      const validInput = {
        income: "650000",
        creditScore: "745",
        medicalRisk: "18",
        secretSalt: "9182736455647382910192837465",
        minIncome: "300000",
        minCreditScore: "650",
        maxMedicalRisk: "45",
        holderAddress: BigInt(applicant.address).toString(),
      };

      const { proof, publicSignals } = await snarkjs.groth16.fullProve(validInput, wasmPath, zkeyPath);
      const formatted = formatGroth16Proof(proof, publicSignals);

      expect(formatted.signals[0]).to.equal(1n);
      expect(formatted.signals[1] > 0n).to.equal(true);
      expect(formatted.signals[5]).to.equal(BigInt(applicant.address));

      // Tampered proof must revert on-chain
      const tamperedA = [formatted.a[0] + 1n, formatted.a[1]];
      await expectRevert(
        livePolicy
          .connect(applicant)
          .submitEligibilityProof(1n, tamperedA, formatted.b, formatted.c, formatted.signals),
        "invalid ZK proof"
      );

      // Authentic proof succeeds and activates after demo payment
      await (
        await livePolicy
          .connect(applicant)
          .submitEligibilityProof(1n, formatted.a, formatted.b, formatted.c, formatted.signals)
      ).wait();

      expect((await livePolicy.policies(1n)).status).to.equal(2n);
      expect(await livePolicy.usedNullifiers(formatted.signals[1])).to.equal(true);

      await (await livePolicy.connect(applicant).payFirstPremium(1n)).wait();
      expect(await livePolicy.isActive(1n)).to.equal(true);

      // Ineligible applicant (medicalRisk 52 > maxMedicalRisk 45) outputs eligible=0
      const ineligInput = { ...validInput, medicalRisk: "52", secretSalt: "11223344556677889900" };
      const ineligRes = await snarkjs.groth16.fullProve(ineligInput, wasmPath, zkeyPath);
      expect(BigInt(ineligRes.publicSignals[0])).to.equal(0n);
    });
  });
});
