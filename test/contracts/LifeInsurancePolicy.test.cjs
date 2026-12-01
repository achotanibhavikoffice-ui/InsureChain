const { expect } = require("chai");
const { ethers } = require("hardhat");

const DUMMY_A = [1n, 2n];
const DUMMY_B = [
  [3n, 4n],
  [5n, 6n],
];
const DUMMY_C = [7n, 8n];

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

describe("InsureChain Smart Contracts", function () {
  let owner;
  let applicant;
  let otherUser;
  let mockVerifier;
  let policyContract;

  beforeEach(async function () {
    [owner, applicant, otherUser] = await ethers.getSigners();

    const MockVerifier = await ethers.getContractFactory("MockZKPVerifier");
    mockVerifier = await MockVerifier.deploy();
    await mockVerifier.waitForDeployment();

    const LifeInsurancePolicy = await ethers.getContractFactory("LifeInsurancePolicy");
    policyContract = await LifeInsurancePolicy.deploy(await mockVerifier.getAddress());
    await policyContract.waitForDeployment();
  });

  describe("Deployment & VerifierAdapter", function () {
    it("reverts if deployed with the zero verifier address", async function () {
      const LifeInsurancePolicy = await ethers.getContractFactory("LifeInsurancePolicy");
      await expectRevert(
        LifeInsurancePolicy.deploy(ethers.ZeroAddress),
        "invalid verifier"
      );
    });

    it("VerifierAdapter rejects zero address and delegates verifyProof", async function () {
      const VerifierAdapter = await ethers.getContractFactory("VerifierAdapter");
      await expectRevert(
        VerifierAdapter.deploy(ethers.ZeroAddress),
        "invalid verifier"
      );

      const adapter = await VerifierAdapter.deploy(await mockVerifier.getAddress());
      await adapter.waitForDeployment();

      const signals = [1n, 50000n, 700n, 30n];
      expect(await adapter.verifyProof(DUMMY_A, DUMMY_B, DUMMY_C, signals)).to.equal(true);

      await mockVerifier.setAcceptProofs(false);
      expect(await adapter.verifyProof(DUMMY_A, DUMMY_B, DUMMY_C, signals)).to.equal(false);
    });
  });

  describe("Policy Creation", function () {
    it("creates a Pending policy with expected thresholds and tracks holder IDs", async function () {
      const tx = await policyContract.connect(applicant).createPolicy(50000n, 700n, 30n);
      await tx.wait();

      expect(await policyContract.nextPolicyId()).to.equal(1n);

      const policy = await policyContract.policies(1n);
      expect(policy.holder).to.equal(applicant.address);
      expect(policy.minIncome).to.equal(50000n);
      expect(policy.minCreditScore).to.equal(700n);
      expect(policy.maxMedicalRisk).to.equal(30n);
      expect(policy.status).to.equal(1n); // Status.Pending
      expect(policy.activatedAt).to.equal(0n);

      const holderIds = await policyContract.getPolicyIds(applicant.address);
      expect(holderIds.map((id) => id.toString())).to.deep.equal(["1"]);
      expect(await policyContract.isActive(1n)).to.equal(false);
    });
  });

  describe("ZKP Eligibility Verification & Activation Flow", function () {
    beforeEach(async function () {
      const tx = await policyContract.connect(applicant).createPolicy(60000n, 720n, 25n);
      await tx.wait();
    });

    it("transitions Pending -> PaymentDue -> Active on valid proof and demo payment", async function () {
      const publicSignals = [1n, 60000n, 720n, 25n];

      await (
        await policyContract
          .connect(applicant)
          .submitEligibilityProof(1n, DUMMY_A, DUMMY_B, DUMMY_C, publicSignals)
      ).wait();

      let policy = await policyContract.policies(1n);
      expect(policy.status).to.equal(2n); // Status.PaymentDue
      expect(await policyContract.isActive(1n)).to.equal(false);

      await (await policyContract.connect(applicant).payFirstPremium(1n)).wait();

      policy = await policyContract.policies(1n);
      expect(policy.status).to.equal(3n); // Status.Active
      expect(policy.activatedAt > 0n).to.equal(true);
      expect(await policyContract.isActive(1n)).to.equal(true);
    });

    it("rejects proof submission by a non-holder", async function () {
      const publicSignals = [1n, 60000n, 720n, 25n];
      await expectRevert(
        policyContract
          .connect(otherUser)
          .submitEligibilityProof(1n, DUMMY_A, DUMMY_B, DUMMY_C, publicSignals),
        "not policy holder"
      );
    });

    it("rejects proof when applicant is marked ineligible", async function () {
      const ineligibleSignals = [0n, 60000n, 720n, 25n];
      await expectRevert(
        policyContract
          .connect(applicant)
          .submitEligibilityProof(1n, DUMMY_A, DUMMY_B, DUMMY_C, ineligibleSignals),
        "applicant is not eligible"
      );
    });

    it("rejects proof when public thresholds mismatch policy parameters", async function () {
      await expectRevert(
        policyContract
          .connect(applicant)
          .submitEligibilityProof(1n, DUMMY_A, DUMMY_B, DUMMY_C, [1n, 40000n, 720n, 25n]),
        "income threshold mismatch"
      );

      await expectRevert(
        policyContract
          .connect(applicant)
          .submitEligibilityProof(1n, DUMMY_A, DUMMY_B, DUMMY_C, [1n, 60000n, 650n, 25n]),
        "credit threshold mismatch"
      );

      await expectRevert(
        policyContract
          .connect(applicant)
          .submitEligibilityProof(1n, DUMMY_A, DUMMY_B, DUMMY_C, [1n, 60000n, 720n, 50n]),
        "medical threshold mismatch"
      );
    });

    it("reverts when verifier rejects the proof", async function () {
      await mockVerifier.connect(owner).setAcceptProofs(false);
      await expectRevert(
        policyContract
          .connect(applicant)
          .submitEligibilityProof(1n, DUMMY_A, DUMMY_B, DUMMY_C, [1n, 60000n, 720n, 25n]),
        "invalid ZK proof"
      );
    });

    it("prevents activating a policy before proof verification or paying twice", async function () {
      await expectRevert(
        policyContract.connect(applicant).payFirstPremium(1n),
        "proof not verified or premium already paid"
      );

      await (
        await policyContract
          .connect(applicant)
          .submitEligibilityProof(1n, DUMMY_A, DUMMY_B, DUMMY_C, [1n, 60000n, 720n, 25n])
      ).wait();

      await expectRevert(
        policyContract.connect(otherUser).payFirstPremium(1n),
        "not policy holder"
      );

      await (await policyContract.connect(applicant).payFirstPremium(1n)).wait();

      await expectRevert(
        policyContract.connect(applicant).payFirstPremium(1n),
        "proof not verified or premium already paid"
      );
    });
  });
});
