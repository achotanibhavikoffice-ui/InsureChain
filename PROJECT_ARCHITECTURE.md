# 🏗️ InsureChain System Architecture

![InsureChain System Architecture](./InsureChain_Architecture_Diagram.png)

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────────────────┐
│                                  REACT FRONTEND APPLICATION (React 18 + Vite)                            │
│                                                                                                          │
│  ┌──────────────────────────────┐   ┌────────────────────────────────┐   ┌────────────────────────────┐  │
│  │      UI SCREENS (src/)       │   │     ONBOARDING WORKFLOW        │   │   PROVIDER & PLAN ENGINE   │  │
│  │  LandingPage · Login         ├───┤  4-Step Guided Wizard (App.jsx)├───┤  providers.js (6 Insurers) │  │
│  │  Register · DashboardOverview│   │  Terms Modal · Demo Payment    │   │  LIC · HDFC · ICICI · SBI  │  │
│  └──────────────┬───────────────┘   └───────────────┬────────────────┘   └─────────────┬──────────────┘  │
│                 │                                   │                                  │                 │
│                 ▼                                   ▼                                  ▼                 │
│  ┌────────────────────────────────────────────────────────────────────────────────────────────────────┐  │
│  │                              STATE, VALIDATION & LOCAL STORAGE LAYER                               │  │
│  │                                                                                                    │  │
│  │  ┌────────────────────────────┐  ┌────────────────────────────────┐  ┌──────────────────────────┐  │  │
│  │  │   React State & Guards     │  │   Eligibility & Risk Engine    │  │   Browser localStorage   │  │  │
│  │  │  step · formData · zkpData │  │  PAN Form-16 Regex · BMI Calc  │  │  authToken (JWT)         │  │  │
│  │  │  userPolicies · chainId    │  │  Medical Risk Score (0-100)    │  │  login-identity (Aadhaar)│  │  │
│  │  │  workflowRevision Ref      │  │  64-bit / 16-bit Range Checks  │  │  Policy Plan & Terms Meta│  │  │
│  │  └────────────────────────────┘  └────────────────────────────────┘  └──────────────────────────┘  │  │
│  └──────────────┬───────────────────────────────────────────────────┬─────────────────────────────────┘  │
│                 │                                                   │                                    │
│                 ▼                                                   ▼                                    │
│  ┌──────────────────────────────────────────────────┐  ┌──────────────────────────────────────────────┐  │
│  │      CLIENT-SIDE ZKP PROVER (In-Browser)         │  │        WEB3 & WALLET INTEGRATION LAYER       │  │
│  │                                                  │  │                                              │  │
│  │  ┌────────────────────┐  ┌────────────────────┐  │  │  ┌───────────────────┐  ┌─────────────────┐  │  │
│  │  │  snarkjs Groth16   │  │ Public ZKP Assets  │  │  │  │   ethers.js v6    │  │ MetaMask Wallet │  │  │
│  │  │  fullProve()       ├─▶│ /public/zkp/*.wasm │  │  │  │  BrowserProvider  ├─▶│ window.ethereum │  │  │
│  │  │  (Client Browser)  │  │ /public/zkp/*.zkey │  │  │  │  Contract · Signer│  │ EIP-1193 Signer │  │  │
│  │  └─────────┬──────────┘  └─────────┬──────────┘  │  │  └─────────┬─────────┘  └────────┬────────┘  │  │
│  │            │                       │             │  │            │                     │           │  │
│  │            ▼                       ▼             │  │            ▼                     ▼           │  │
│  │  ┌────────────────────────────────────────────┐  │  │  ┌────────────────────────────────────────┐  │  │
│  │  │ Private Inputs (Never Leave Browser):      │  │  │  │ Network & Calldata Manager:            │  │  │
│  │  │  • income · creditScore · medicalRisk      │  │  │  │  • Chain ID Guard (31337 / Sepolia)    │  │  │
│  │  │ Public Outputs & Proof:                    │  │  │  │  • Proof Calldata (a, b, c, signals[4])│  │  │
│  │  │  • Proof π (pi_a, pi_b, pi_c) + zkpHash    ├───────▶│  • Tx Receipt & Event Log Parser       │  │  │
│  │  │  • Signals: [eligible, minInc, minCr, maxR]│  │  │  │  • On-Chain Policy Record Sync         │  │  │
│  │  └────────────────────────────────────────────┘  │  │  └────────────────────────────────────────┘  │  │
│  └──────────────────────────────────────────────────┘  └──────────────────────────────────────────────┘  │
└─────────────────┬───────────────────────────────────────────────────┬────────────────────────────────────┘
                  │                                                   │
                  │ HTTP REST / JSON (fetch localhost:3000)           │ JSON-RPC / EIP-1193 (MetaMask Tx)
                  ▼                                                   ▼
┌─────────────────────────────────────────────────────┐  ┌─────────────────────────────────────────────────┐
│       WEB2 AUTH BACKEND (Node.js + Express)         │  │     ETHEREUM BLOCKCHAIN & SMART CONTRACTS       │
│                 (backend/server.js)                 │  │      (Solidity ^0.8.20 · Hardhat / Sepolia)     │
│                                                     │  │                                                 │
│  ┌───────────────────────────────────────────────┐  │  │  ┌───────────────────────────────────────────┐  │
│  │ REST API Endpoints:                           │  │  │  │ LifeInsurancePolicy.sol (Core Contract)   │  │
│  │  • POST /register (12-digit Aadhaar + DOB)    │  │  │  │  • createPolicy(minInc, minCred, maxRisk) │  │
│  │  • POST /login    (Verify + Issue 1h JWT)     │  │  │  │  • submitEligibilityProof(id,a,b,c,sig[4])│  │
│  │  • GET  /health   (DB Readiness Check)        │  │  │  │  • payFirstPremium(policyId) [Demo Gate]  │  │
│  └───────────────────────┬───────────────────────┘  │  │  │  • getPolicyIds(holder) · policies(id)    │  │
│                          │                          │  │  │  • State: Pending -> PaymentDue -> Active │  │
│                          ▼                          │  │  └─────────────────────┬─────────────────────┘  │
│  ┌───────────────────────┐ ┌─────────────────────┐  │  │                        │ verifyProof(a,b,c,inp) │
│  │   Auth & Security     │ │   Mongoose ODM      │  │  │                        ▼                        │
│  │  bcryptjs (Salt 10)   │ │  User Schema Model  │  │  │  ┌───────────────────────────────────────────┐  │
│  │  jsonwebtoken (JWT)   ├─┤  MongoDB Connection │  │  │  │ IZKPVerifier.sol / VerifierAdapter.sol    │  │
│  └───────────────────────┘ └──────────┬──────────┘  │  │  └─────────────────────┬─────────────────────┘  │
│                                       │             │  │                        │                        │
│                                       ▼             │  │                        ▼                        │
│                            ┌─────────────────────┐  │  │  ┌────────────────────────┐ ┌────────────────┐  │
│                            │   MongoDB Database  │  │  │  │  Groth16Verifier.sol   │ │MockZKPVerifier │  │
│                            │  aadhaarNumber (PK) │  │  │  │  BN128 Pairing Check   │ │ (Hardhat Test  │  │
│                            │  dob (Bcrypt Hash)  │  │  │  │  (Precompile 0x08)     │ │  Harness Only) │  │
│                            └─────────────────────┘  │  │  └────────────────────────┘ └────────────────┘  │
└─────────────────────────────────────────────────────┘  └────────────────────────▲────────────────────────┘
                                                                                  │
                                                                                  │ Exports Groth16Verifier.sol
                                                                                  │ + /public/zkp/*.wasm & .zkey
┌─────────────────────────────────────────────────────────────────────────────────┴────────────────────────┐
│                        ZKP CIRCUIT & CRYPTOGRAPHIC SETUP PIPELINE (Circom 2.1.1 + snarkjs)               │
│                                                                                                          │
│  ┌──────────────────────────────────────────────────┐  ┌──────────────────────────────────────────────┐  │
│  │   LifeInsuranceEligibility.circom (circuits/)    │  │      ZKP Build & Setup Pipeline (scripts/)   │  │
│  │                                                  │  │                                              │  │
│  │  • Range Proofs (circomlib Bitify):              │  │  • compile.mjs : Circom -> .r1cs + .wasm     │  │
│  │    Num2Bits(64): income, minIncome               │  │  • setup.mjs   : Powers of Tau (pot12)       │  │
│  │    Num2Bits(16): creditScore, medicalRisk        ├─▶│                  Groth16 Phase-2 (.zkey)     │  │
│  │  • Comparators (circomlib):                      │  │                  verification_key.json       │  │
│  │    GreaterEqThan(64): income >= minIncome        │  │                  Groth16Verifier.sol         │  │
│  │    GreaterEqThan(16): creditScore >= minCredit   │  │  • prove.mjs   : CLI Witness & Proof Gen     │  │
│  │    LessEqThan(16)   : medicalRisk <= maxRisk     │  │  • verify.mjs  : Off-Chain snarkjs Verify    │  │
│  │  • Output Constraint: eligible === 1 (Binary)    │  │  • calldata.mjs: Solidity Calldata Export    │  │
│  └──────────────────────────────────────────────────┘  └──────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

---

## Architectural Layers & Component Breakdown

### 1. React Frontend Application (`React 18 + Vite`)
- **UI Screens (`src/`)**:
  - `LandingPage.jsx`: Public entry view highlighting privacy-first life insurance onboarding.
  - `Login.jsx` & `Register.jsx`: Web2 authentication forms using 12-digit Aadhaar number and Date of Birth.
  - `DashboardOverview.jsx`: Displays the connected wallet's on-chain policy records, status badges (`Pending`, `PaymentDue`, `Active`), and the directory of 6 insurers.
  - `App.jsx`: Orchestrates the 4-step guided onboarding flow (`Policy Creation` → `ZKP Data Collection` → `Proof Submission` → `On-chain Verification`), insurer terms review modal, customer details capture, and demo first-premium payment modal.
- **Provider & Plan Engine (`src/providers.js`)**:
  - Catalog of 6 life insurance providers (`LIC`, `HDFC Life`, `ICICI Prudential`, `SBI Life`, `Tata AIA`, `Axis Max`) with plan names, brochure links, and versioned terms.
- **State, Validation & Local Storage Layer**:
  - Validates PAN number (Form 16 format), height/weight BMI calculation (`calculateBmi`), medical risk scoring (`calculateDemoMedicalRisk`), and 64-bit/16-bit circuit domain bounds (`validateEligibilityInput`).
  - Persists `authToken` (JWT), `insurechain:login-identity`, and local policy presentation metadata (`insurechain:policy:<chainId>:<holder>:<policyId>`) in `localStorage`.
- **Client-Side ZKP Prover (`snarkjs` in Browser)**:
  - Runs `snarkjs.groth16.fullProve()` inside the user's browser using `/public/zkp/LifeInsuranceEligibility.wasm` and `/public/zkp/LifeInsuranceEligibility_final.zkey`.
  - Raw financial and medical inputs (`income`, `creditScore`, `medicalRisk`) **never leave the device**.
  - Outputs the Groth16 proof `π = (pi_a, pi_b, pi_c)`, the 4 public signals `[eligible, minIncome, minCreditScore, maxMedicalRisk]`, and a `keccak256` proof digest (`zkpHash`).
- **Web3 & Wallet Integration (`ethers.js v6 + MetaMask`)**:
  - Connects to `window.ethereum` (EIP-1193), enforces network matching (`31337` Hardhat local or Sepolia), formats proof coordinates (swapping `pi_b` inner pairs for the Solidity BN128 pairing precompile), and parses `PolicyCreated` events.

### 2. Web2 Authentication Backend (`Node.js + Express + MongoDB`)
- **`backend/server.js`**:
  - `POST /register`: Validates 12-digit Aadhaar uniqueness and hashes `dob` via `bcryptjs` (10 rounds) in a Mongoose `pre('save')` hook.
  - `POST /login`: Verifies `dob` against the stored bcrypt hash and issues a 1-hour signed JWT (`jsonwebtoken`).
  - `GET /health`: Reports MongoDB connection readiness.

### 3. Ethereum Blockchain & Smart Contracts (`Solidity ^0.8.20 + Hardhat`)
- **`LifeInsurancePolicy.sol`**:
  - `createPolicy(minIncome, minCreditScore, maxMedicalRisk)`: Registers a new `Pending` policy for `msg.sender` and emits `PolicyCreated`.
  - `submitEligibilityProof(policyId, a, b, c, publicSignals[4])`: Verifies caller ownership, checks that `publicSignals` match the policy's stored thresholds and `eligible == 1`, and calls `verifier.verifyProof(...)`. Transitions valid policies to `PaymentDue` (or `Rejected` on failure).
  - `payFirstPremium(policyId)`: Simulated first-premium gate that transitions a `PaymentDue` policy to `Active` and emits `DemoPremiumPaid` and `PolicyActivated`.
- **`IZKPVerifier.sol` & `VerifierAdapter.sol`**: Standardize the Groth16 verifier interface.
- **`Groth16Verifier.sol`**: Auto-generated pairing verifier contract bound to `LifeInsuranceEligibility_final.zkey`.
- **`MockZKPVerifier.sol`**: Test-only verifier used by Hardhat unit tests.

### 4. ZKP Circuit & Cryptographic Setup Pipeline (`Circom 2.1.1 + snarkjs`)
- **`circuits/LifeInsuranceEligibility.circom`**:
  - Enforces 64-bit (`Num2Bits(64)`) and 16-bit (`Num2Bits(16)`) range constraints.
  - Proves `income >= minIncome` (`GreaterEqThan(64)`), `creditScore >= minCreditScore` (`GreaterEqThan(16)`), and `medicalRisk <= maxMedicalRisk` (`LessEqThan(16)`).
  - Constrains binary output `eligible <== (incomeOk * creditOk) * riskOk`.
- **`scripts/zkp/`**:
  - `compile.mjs`, `setup.mjs`, `prove.mjs`, `verify.mjs`, and `calldata.mjs` automate circuit compilation, Powers of Tau ceremony, Phase-2 `.zkey` generation, Solidity verifier export, and browser artifact syncing.
