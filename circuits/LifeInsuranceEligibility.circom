pragma circom 2.1.1;

include "../node_modules/circomlib/circuits/comparators.circom";
include "../node_modules/circomlib/circuits/bitify.circom";
include "../node_modules/circomlib/circuits/poseidon.circom";

/*
 * Life Insurance Eligibility ZKP (Tier 2: Wallet-Bound + Poseidon Nullifier)
 *
 * Private inputs (witness - remain strictly in the applicant's browser):
 *   income          - applicant's actual annual income (64-bit)
 *   creditScore     - applicant's actual credit score (16-bit)
 *   medicalRisk     - applicant's calculated medical risk score (16-bit)
 *   secretSalt      - 128-bit random salt preventing brute-force & linkability
 *
 * Public inputs (bound on-chain by LifeInsurancePolicy.sol):
 *   minIncome       - insurer plan minimum income threshold (64-bit)
 *   minCreditScore  - insurer plan minimum credit score threshold (16-bit)
 *   maxMedicalRisk  - insurer plan maximum medical risk threshold (16-bit)
 *   holderAddress   - applicant's 160-bit Ethereum wallet address (prevents proof theft)
 *
 * Public outputs (exposed in publicSignals[0..1]):
 *   eligible        - 1 if all three predicates hold, else 0
 *   nullifierHash   - Poseidon(income, creditScore, medicalRisk, secretSalt, holderAddress)
 *                     provides a zero-knowledge commitment and on-chain replay protection
 *
 * Public signals layout (uint256[6]):
 *   [0] eligible
 *   [1] nullifierHash
 *   [2] minIncome
 *   [3] minCreditScore
 *   [4] maxMedicalRisk
 *   [5] holderAddress
 */
template LifeInsuranceEligibility() {
    // Private witness inputs
    signal input income;
    signal input creditScore;
    signal input medicalRisk;
    signal input secretSalt;

    // Public inputs
    signal input minIncome;
    signal input minCreditScore;
    signal input maxMedicalRisk;
    signal input holderAddress;

    // Public outputs
    signal output eligible;
    signal output nullifierHash;

    // Range constraints prevent finite-field underflow / wrap-around attacks.
    component incomeBits = Num2Bits(64);
    incomeBits.in <== income;

    component creditBits = Num2Bits(16);
    creditBits.in <== creditScore;

    component riskBits = Num2Bits(16);
    riskBits.in <== medicalRisk;

    component saltBits = Num2Bits(128);
    saltBits.in <== secretSalt;

    component minIncomeBits = Num2Bits(64);
    minIncomeBits.in <== minIncome;

    component minCreditBits = Num2Bits(16);
    minCreditBits.in <== minCreditScore;

    component maxRiskBits = Num2Bits(16);
    maxRiskBits.in <== maxMedicalRisk;

    component holderBits = Num2Bits(160);
    holderBits.in <== holderAddress;

    // Eligibility predicate checks
    component incomeOk = GreaterEqThan(64);
    incomeOk.in[0] <== income;
    incomeOk.in[1] <== minIncome;

    component creditOk = GreaterEqThan(16);
    creditOk.in[0] <== creditScore;
    creditOk.in[1] <== minCreditScore;

    component riskOk = LessEqThan(16);
    riskOk.in[0] <== medicalRisk;
    riskOk.in[1] <== maxMedicalRisk;

    // Conjunction broken into quadratic R1CS constraints
    signal intermediate;
    intermediate <== incomeOk.out * creditOk.out;
    eligible <== intermediate * riskOk.out;
    eligible * (eligible - 1) === 0;

    // Wallet-bound Poseidon commitment / replay-prevention nullifier
    component hasher = Poseidon(5);
    hasher.inputs[0] <== income;
    hasher.inputs[1] <== creditScore;
    hasher.inputs[2] <== medicalRisk;
    hasher.inputs[3] <== secretSalt;
    hasher.inputs[4] <== holderAddress;
    nullifierHash <== hasher.out;
}

component main {public [minIncome, minCreditScore, maxMedicalRisk, holderAddress]} = LifeInsuranceEligibility();
