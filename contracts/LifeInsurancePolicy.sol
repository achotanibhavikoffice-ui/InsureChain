// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./IZKPVerifier.sol";

/**
 * LifeInsurancePolicy
 *
 * The contract never receives raw financial or medical records.
 * Insurer-approved plan thresholds live on-chain so applicants cannot forge
 * zeroed thresholds. Applicants submit a wallet-bound Groth16 proof with a
 * Poseidon nullifier to prevent proof theft and replay across policies.
 *
 * Expected public signals from LifeInsuranceEligibility.circom (in order):
 *   [0] eligible        (must equal 1)
 *   [1] nullifierHash   (Poseidon commitment bound to private inputs + salt + holder)
 *   [2] minIncome       (must match policy.minIncome)
 *   [3] minCreditScore  (must match policy.minCreditScore)
 *   [4] maxMedicalRisk  (must match policy.maxMedicalRisk)
 *   [5] holderAddress   (must match uint256(uint160(msg.sender)))
 */
contract LifeInsurancePolicy {
    enum Status { None, Pending, PaymentDue, Active }

    struct Plan {
        string code;
        uint256 minIncome;
        uint256 minCreditScore;
        uint256 maxMedicalRisk;
        bool active;
    }

    struct Policy {
        address holder;
        uint256 planId;
        uint256 createdAt;
        uint256 activatedAt;
        uint256 minIncome;
        uint256 minCreditScore;
        uint256 maxMedicalRisk;
        uint256 nullifierHash;
        Status status;
    }

    address public immutable insurer;
    IZKPVerifier public immutable verifier;
    uint256 public nextPlanId;
    uint256 public nextPolicyId;

    mapping(uint256 => Plan) public plans;
    mapping(uint256 => Policy) public policies;
    mapping(address => uint256[]) private policyIdsByHolder;
    mapping(uint256 => bool) public usedNullifiers;

    event PlanRegistered(
        uint256 indexed planId,
        string code,
        uint256 minIncome,
        uint256 minCreditScore,
        uint256 maxMedicalRisk
    );
    event PlanUpdated(
        uint256 indexed planId,
        uint256 minIncome,
        uint256 minCreditScore,
        uint256 maxMedicalRisk,
        bool active
    );
    event PolicyCreated(
        uint256 indexed policyId,
        uint256 indexed planId,
        address indexed holder,
        uint256 minIncome,
        uint256 minCreditScore,
        uint256 maxMedicalRisk
    );
    event EligibilityProofVerified(
        uint256 indexed policyId,
        address indexed holder,
        uint256 indexed nullifierHash
    );
    event DemoPremiumPaid(uint256 indexed policyId, address indexed holder);
    event PolicyActivated(uint256 indexed policyId, address indexed holder);

    modifier onlyInsurer() {
        require(msg.sender == insurer, "only insurer");
        _;
    }

    constructor(address verifierAddress) {
        require(verifierAddress != address(0), "invalid verifier");
        insurer = msg.sender;
        verifier = IZKPVerifier(verifierAddress);

        // Pre-register the 6 insurer demo plans matching src/providers.js
        _registerPlan("lic", 300000, 650, 45);
        _registerPlan("hdfc", 500000, 700, 40);
        _registerPlan("icici", 400000, 680, 45);
        _registerPlan("sbi", 350000, 660, 50);
        _registerPlan("tata", 450000, 700, 40);
        _registerPlan("axismax", 300000, 650, 50);
    }

    function _registerPlan(
        string memory code,
        uint256 minIncome,
        uint256 minCreditScore,
        uint256 maxMedicalRisk
    ) internal returns (uint256 planId) {
        require(bytes(code).length > 0, "empty plan code");
        require(maxMedicalRisk <= 100, "risk threshold out of range");
        planId = ++nextPlanId;
        plans[planId] = Plan({
            code: code,
            minIncome: minIncome,
            minCreditScore: minCreditScore,
            maxMedicalRisk: maxMedicalRisk,
            active: true
        });
        emit PlanRegistered(planId, code, minIncome, minCreditScore, maxMedicalRisk);
    }

    function registerPlan(
        string calldata code,
        uint256 minIncome,
        uint256 minCreditScore,
        uint256 maxMedicalRisk
    ) external onlyInsurer returns (uint256 planId) {
        return _registerPlan(code, minIncome, minCreditScore, maxMedicalRisk);
    }

    function updatePlan(
        uint256 planId,
        uint256 minIncome,
        uint256 minCreditScore,
        uint256 maxMedicalRisk,
        bool active
    ) external onlyInsurer {
        Plan storage plan = plans[planId];
        require(bytes(plan.code).length > 0, "unknown plan");
        require(maxMedicalRisk <= 100, "risk threshold out of range");
        plan.minIncome = minIncome;
        plan.minCreditScore = minCreditScore;
        plan.maxMedicalRisk = maxMedicalRisk;
        plan.active = active;
        emit PlanUpdated(planId, minIncome, minCreditScore, maxMedicalRisk, active);
    }

    /// @notice Creates a Pending policy bound to an insurer-approved plan's on-chain thresholds.
    function createPolicyForPlan(uint256 planId) external returns (uint256 policyId) {
        Plan storage plan = plans[planId];
        require(plan.active, "inactive or unknown plan");

        policyId = ++nextPolicyId;
        policies[policyId] = Policy({
            holder: msg.sender,
            planId: planId,
            createdAt: block.timestamp,
            activatedAt: 0,
            minIncome: plan.minIncome,
            minCreditScore: plan.minCreditScore,
            maxMedicalRisk: plan.maxMedicalRisk,
            nullifierHash: 0,
            status: Status.Pending
        });
        policyIdsByHolder[msg.sender].push(policyId);
        emit PolicyCreated(
            policyId,
            planId,
            msg.sender,
            plan.minIncome,
            plan.minCreditScore,
            plan.maxMedicalRisk
        );
    }

    function submitEligibilityProof(
        uint256 policyId,
        uint256[2] calldata a,
        uint256[2][2] calldata b,
        uint256[2] calldata c,
        uint256[6] calldata publicSignals
    ) external {
        Policy storage policy = policies[policyId];
        require(policy.holder == msg.sender, "not policy holder");
        require(policy.status == Status.Pending, "policy not pending");
        require(publicSignals[0] == 1, "applicant is not eligible");
        require(publicSignals[1] != 0, "invalid nullifier");
        require(!usedNullifiers[publicSignals[1]], "proof nullifier already used");
        require(publicSignals[2] == policy.minIncome, "income threshold mismatch");
        require(publicSignals[3] == policy.minCreditScore, "credit threshold mismatch");
        require(publicSignals[4] == policy.maxMedicalRisk, "medical threshold mismatch");
        require(
            publicSignals[5] == uint256(uint160(msg.sender)),
            "proof not bound to caller wallet"
        );

        bool valid = verifier.verifyProof(a, b, c, publicSignals);
        require(valid, "invalid ZK proof");

        usedNullifiers[publicSignals[1]] = true;
        policy.nullifierHash = publicSignals[1];
        policy.status = Status.PaymentDue;
        emit EligibilityProofVerified(policyId, msg.sender, publicSignals[1]);
    }

    /// @notice Records a simulated first-premium payment for the local demo and activates the policy.
    /// @dev This function transfers no funds and must not be used as real insurance payment handling.
    function payFirstPremium(uint256 policyId) external {
        Policy storage policy = policies[policyId];
        require(policy.holder == msg.sender, "not policy holder");
        require(policy.status == Status.PaymentDue, "proof not verified or premium already paid");

        policy.status = Status.Active;
        policy.activatedAt = block.timestamp;
        emit DemoPremiumPaid(policyId, msg.sender);
        emit PolicyActivated(policyId, msg.sender);
    }

    function getPolicyIds(address holder) external view returns (uint256[] memory) {
        return policyIdsByHolder[holder];
    }

    function isActive(uint256 policyId) external view returns (bool) {
        return policies[policyId].status == Status.Active;
    }
}
