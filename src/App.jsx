import React, { useState, useEffect, useRef } from "react";
import Login from "./Login";
import Register from "./Register";
import LandingPage from "./LandingPage";
import DashboardOverview from "./DashboardOverview";
import { getProvider, INSURANCE_PROVIDERS } from "./providers";
import {
  addressToField,
  formatGroth16Calldata,
  generateEligibilityProof,
  generateSecretSalt,
} from "./services/zkp";
import { BrowserProvider, Contract, id } from "ethers";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  Eye,
  EyeOff,
  FileCheck2,
  Fingerprint,
  LockKeyhole,
  ShieldCheck,
  Wallet,
  X,
  Activity,
  LogOut,
  ExternalLink,
  RefreshCw,
} from "lucide-react";

const STEPS = [
  { id: 1, title: "Policy Creation", icon: FileCheck2 },
  { id: 2, title: "ZKP Data Collection", icon: LockKeyhole },
  { id: 3, title: "Proof Submission", icon: Fingerprint },
  { id: 4, title: "On-chain Verification", icon: ShieldCheck },
];

const INITIAL_FORM_DATA = {
  panNumber: "",
  income: "",
  heightCm: "",
  weightKg: "",
  chronicConditions: [],
  criticalIllnesses: [],
  creditScore: "750",
  medicalRisk: "0",
  minIncome: "300000",
  minCreditScore: "650",
  maxMedicalRisk: "45",
};

function calculateBmi(heightCm, weightKg) {
  const height = Number(heightCm);
  const weight = Number(weightKg);
  if (!height || !weight) return null;
  return weight / ((height / 100) ** 2);
}

function calculateDemoMedicalRisk(data) {
  const bmi = calculateBmi(data.heightCm, data.weightKg);
  const chronicCount = (data.chronicConditions || []).filter((item) => item !== "None").length;
  const criticalCount = (data.criticalIllnesses || []).filter((item) => item !== "None").length;
  const bmiPoints = bmi !== null && (bmi < 18.5 || bmi >= 30) ? 10 : 0;
  return Math.min(100, 10 + bmiPoints + chronicCount * 6 + criticalCount * 10);
}

function buildProofInput(data, provider) {
  return {
    ...data,
    creditScore: String(data.creditScore ?? "").trim(),
    medicalRisk: String(calculateDemoMedicalRisk(data)),
    minIncome: String(provider?.minIncome ?? data.minIncome),
    minCreditScore: String(provider?.minCreditScore ?? data.minCreditScore),
    maxMedicalRisk: String(provider?.maxMedicalRisk ?? data.maxMedicalRisk),
  };
}

function validateEligibilityInput(data, provider) {
  if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(data.panNumber || "")) {
    return "Enter a valid 10-character PAN number from the Form 16 declaration.";
  }
  const creditNum = Number(data.creditScore);
  if (!Number.isInteger(creditNum) || creditNum < 300 || creditNum > 900) {
    return "Enter a whole-number CIBIL credit score between 300 and 900.";
  }
  const height = Number(data.heightCm);
  const weight = Number(data.weightKg);
  if (!Number.isFinite(height) || height < 50 || height > 250) return "Enter a height between 50 and 250 cm.";
  if (!Number.isFinite(weight) || weight < 10 || weight > 500) return "Enter a weight between 10 and 500 kg.";
  if (!(data.chronicConditions || []).length) return "Select a chronic condition or choose None.";
  if (!(data.criticalIllnesses || []).length) return "Select an illness history item or choose None.";

  const proofInput = buildProofInput(data, provider);
  const ranges = {
    income: 64, minIncome: 64,
    creditScore: 16, minCreditScore: 16,
    medicalRisk: 16, maxMedicalRisk: 16,
  };
  for (const [field, bits] of Object.entries(ranges)) {
    if (!/^[0-9]+$/.test(String(proofInput[field]))) return field + " must be a whole number greater than or equal to zero.";
    if (BigInt(proofInput[field]) >= 2n ** BigInt(bits)) return field + " is outside the supported range.";
  }
  if (BigInt(proofInput.income) < BigInt(proofInput.minIncome)) {
    return `Annual income must meet the selected plan's on-chain minimum of INR ${Number(proofInput.minIncome).toLocaleString("en-IN")}.`;
  }
  if (BigInt(proofInput.creditScore) < BigInt(proofInput.minCreditScore)) {
    return `Credit score must meet the selected plan's on-chain minimum of ${proofInput.minCreditScore}.`;
  }
  if (BigInt(proofInput.medicalRisk) > BigInt(proofInput.maxMedicalRisk)) {
    return `Calculated medical risk (${proofInput.medicalRisk}) exceeds the selected plan's maximum threshold of ${proofInput.maxMedicalRisk}.`;
  }
  return "";
}
function shorten(address) {
  return address ? `${address.slice(0, 6)}...${address.slice(-4)}` : "";
}
function shortenValue(value, head = 12, tail = 8) {
  const text = String(value ?? "");
  return text.length > head + tail + 3 ? `${text.slice(0, head)}…${text.slice(-tail)}` : text;
}

const POLICY_ABI = [
  "function getPolicyIds(address holder) view returns (uint256[])",
  "function policies(uint256 policyId) view returns (address holder,uint256 planId,uint256 createdAt,uint256 activatedAt,uint256 minIncome,uint256 minCreditScore,uint256 maxMedicalRisk,uint256 nullifierHash,uint8 status)",
];

function policyMetadataKey(chain, holder, id) {
  return `insurechain:policy:${chain}:${holder.toLowerCase()}:${id}`;
}

function App() {
  // --- WEB2 AUTHENTICATION STATE ---
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [loginIdentity, setLoginIdentity] = useState({ aadhaarNumber: "", dob: "" });
  const [customerDetails, setCustomerDetails] = useState({ name: "", mobile: "", email: "", address: "", aadhaarNumber: "", dob: "" });
  const [showCustomerDetails, setShowCustomerDetails] = useState(false);
  const [currentView, setCurrentView] = useState("home");
  const [dashboardView, setDashboardView] = useState("overview");
  const [selectedProvider, setSelectedProvider] = useState("");
  const [showTermsModal, setShowTermsModal] = useState(false);
  const [termsConfirmed, setTermsConfirmed] = useState(false);
  const [demoNoticeAccepted, setDemoNoticeAccepted] = useState(false);
  const termsAcceptanceRef = useRef(null);
  const [userPolicies, setUserPolicies] = useState([]);
  const [policiesLoading, setPoliciesLoading] = useState(false);
  const [policiesError, setPoliciesError] = useState("");
  const [policiesRefreshVersion, setPoliciesRefreshVersion] = useState(0);

  // --- WEB3 / METAMASK STATE ---
  const [account, setAccount] = useState("");
  const [chainId, setChainId] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState("");
  const [showLogin, setShowLogin] = useState(true);
  const [step, setStep] = useState(1);
  
  const [formData, setFormData] = useState(INITIAL_FORM_DATA);

  const [records, setRecords] = useState({ financial: false, medical: false });
  const [verified, setVerified] = useState(false);
  const [premiumPaid, setPremiumPaid] = useState(false);
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [paymentBusy, setPaymentBusy] = useState(false);
  const [paymentError, setPaymentError] = useState("");
  const [paymentTxHash, setPaymentTxHash] = useState("");
  const [zkpBusy, setZkpBusy] = useState(false);
  const [realZkpError, setRealZkpError] = useState("");

  // --- ZKP & TRANSACTION HASH STATES ---
  const [zkpData, setZkpData] = useState(null);
  const [zkpHash, setZkpHash] = useState("");
  const [revealPrivateWitness, setRevealPrivateWitness] = useState(false);
  const [policyTxHash, setPolicyTxHash] = useState("");
  const [txHash, setTxHash] = useState("");
  const [policyId, setPolicyId] = useState("");
  const workflowRevision = useRef(0);
  const operationActive = useRef(false);
  const configuredChainId = import.meta.env.VITE_CHAIN_ID || "31337";
  const wrongNetwork = Boolean(chainId) && (() => {
    try { return BigInt(chainId) !== BigInt(configuredChainId); }
    catch { return false; }
  })();
  const chosenProvider = getProvider(selectedProvider);

  function resetWorkflow() {
    workflowRevision.current += 1;
    operationActive.current = false;
    setStep(1);
    setSelectedProvider("");
    setShowTermsModal(false);
    setTermsConfirmed(false);
    setDemoNoticeAccepted(false);
    termsAcceptanceRef.current = null;
    setFormData(INITIAL_FORM_DATA);
    setRecords({ financial: false, medical: false });
    setVerified(false);
    setPremiumPaid(false);
    setShowPaymentModal(false);
    setPaymentBusy(false);
    setPaymentError("");
    setPaymentTxHash("");
    setZkpBusy(false);
    setRealZkpError("");
    setZkpData(null);
    setZkpHash("");
    setRevealPrivateWitness(false);
    setPolicyTxHash("");
    setTxHash("");
    setPolicyId("");
    setShowCustomerDetails(false);
  }

  // --- 1. CHECK FOR SAVED WEB2 LOGIN ON LOAD ---
  useEffect(() => {
    const token = localStorage.getItem("authToken");
    const savedIdentity = localStorage.getItem("insurechain:login-identity");
    if (savedIdentity) {
      try { setLoginIdentity(JSON.parse(savedIdentity)); } catch { localStorage.removeItem("insurechain:login-identity"); }
    }
    if (token) {
      setIsAuthenticated(true);
    }
  }, []);

  // These screens are state-based routes, so reset the old page's scroll
  // position whenever navigation or a guided-flow step changes.
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [currentView, isAuthenticated, dashboardView, step]);

  // Read this wallet's policy records directly from the deployed contract.
  // Insurer and plan labels are local presentation metadata; the contract
  // remains the source of truth for ownership, thresholds, and activation.
  useEffect(() => {
    const policyAddress = import.meta.env.VITE_POLICY_CONTRACT_ADDRESS;
    if (!account || !chainId || dashboardView !== "overview" || wrongNetwork || !policyAddress || !window.ethereum) {
      setUserPolicies([]);
      setPoliciesLoading(false);
      setPoliciesError(!policyAddress && account ? "Policy contract address is not configured." : "");
      return undefined;
    }

    let cancelled = false;
    async function loadWalletPolicies() {
      setPoliciesLoading(true);
      setPoliciesError("");
      try {
        const provider = new BrowserProvider(window.ethereum);
        const contract = new Contract(policyAddress, POLICY_ABI, provider);
        const ids = await contract.getPolicyIds(account);
        const policies = await Promise.all(ids.map(async (policyIdValue) => {
          const idValue = policyIdValue.toString();
          const record = await contract.policies(policyIdValue);
          let metadata = {};
          try {
            metadata = JSON.parse(localStorage.getItem(policyMetadataKey(configuredChainId, account, idValue)) || "{}");
          } catch {
            metadata = {};
          }
          const selectedPlan = getProvider(metadata.providerId);
          const statusNumber = Number(record.status);
          return {
            id: idValue,
            providerName: selectedPlan?.name || metadata.providerName || "InsureChain policy",
            planName: selectedPlan?.plan || metadata.planName || "Eligibility verification record",
            initials: selectedPlan?.initials,
            accent: selectedPlan?.accent,
            soft: selectedPlan?.soft,
            status: statusNumber === 3 ? "Active" : statusNumber === 2 ? "PaymentDue" : statusNumber === 1 ? "Pending" : statusNumber === 4 ? "Rejected" : "Unknown",
            createdAt: Number(record.createdAt),
            minIncome: record.minIncome.toString(),
            minCreditScore: record.minCreditScore.toString(),
            maxMedicalRisk: record.maxMedicalRisk.toString(),
            termsVersion: metadata.termsVersion || "",
            termsAcceptedAt: metadata.termsAcceptedAt || "",
            acceptedTerms: Array.isArray(metadata.acceptedTerms) ? metadata.acceptedTerms : [],
            termsSourceUrl: metadata.termsSourceUrl || selectedPlan?.termsSourceUrl || "",
            customerDetails: metadata.customerDetails || null,
          };
        }));
        policies.sort((a, b) => BigInt(a.id) === BigInt(b.id) ? 0 : BigInt(a.id) > BigInt(b.id) ? -1 : 1);
        if (!cancelled) setUserPolicies(policies);
      } catch (loadError) {
        if (!cancelled) {
          setUserPolicies([]);
          setPoliciesError(loadError?.shortMessage || loadError?.message || "Could not load this wallet's policy records from the local network.");
        }
      } finally {
        if (!cancelled) setPoliciesLoading(false);
      }
    }

    loadWalletPolicies();
    return () => { cancelled = true; };
  }, [account, chainId, dashboardView, wrongNetwork, configuredChainId, policiesRefreshVersion]);

  // --- 2. METAMASK LISTENERS ---
  useEffect(() => {
    if (!window.ethereum) return;

    const handleAccountsChanged = (accounts) => {
      const next = accounts?.[0] || "";
      setAccount(next);
      setShowLogin(!next);
      setDashboardView("overview");
      resetWorkflow();
    };

    const handleChainChanged = (newChainId) => {
      setChainId(newChainId);
      setDashboardView("overview");
      resetWorkflow();
    };

    window.ethereum.request({ method: "eth_accounts" }).then((accounts) => {
      if (accounts?.[0]) {
        setAccount(accounts[0]);
        setShowLogin(false);
      }
    });

    window.ethereum.request({ method: "eth_chainId" }).then(setChainId);

    window.ethereum.on("accountsChanged", handleAccountsChanged);
    window.ethereum.on("chainChanged", handleChainChanged);

    return () => {
      window.ethereum.removeListener("accountsChanged", handleAccountsChanged);
      window.ethereum.removeListener("chainChanged", handleChainChanged);
    };
  }, []);

  async function connectWallet() {
    setError("");
    if (!window.ethereum) {
      setError("MetaMask was not detected. Install the MetaMask browser extension and refresh this page.");
      return;
    }

    try {
      setConnecting(true);
      const accounts = await window.ethereum.request({
        method: "eth_requestAccounts",
      });
      const currentChain = await window.ethereum.request({ method: "eth_chainId" });
      setChainId(currentChain);

      setAccount(accounts[0]);
      setShowLogin(false);
    } catch (err) {
      if (err?.code === 4001) {
        setError("Connection request was rejected in MetaMask.");
      } else {
        setError(err?.message || "Could not connect to MetaMask.");
      }
    } finally {
      setConnecting(false);
    }
  }

  async function switchToConfiguredNetwork() {
    if (!window.ethereum) {
      setError("MetaMask was not detected. Install the extension and refresh this page.");
      return;
    }
    const targetId = BigInt(configuredChainId);
    const targetHex = `0x${targetId.toString(16)}`;
    const rpcUrl = import.meta.env.VITE_RPC_URL || "http://127.0.0.1:8545";
    try {
      setError("");
      await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: targetHex }] });
    } catch (switchError) {
      if (switchError?.code !== 4902) {
        setError(switchError?.message || "Could not switch MetaMask to the configured network.");
        return;
      }
      try {
        await window.ethereum.request({
          method: "wallet_addEthereumChain",
          params: [{
            chainId: targetHex,
            chainName: "InsureChain Local",
            nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
            rpcUrls: [rpcUrl],
          }],
        });
      } catch (addError) {
        setError(addError?.message || "Could not add the configured network to MetaMask.");
        return;
      }
    }
    const activeChainId = await window.ethereum.request({ method: "eth_chainId" });
    setChainId(activeChainId);
  }

  function disconnect() {
    setAccount("");
    setShowLogin(true);
    setDashboardView("overview");
    resetWorkflow();
    
    localStorage.removeItem("authToken");
    localStorage.removeItem("insurechain:login-identity");
    setLoginIdentity({ aadhaarNumber: "", dob: "" });
    setCustomerDetails({ name: "", mobile: "", email: "", address: "", aadhaarNumber: "", dob: "" });
    setIsAuthenticated(false);
    setCurrentView("login");
  }

  function startOnboarding(providerId = "") {
    resetWorkflow();
    setSelectedProvider(providerId);
    setDashboardView("onboarding");
  }

  function openCustomerDetails() {
    setCustomerDetails((previous) => ({ ...previous, aadhaarNumber: loginIdentity.aadhaarNumber || previous.aadhaarNumber, dob: loginIdentity.dob || previous.dob }));
    setShowCustomerDetails(true);
  }

  function handleCustomerDetailsChange(event) {
    const { name, value } = event.target;
    setCustomerDetails((previous) => ({ ...previous, [name]: value }));
  }

  function continueToDataInput(event) {
    event.preventDefault();
    setShowCustomerDetails(false);
    setStep(2);
  }

  function openTermsReview() {
    if (!chosenProvider) {
      setStep(1);
      return;
    }
    setTermsConfirmed(false);
    setDemoNoticeAccepted(false);
    setShowTermsModal(true);
  }

  function acceptTermsAndContinue() {
    if (!chosenProvider || !termsConfirmed || !demoNoticeAccepted) return;
    const accepted = {
      providerId: chosenProvider.id,
      termsVersion: chosenProvider.termsVersion,
      acceptedAt: new Date().toISOString(),
      terms: [...chosenProvider.terms],
      sourceUrl: chosenProvider.termsSourceUrl,
    };
    termsAcceptanceRef.current = accepted;
    setShowTermsModal(false);
    setStep(4);
    generateAndVerifyOnChain();
  }

  function rememberSelectedPolicy(activePolicyId) {
    const provider = getProvider(selectedProvider);
    if (!provider || !account) return;
    const acceptance = termsAcceptanceRef.current;
    try {
      localStorage.setItem(policyMetadataKey(configuredChainId, account, activePolicyId.toString()), JSON.stringify({
        providerId: provider.id,
        termsVersion: acceptance?.providerId === provider.id ? acceptance.termsVersion : "",
        termsAcceptedAt: acceptance?.providerId === provider.id ? acceptance.acceptedAt : "",
        acceptedTerms: acceptance?.providerId === provider.id ? acceptance.terms : [],
        termsSourceUrl: acceptance?.providerId === provider.id ? acceptance.sourceUrl : provider.termsSourceUrl,
        customerDetails,
      }));
    } catch {
      // The on-chain policy remains visible even if this browser cannot store
      // the optional provider/plan display label.
    }
  }

  function invalidateGeneratedProof() {
    setRealZkpError("");
    setZkpData(null);
    setZkpHash("");
    setPolicyId("");
    setPolicyTxHash("");
    setTxHash("");
    setVerified(false);
  }

  function handleInputChange(event) {
    setFormData((previous) => ({ ...previous, [event.target.name]: event.target.value }));
    invalidateGeneratedProof();
  }

  function handlePanChange(event) {
    const panNumber = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10);
    setFormData((previous) => ({ ...previous, panNumber }));
    invalidateGeneratedProof();
  }

  function toggleDeclarationItem(group, item) {
    setFormData((previous) => {
      const current = previous[group] || [];
      const withoutNone = current.filter((value) => value !== "None");
      const next = item === "None"
        ? (current.includes("None") ? [] : ["None"])
        : current.includes(item)
          ? withoutNone.filter((value) => value !== item)
          : [...withoutNone, item];
      return { ...previous, [group]: next };
    });
    invalidateGeneratedProof();
  }

  // --- GENERATE ZKP & HASH CODE FROM HEALTH AND FINANCIAL RECORDS ---
  async function processDataCollection() {
    if (operationActive.current) return;
    setRealZkpError("");
    if (!chosenProvider) {
      setRealZkpError("Select an insurance plan first.");
      return;
    }
    const proofInput = buildProofInput(formData, chosenProvider);
    const validationError = validateEligibilityInput(formData, chosenProvider);
    if (validationError) {
      setRealZkpError(validationError);
      return;
    }
    setZkpData(null);
    setZkpHash("");
    setPolicyId("");
    setPolicyTxHash("");
    setTxHash("");
    setVerified(false);
    operationActive.current = true;
    const revision = ++workflowRevision.current;
    try {
      setZkpBusy(true);
      const secretSalt = generateSecretSalt();
      const holderAddressField = addressToField(account);

      const circuitInput = {
        income: String(proofInput.income),
        creditScore: String(proofInput.creditScore),
        medicalRisk: String(proofInput.medicalRisk),
        secretSalt,
        minIncome: String(proofInput.minIncome),
        minCreditScore: String(proofInput.minCreditScore),
        maxMedicalRisk: String(proofInput.maxMedicalRisk),
        holderAddress: holderAddressField,
      };

      // Compile witness and generate wallet-bound Poseidon Groth16 proof locally in browser
      const { proof, publicSignals, proveMs } = await generateEligibilityProof(circuitInput);
      if (revision !== workflowRevision.current) return;

      const calldata = formatGroth16Calldata(proof, publicSignals);
      // Generate a 0x... cryptographic digest of the ZKP payload
      const generatedHash = id(JSON.stringify({ proof, publicSignals }));

      setZkpData({
        proof,
        publicSignals,
        proveMs,
        calldata,
        privateWitness: {
          income: circuitInput.income,
          creditScore: circuitInput.creditScore,
          medicalRisk: circuitInput.medicalRisk,
          secretSalt: circuitInput.secretSalt,
        },
        walletAddress: account,
      });
      setZkpHash(generatedHash);
      setRecords({ financial: true, medical: true });
      setStep(3);
    } catch (err) {
      if (revision === workflowRevision.current) {
        setRealZkpError(err?.message || "Failed to generate ZKP from health and financial records. Check threshold constraints.");
      }
    } finally {
      if (revision === workflowRevision.current) {
        operationActive.current = false;
        setZkpBusy(false);
      }
    }
  }

  // --- SUBMIT GENERATED ZKP ON-CHAIN ---
  async function generateAndVerifyOnChain() {
    if (operationActive.current) return;
    if (!chosenProvider || termsAcceptanceRef.current?.providerId !== chosenProvider.id || termsAcceptanceRef.current?.termsVersion !== chosenProvider.termsVersion) {
      openTermsReview();
      return;
    }
    setRealZkpError("");

    const policyAddress = import.meta.env.VITE_POLICY_CONTRACT_ADDRESS;
    if (!policyAddress) {
      setRealZkpError("Missing VITE_POLICY_CONTRACT_ADDRESS in environment variables.");
      return;
    }

    operationActive.current = true;
    const revision = ++workflowRevision.current;
    try {
      setZkpBusy(true);

      const activeChainId = await window.ethereum.request({ method: "eth_chainId" });
      if (revision !== workflowRevision.current) return;
      setChainId(activeChainId);
      if (BigInt(activeChainId) !== BigInt(configuredChainId)) {
        throw new Error(`Wrong MetaMask network. Switch to chain ID ${configuredChainId} before submitting.`);
      }

      const provider = new BrowserProvider(window.ethereum);
      const deployedCode = await provider.getCode(policyAddress);
      if (revision !== workflowRevision.current) return;
      if (!deployedCode || deployedCode === "0x") {
        throw new Error(`No policy contract is deployed at ${policyAddress} on chain ${configuredChainId}. Deploy the contracts and update VITE_POLICY_CONTRACT_ADDRESS, then restart the frontend.`);
      }

      const signer = await provider.getSigner();
      if (revision !== workflowRevision.current) return;
      const signerAddress = await signer.getAddress();

      let currentZkp = zkpData;
      if (!currentZkp || currentZkp.walletAddress?.toLowerCase() !== signerAddress.toLowerCase()) {
        const validationError = validateEligibilityInput(formData, chosenProvider);
        if (validationError) throw new Error(validationError);
        const proofInput = buildProofInput(formData, chosenProvider);
        const secretSalt = generateSecretSalt();
        const circuitInput = {
          income: String(proofInput.income),
          creditScore: String(proofInput.creditScore),
          medicalRisk: String(proofInput.medicalRisk),
          secretSalt,
          minIncome: String(proofInput.minIncome),
          minCreditScore: String(proofInput.minCreditScore),
          maxMedicalRisk: String(proofInput.maxMedicalRisk),
          holderAddress: addressToField(signerAddress),
        };
        const generated = await generateEligibilityProof(circuitInput);
        if (revision !== workflowRevision.current) return;
        const calldata = formatGroth16Calldata(generated.proof, generated.publicSignals);
        currentZkp = {
          ...generated,
          calldata,
          privateWitness: {
            income: circuitInput.income,
            creditScore: circuitInput.creditScore,
            medicalRisk: circuitInput.medicalRisk,
            secretSalt: circuitInput.secretSalt,
          },
          walletAddress: signerAddress,
        };
        setZkpData(currentZkp);
        setZkpHash(id(JSON.stringify({ proof: generated.proof, publicSignals: generated.publicSignals })));
      }

      const { proof, publicSignals } = currentZkp;
      if (!Array.isArray(publicSignals) || publicSignals.length !== 6 || BigInt(publicSignals[0]) !== 1n) {
        throw new Error("The generated proof has an unexpected 6-signal layout or does not prove eligibility.");
      }

      const abi = [
        "function createPolicyForPlan(uint256 planId) external returns (uint256)",
        "function submitEligibilityProof(uint256,uint256[2],uint256[2][2],uint256[2],uint256[6]) external",
        "function payFirstPremium(uint256) external",
        "function getPolicyIds(address holder) view returns (uint256[])",
        "function policies(uint256 policyId) view returns (address holder,uint256 planId,uint256 createdAt,uint256 activatedAt,uint256 minIncome,uint256 minCreditScore,uint256 maxMedicalRisk,uint256 nullifierHash,uint8 status)",
        "event PolicyCreated(uint256 indexed policyId, uint256 indexed planId, address indexed holder, uint256 minIncome, uint256 minCreditScore, uint256 maxMedicalRisk)"
      ];
      const contract = new Contract(policyAddress, abi, signer);
      try {
        await contract.getPolicyIds(signerAddress);
      } catch {
        throw new Error(`The address in VITE_POLICY_CONTRACT_ADDRESS has code, but it is not a compatible LifeInsurancePolicy contract on chain ${configuredChainId}. Redeploy the policy contract and update the address.`);
      }

      const formatted = formatGroth16Calldata(proof, publicSignals);
      const { a, b, c, publicSignals: signals } = formatted;

      let activePolicyId = policyId ? BigInt(policyId) : null;
      if (activePolicyId === null) {
        let createReceipt = null;
        if (policyTxHash) {
          createReceipt = await provider.getTransactionReceipt(policyTxHash);
          if (revision !== workflowRevision.current) return;
          if (!createReceipt) {
            throw new Error("The previous policy creation transaction is still pending. Wait for it to finish before retrying.");
          }
          if (createReceipt.status !== 1) {
            createReceipt = null;
            setPolicyTxHash("");
          }
        }

        if (!createReceipt) {
          const txCreate = await contract.createPolicyForPlan(BigInt(chosenProvider.planId));
          if (revision !== workflowRevision.current) return;
          setPolicyTxHash(txCreate.hash);
          createReceipt = await txCreate.wait();
        }
        if (revision !== workflowRevision.current) return;
        const eventLog = createReceipt.logs
          .map((log) => {
            try { return contract.interface.parseLog(log); } catch { return null; }
          })
          .find((log) => log?.name === "PolicyCreated");
        if (eventLog?.args?.policyId !== undefined) {
          activePolicyId = BigInt(eventLog.args.policyId);
        } else {
          const createdIds = await contract.getPolicyIds(signerAddress);
          const candidateId = createdIds.at(-1);
          if (candidateId === undefined) {
            throw new Error("The policy transaction succeeded, but no policy is registered for this wallet. Check that the configured address is the deployed LifeInsurancePolicy contract.");
          }
          const candidate = await contract.policies(candidateId);
          const matchesCreatedPolicy =
            candidate.holder.toLowerCase() === signerAddress.toLowerCase() &&
            BigInt(candidate.minIncome) === signals[2] &&
            BigInt(candidate.minCreditScore) === signals[3] &&
            BigInt(candidate.maxMedicalRisk) === signals[4] &&
            BigInt(candidate.status) === 1n;
          if (!matchesCreatedPolicy) {
            throw new Error("The newest policy for this wallet does not match the submitted proof thresholds. Check the contract deployment before retrying.");
          }
          activePolicyId = BigInt(candidateId);
        }
        setPolicyId(activePolicyId.toString());
      }
      rememberSelectedPolicy(activePolicyId);
      setPoliciesRefreshVersion((version) => version + 1);

      if (txHash) {
        const previousReceipt = await provider.getTransactionReceipt(txHash);
        if (revision !== workflowRevision.current) return;
        if (previousReceipt?.status === 1) {
          rememberSelectedPolicy(activePolicyId);
          setVerified(true);
          setShowPaymentModal(true);
          setPoliciesRefreshVersion((version) => version + 1);
          return;
        }
        if (!previousReceipt) {
          throw new Error("The previous proof transaction is still pending. Wait for it to finish before retrying.");
        }
      }

      const tx = await contract.submitEligibilityProof(activePolicyId, a, b, c, signals);
      if (revision !== workflowRevision.current) return;
      setTxHash(tx.hash);
      await tx.wait();
      if (revision !== workflowRevision.current) return;
      rememberSelectedPolicy(activePolicyId);
      setVerified(true);
      setShowPaymentModal(true);
      setPoliciesRefreshVersion((version) => version + 1);
    } catch (err) {
      if (revision === workflowRevision.current) {
        setRealZkpError(err?.shortMessage || err?.message || "Real ZKP generation/verification failed.");
      }
    } finally {
      if (revision === workflowRevision.current) {
        operationActive.current = false;
        setZkpBusy(false);
      }
    }
  }

  async function payFirstPremium(targetPolicyId = policyId) {
    if (!targetPolicyId || paymentBusy) return;
    const policyAddress = import.meta.env.VITE_POLICY_CONTRACT_ADDRESS;
    if (!policyAddress) {
      setPaymentError("Missing VITE_POLICY_CONTRACT_ADDRESS in environment variables.");
      return;
    }

    try {
      setPaymentError("");
      setPaymentBusy(true);
      const activeChainId = await window.ethereum.request({ method: "eth_chainId" });
      if (BigInt(activeChainId) !== BigInt(configuredChainId)) {
        throw new Error("Switch MetaMask to chain ID " + configuredChainId + " before confirming the demo payment.");
      }
      const provider = new BrowserProvider(window.ethereum);
      const signer = await provider.getSigner();
      const contract = new Contract(policyAddress, ["function payFirstPremium(uint256) external"], signer);
      const tx = await contract.payFirstPremium(BigInt(targetPolicyId));
      setPaymentTxHash(tx.hash);
      const receipt = await tx.wait();
      if (receipt?.status !== 1) throw new Error("The demo payment transaction did not complete.");
      setPremiumPaid(true);
      setShowPaymentModal(false);
      setPoliciesRefreshVersion((version) => version + 1);
    } catch (err) {
      setPaymentError(err?.shortMessage || err?.message || "Could not record the demo premium payment.");
    } finally {
      setPaymentBusy(false);
    }
  }

  function resumePremiumPayment(targetPolicyId) {
    setPolicyId(String(targetPolicyId));
    setStep(4);
    setVerified(true);
    setPremiumPaid(false);
    setPaymentError("");
    setPaymentTxHash("");
    setDashboardView("onboarding");
    setShowPaymentModal(true);
  }

  function renderZkpInspector() {
    if (!zkpData?.publicSignals || zkpData.publicSignals.length !== 6) return null;
    const pub = zkpData.publicSignals;
    const priv = zkpData.privateWitness || {};
    const calldataPreview = JSON.stringify(
      {
        function: "submitEligibilityProof(policyId, a, b, c, publicSignals[6])",
        a: zkpData.calldata ? zkpData.calldata.a.map((v) => v.toString()) : [],
        b: zkpData.calldata ? zkpData.calldata.b.map((row) => row.map((v) => v.toString())) : [],
        c: zkpData.calldata ? zkpData.calldata.c.map((v) => v.toString()) : [],
        publicSignals: pub,
      },
      null,
      2
    );
    return (
      <section className="zkp-inspector" aria-label="ZKP Input and Output Privacy Inspector">
        <div className="zkp-inspector-head">
          <div>
            <span className="declaration-kicker">GROTH16 · BN254 · POSEIDON NULLIFIER</span>
            <h3>ZKP Input / Output &amp; Privacy Inspector</h3>
          </div>
          <div className="zkp-inspector-meta">
            {zkpData.proveMs ? <span className="zkp-pill">Proved locally in {zkpData.proveMs} ms</span> : null}
            <button
              type="button"
              className="zkp-toggle-btn"
              onClick={() => setRevealPrivateWitness((prev) => !prev)}
            >
              {revealPrivateWitness ? <EyeOff size={14} /> : <Eye size={14} />}
              {revealPrivateWitness ? "Mask private witness" : "Reveal private witness"}
            </button>
          </div>
        </div>
        <div className="zkp-inspector-grid">
          <div className="zkp-col zkp-col-private">
            <div className="zkp-col-head">
              <strong>Private Inputs (Witness)</strong>
              <span className="zkp-badge zkp-badge-private"><LockKeyhole size={12} /> Browser only · Never sent on-chain</span>
            </div>
            <dl className="zkp-kv-list">
              <div><dt>income</dt><dd>{revealPrivateWitness ? `INR ${Number(priv.income || 0).toLocaleString("en-IN")}` : "••••••••"}</dd></div>
              <div><dt>creditScore</dt><dd>{revealPrivateWitness ? priv.creditScore : "•••"}</dd></div>
              <div><dt>medicalRisk</dt><dd>{revealPrivateWitness ? `${priv.medicalRisk} / 100` : "•• / 100"}</dd></div>
              <div><dt>secretSalt (128-bit)</dt><dd title={revealPrivateWitness ? priv.secretSalt : "Hidden"}>{revealPrivateWitness ? shortenValue(priv.secretSalt, 10, 6) : "••••••••••••••••"}</dd></div>
            </dl>
          </div>
          <div className="zkp-col zkp-col-public">
            <div className="zkp-col-head">
              <strong>Public Signals (Sent On-Chain)</strong>
              <span className="zkp-badge zkp-badge-public"><ShieldCheck size={12} /> Verified by Groth16Verifier.sol</span>
            </div>
            <dl className="zkp-kv-list">
              <div><dt>[0] eligible (output)</dt><dd className="zkp-ok">{pub[0] === "1" ? "1 (Eligible)" : "0 (Ineligible)"}</dd></div>
              <div><dt>[1] nullifierHash (Poseidon)</dt><dd title={pub[1]}>{shortenValue(pub[1], 12, 8)}</dd></div>
              <div><dt>[2] minIncome (plan)</dt><dd>INR {Number(pub[2]).toLocaleString("en-IN")}</dd></div>
              <div><dt>[3] minCreditScore (plan)</dt><dd>{pub[3]}</dd></div>
              <div><dt>[4] maxMedicalRisk (plan)</dt><dd>{pub[4]}</dd></div>
              <div><dt>[5] holderAddress (wallet)</dt><dd title={pub[5]}>{shorten(zkpData.walletAddress || account)}</dd></div>
            </dl>
          </div>
        </div>
        <details className="zkp-calldata-details">
          <summary>Inspect exact Groth16 proof π &amp; Solidity calldata sent to blockchain (zero raw records)</summary>
          <pre className="zkp-calldata-pre">{calldataPreview}</pre>
        </details>
      </section>
    );
  }

  // Public home page and account screens.
  if (!isAuthenticated) {
    if (currentView === "home") {
      return <LandingPage onLogin={() => setCurrentView("login")} onRegister={() => setCurrentView("register")} />;
    }
    return (
      <div className="auth-shell">
          {currentView === "login" ? (
            <Login 
              setView={setCurrentView} 
              onLoginSuccess={(identity) => {
                setLoginIdentity(identity);
                localStorage.setItem("insurechain:login-identity", JSON.stringify(identity));
                setIsAuthenticated(true);
              }}
              onHome={() => setCurrentView("home")}
            />
          ) : (
            <Register 
              setView={setCurrentView} 
              onHome={() => setCurrentView("home")}
            />
          )}
      </div>
    );
  }

  // --- 4. SHOW METAMASK CONNECT IF NO WALLET FOUND ---
  if (showLogin || !account) {
    return (
      <div className="app-shell login-shell">
        <header className="topbar">
          <div className="brand">
            <div className="brand-mark"><ShieldCheck size={21} /></div>
            <div>
              <div className="brand-name">InsureChain</div>
              <div className="brand-sub">ZKP LIFE INSURANCE</div>
            </div>
          </div>
          <div className="top-actions">
            <button className="button button-outline button-small" onClick={disconnect}><ArrowLeft size={14} /> Back to sign in</button>
          </div>
        </header>

        <main className="login-main">
          <section className="login-card">
            <div className="card-icon"><Wallet size={28} /></div>
            <h2>Connect your wallet</h2>
            <p>Connect your MetaMask wallet to launch the live ZKP insurance protocol.</p>
            <button className="primary-btn wallet-btn" onClick={connectWallet} disabled={connecting}>
              {connecting ? <RefreshCw className="spin" size={19} /> : <Wallet size={19} />}
              {connecting ? "Connecting..." : "Connect MetaMask"}
            </button>
            {error && <div className="error-box"><X size={16} /><span>{error}</span></div>}
          </section>
        </main>
      </div>
    );
  }

  if (dashboardView === "overview") {
    return <DashboardOverview account={account} wrongNetwork={wrongNetwork} networkError={error} onSwitchNetwork={switchToConfiguredNetwork} onStart={startOnboarding} onPayPremium={resumePremiumPayment} onLogout={disconnect} userPolicies={userPolicies} policiesLoading={policiesLoading} policiesError={policiesError} />;
  }

  // --- 5. MAIN DASHBOARD ---
  return (
    <div className="app-shell dashboard-shell">
      <header className="dashboard-topbar">
        <div className="brand">
          <div className="brand-mark"><ShieldCheck size={21} /></div>
          <div>
            <div className="brand-name">InsureChain</div>
            <div className="brand-sub">LIVE ZKP PROTOCOL</div>
          </div>
        </div>
        <div className="top-actions">
          <div className="wallet-pill"><Wallet size={15} />{shorten(account)}</div>
          <button className="button button-outline button-small" onClick={() => setDashboardView("overview")}>Dashboard</button>
          <button className="icon-btn" onClick={disconnect}><LogOut size={17} /></button>
        </div>
      </header>

      <main className="dashboard">
        <div className="welcome-row">
          <div>
            <div className="eyebrow">PRODUCTION WORKFLOW</div>
            <h1>Live ZKP Policy Onboarding</h1>
            <p>Input your private metrics to compute zero-knowledge proofs locally and verify them on-chain.</p>
          </div>
          <div className="status-badge">
            {verified ? <Check size={16} /> : <Activity size={16} />}
            {verified ? "Proof Verified" : "Active Session"}
          </div>
        </div>

        <div className="stepper">
          {STEPS.map((item) => {
            const Icon = item.icon;
            const done = item.id < step || (item.id === 4 && verified);
            const active = item.id === step && !verified;
            return (
              <div className="step-wrap" key={item.id}>
                <div className={`step ${done ? "done" : ""} ${active ? "active" : ""}`}>
                  <div className="step-icon">{done ? <Check size={17} /> : <Icon size={17} />}</div>
                  <div><span>STEP {item.id}</span><strong>{item.title}</strong></div>
                </div>
                {item.id < STEPS.length && <ChevronRight className="step-arrow" size={17} />}
              </div>
            );
          })}
        </div>

        {wrongNetwork && <div className="network-warning"><div><strong>MetaMask is on the wrong network</strong><span>Switch to chain ID {configuredChainId} to submit the proof.</span></div><button className="button button-primary button-small" onClick={switchToConfiguredNetwork}>Switch network <ArrowRight size={14}/></button></div>}

        <section className="content-grid">
          <div className="main-panel">
            {step === 1 && (
              <div className="panel-content">
                <h2>{chosenProvider ? `Eligibility demo for ${chosenProvider.name}` : "Choose your life insurance plan"}</h2>
                <p>Select one of the providers and featured plans listed on the dashboard. The choice is attached to your InsureChain eligibility record. Eligibility thresholds are demo inputs; this prototype does not import insurer underwriting rules, submit an application, or purchase coverage.</p>
                <label className="onboarding-label" htmlFor="selected-provider">Life insurance provider and plan</label>
                <select id="selected-provider" className="onboarding-input provider-select" value={selectedProvider} disabled={zkpBusy || Boolean(policyId)} onChange={(event) => {
                  const nextProvider = event.target.value;
                  if (nextProvider !== selectedProvider) {
                    termsAcceptanceRef.current = null;
                  }
                  setSelectedProvider(nextProvider);
                }}>
                  <option value="">Select a provider and plan</option>
                  {INSURANCE_PROVIDERS.map((providerOption) => <option key={providerOption.id} value={providerOption.id}>{providerOption.name} — {providerOption.plan}</option>)}
                </select>
                {chosenProvider && <div className="selected-provider-note"><ShieldCheck size={16} /><span>Selected plan: <strong>{chosenProvider.name} · {chosenProvider.plan}</strong>. The on-chain demo records eligibility thresholds and verification status; it does not buy this insurer’s policy.</span></div>}
                <button className="primary-btn" disabled={!chosenProvider || zkpBusy} onClick={openCustomerDetails}>
                  Enter Customer Details <ArrowRight size={18} />
                </button>
              </div>
            )}

            {step === 2 && (
              <div className="panel-content">
                <button className="panel-back" onClick={() => setStep(1)}><ArrowLeft size={15}/> Back to policy overview</button>
                <h2>Income & Medical Self-Declaration</h2>
                <p>Enter the requested Form 16 and health details honestly. Inputs are processed in this browser for the demo proof; no document or diagnosis is independently verified.</p>
                <div className="declaration-sections">
                  <section className="declaration-card" aria-labelledby="form16-title">
                    <span className="declaration-kicker">PART 1</span>
                    <h3 id="form16-title">Form 16 income declaration</h3>
                    <p>Enter the PAN and annual income shown on your Form 16. This demo does not upload or authenticate the document.</p>
                    <label className="onboarding-label">PAN card number
                      <input className="onboarding-input" name="panNumber" type="text" autoComplete="off" maxLength="10" pattern="[A-Z]{5}[0-9]{4}[A-Z]" title="Enter a valid 10-character PAN" value={formData.panNumber} onChange={handlePanChange} required disabled={zkpBusy} />
                    </label>
                    <label className="onboarding-label">Annual income (INR)
                      <input className="onboarding-input" name="income" type="number" min="0" step="1" inputMode="numeric" value={formData.income} onChange={handleInputChange} required disabled={zkpBusy} />
                    </label>
                    <label className="onboarding-label">Credit score (CIBIL 300–900)
                      <input className="onboarding-input" name="creditScore" type="number" min="300" max="900" step="1" inputMode="numeric" value={formData.creditScore} onChange={handleInputChange} required disabled={zkpBusy} />
                    </label>
                    <div className="declaration-note">
                      On-chain plan thresholds ({chosenProvider?.initials || "Plan"}): Income ≥ INR {Number(chosenProvider?.minIncome ?? formData.minIncome).toLocaleString("en-IN")} · Credit ≥ {chosenProvider?.minCreditScore ?? formData.minCreditScore} · Medical risk ≤ {chosenProvider?.maxMedicalRisk ?? formData.maxMedicalRisk}.
                    </div>
                  </section>
                  <section className="declaration-card" aria-labelledby="medical-title">
                    <span className="declaration-kicker">PART 2</span>
                    <h3 id="medical-title">Medical health self-declaration</h3>
                    <p>Declare your health history honestly. This is a demo scoring rule, not medical advice or insurer underwriting.</p>
                    <div className="declaration-vitals">
                      <label className="onboarding-label">Height (cm)
                        <input className="onboarding-input" name="heightCm" type="number" min="50" max="250" step="0.1" value={formData.heightCm} onChange={handleInputChange} required disabled={zkpBusy} />
                      </label>
                      <label className="onboarding-label">Weight (kg)
                        <input className="onboarding-input" name="weightKg" type="number" min="10" max="500" step="0.1" value={formData.weightKg} onChange={handleInputChange} required disabled={zkpBusy} />
                      </label>
                    </div>
                    <div className="bmi-summary"><span>Calculated BMI</span><strong>{calculateBmi(formData.heightCm, formData.weightKg)?.toFixed(1) || "--"}</strong></div>
                    <fieldset className="declaration-fieldset">
                      <legend>Pre-existing chronic conditions</legend>
                      <div className="declaration-options">
                        {["Diabetes", "Hypertension (high blood pressure)", "Asthma", "Thyroid issues", "High cholesterol", "None"].map((item) => <label className="declaration-option" key={item}><input type="checkbox" checked={formData.chronicConditions.includes(item)} onChange={() => toggleDeclarationItem("chronicConditions", item)} disabled={zkpBusy} /><span>{item}</span></label>)}
                      </div>
                    </fieldset>
                    <fieldset className="declaration-fieldset">
                      <legend>Critical illness history</legend>
                      <div className="declaration-options">
                        {["Heart disease", "Stroke", "Cancer", "Tumours", "Kidney disorders", "Liver problems", "None"].map((item) => <label className="declaration-option" key={item}><input type="checkbox" checked={formData.criticalIllnesses.includes(item)} onChange={() => toggleDeclarationItem("criticalIllnesses", item)} disabled={zkpBusy} /><span>{item}</span></label>)}
                      </div>
                    </fieldset>
                    <div className="bmi-summary medical-risk-summary"><span>Calculated demo medical-risk score</span><strong>{calculateDemoMedicalRisk(formData)} / 100</strong></div>
                  </section>
                </div>
                <div className="declaration-disclaimer">The proof checks the entered income and calculated demo risk against demo thresholds. It does not authenticate Form 16, verify PAN, or diagnose conditions; PAN and health declarations are not sent to the contract.</div>
                {realZkpError && <div className="error-box" style={{ marginBottom: 16 }}><X size={16} /><span>{realZkpError}</span></div>}
                <button className="primary-btn" onClick={processDataCollection} disabled={zkpBusy}>
                  {zkpBusy ? "Generating ZKP Hash..." : "Generate ZKP & Lock Records"} <Fingerprint size={18} />
                </button>
              </div>
            )}

            {step === 3 && (
              <div className="panel-content">
                <button className="panel-back" onClick={() => setStep(2)}><ArrowLeft size={15}/> Back to edit details</button>
                <h2>ZKP Generated & Ready for Submission</h2>
                <p>Your health and financial records have been converted into a Zero-Knowledge Proof locally. Review your cryptographic ZKP hash code below before submitting on-chain.</p>
                
                {zkpHash && (
                  <div className="privacy-callout" style={{ margin: "16px 0" }}>
                    <Fingerprint size={18} />
                    <div>
                      <strong>Health & Financial ZKP Hash:</strong>
                      <span>{zkpHash}</span>
                    </div>
                  </div>
                )}

                {renderZkpInspector()}

                <button className="primary-btn" disabled={zkpBusy || wrongNetwork || !chosenProvider} onClick={openTermsReview}>
                  Review Terms & Submit Proof <ArrowRight size={18} />
                </button>
              </div>
            )}

            {step === 4 && (
              <div className="panel-content">
                <button className="panel-back" disabled={zkpBusy || verified} onClick={() => setStep(3)}><ArrowLeft size={15}/> Back to proof review</button>
                <h2>On-chain Verification</h2>
                <div className={`verification-result ${verified ? "verified" : ""}`}>
                  <div>
                    <strong>{verified ? "ZKP Successfully Verified On-Chain!" : zkpBusy ? "Submitting Policy & Proof Transactions…" : realZkpError ? "Verification needs attention" : "Proof ready to submit"}</strong>
                    <span>{verified ? "Your smart contract verified the Groth16 cryptographic proof directly." : zkpBusy ? "Please approve the transaction in MetaMask when prompted." : realZkpError ? "Review the error below, then retry after correcting the issue." : "Submit the proof to continue."}</span>
                  </div>
                </div>

                {realZkpError && <div className="error-box" style={{ marginTop: 16 }}><X size={16} /><span>{realZkpError}</span></div>}
                
                {zkpHash && (
                  <div className="privacy-callout" style={{ marginTop: 16 }}>
                    <Fingerprint size={18} />
                    <div>
                      <strong>Health & Financial ZKP Hash:</strong>
                      <span>{zkpHash}</span>
                    </div>
                  </div>
                )}

                {policyTxHash && (
                  <div className="privacy-callout" style={{ marginTop: 12 }}>
                    <ExternalLink size={18} />
                    <div>
                      <strong>Policy Creation Tx Hash:</strong>
                      <span>{policyTxHash}</span>
                    </div>
                  </div>
                )}

                {txHash && (
                  <div className="privacy-callout" style={{ marginTop: 12 }}>
                    <ExternalLink size={18} />
                    <div>
                      <strong>Proof Verification Tx Hash:</strong>
                      <span>{txHash}</span>
                    </div>
                  </div>
                )}

                {renderZkpInspector()}

                {verified && !premiumPaid && <button className="primary-btn" onClick={() => setShowPaymentModal(true)} disabled={paymentBusy || wrongNetwork} style={{ marginTop: 16 }}>
                  {paymentBusy ? "Recording demo payment..." : "Pay first premium & activate policy"} <ArrowRight size={18} />
                </button>}
                {verified && premiumPaid && <button className="primary-btn" onClick={() => { setDashboardView("overview"); setPoliciesRefreshVersion((version) => version + 1); }} style={{ marginTop: 16 }}>
                  View my policies <ArrowRight size={18} />
                </button>}

                {!verified && (
                  <button className="primary-btn" onClick={generateAndVerifyOnChain} disabled={zkpBusy || wrongNetwork} style={{ marginTop: 16 }}>
                    {zkpBusy ? "Executing On-Chain Tx..." : "Retry Verification"} <ShieldCheck size={18} />
                  </button>
                )}
              </div>
            )}
          </div>
        </section>
      </main>
      {showCustomerDetails && <div className="terms-modal-backdrop customer-details-backdrop" role="presentation">
        <section className="terms-modal customer-details-modal" role="dialog" aria-modal="true" aria-labelledby="customer-details-title">
          <div className="terms-modal-heading"><div><span className="eyebrow section-eyebrow">POLICYHOLDER INFORMATION</span><h2 id="customer-details-title">Customer details</h2><p>These details will be attached to this policy record in this browser.</p></div><button className="terms-modal-close" type="button" aria-label="Close customer details" onClick={() => setShowCustomerDetails(false)}><X size={20}/></button></div>
          <form onSubmit={continueToDataInput}>
            <div className="customer-details-form">
              <div className="customer-details-grid">
                <label className="onboarding-label">Customer name<input className="onboarding-input" name="name" autoComplete="name" value={customerDetails.name} onChange={handleCustomerDetailsChange} required /></label>
                <label className="onboarding-label">Mobile number<input className="onboarding-input" name="mobile" type="tel" inputMode="numeric" autoComplete="tel" maxLength="10" pattern="[0-9]{10}" title="Enter a 10-digit mobile number" value={customerDetails.mobile} onChange={(event) => setCustomerDetails((previous) => ({ ...previous, mobile: event.target.value.replace(/\D/g, "").slice(0, 10) }))} required /></label>
                <label className="onboarding-label">Email ID<input className="onboarding-input" name="email" type="email" autoComplete="email" value={customerDetails.email} onChange={handleCustomerDetailsChange} required /></label>
                <label className="onboarding-label">Aadhaar number<input className="onboarding-input" name="aadhaarNumber" inputMode="numeric" value={customerDetails.aadhaarNumber} onChange={handleCustomerDetailsChange} readOnly={Boolean(loginIdentity.aadhaarNumber)} maxLength="12" pattern="[0-9]{12}" required /></label>
                <label className="onboarding-label">Date of birth<input className="onboarding-input" name="dob" type="date" value={customerDetails.dob} onChange={handleCustomerDetailsChange} readOnly={Boolean(loginIdentity.dob)} required /></label>
                <label className="onboarding-label customer-address-field">Address<textarea className="onboarding-input customer-address-input" name="address" autoComplete="street-address" rows="3" value={customerDetails.address} onChange={handleCustomerDetailsChange} required /></label>
              </div>
              <div className="customer-details-privacy"><LockKeyhole size={16}/><span>Aadhaar, date of birth, and contact details are saved in this browser for dashboard display. They are not written to the policy contract or blockchain.</span></div>
              <div className="terms-modal-actions"><button type="button" className="button button-outline" onClick={() => setShowCustomerDetails(false)}>Cancel</button><button type="submit" className="button button-primary">Continue to Data Input <ArrowRight size={15}/></button></div>
            </div>
          </form>
        </section>
      </div>}
      {showPaymentModal && <div className="terms-modal-backdrop payment-modal-backdrop" role="presentation">
        <section className="terms-modal payment-modal" role="dialog" aria-modal="true" aria-labelledby="payment-modal-title">
          <div className="terms-modal-heading"><div><span className="eyebrow section-eyebrow">DEMO PAYMENT GATEWAY</span><h2 id="payment-modal-title">Pay the first premium</h2><p>Policy #{policyId || "?"} - simulated payment only</p></div><button className="terms-modal-close" type="button" aria-label="Close payment dialog" onClick={() => setShowPaymentModal(false)} disabled={paymentBusy}><X size={20}/></button></div>
          <div className="payment-modal-content">
            <div className="payment-amount-row"><span>First premium</span><strong>0.00 <small>DEMO</small></strong></div>
            <div className="customer-details-privacy"><ShieldCheck size={16}/><span>This is a dummy payment. No real payment is collected. MetaMask will ask you to confirm a local transaction that records the demo payment and activates the policy.</span></div>
            {paymentError && <div className="error-box" role="alert"><X size={16}/><span>{paymentError}</span></div>}
            {paymentTxHash && <div className="privacy-callout payment-tx-hash"><ExternalLink size={17}/><div><strong>Demo payment transaction:</strong><span>{paymentTxHash}</span></div></div>}
            <div className="terms-modal-actions"><button type="button" className="button button-outline" onClick={() => setShowPaymentModal(false)} disabled={paymentBusy}>Pay later</button><button type="button" className="button button-primary" onClick={() => payFirstPremium()} disabled={paymentBusy || wrongNetwork || !policyId}>{paymentBusy ? "Confirming demo payment..." : "Pay demo premium & activate"} <ArrowRight size={15}/></button></div>
          </div>
        </section>
      </div>}
      {showTermsModal && chosenProvider && <div className="terms-modal-backdrop" role="presentation">
        <section className="terms-modal" role="dialog" aria-modal="true" aria-labelledby="terms-modal-title">
          <div className="terms-modal-heading"><div><span className="eyebrow section-eyebrow">REQUIRED BEFORE ZKP ACTIVATION</span><h2 id="terms-modal-title">Review {chosenProvider.name} plan terms</h2><p>{chosenProvider.plan} · {chosenProvider.termsVersion}</p></div><button className="terms-modal-close" type="button" aria-label="Close terms" onClick={() => setShowTermsModal(false)}><X size={20}/></button></div>
          <div className="terms-modal-scroll">
            <div className="terms-source-note"><ShieldCheck size={17}/><span>This plan-specific summary is based on the insurer’s published material. Exact benefits, eligibility, exclusions, and charges depend on the option selected and the issued policy schedule. Read the full insurer document before proceeding.</span></div>
            <ol>{chosenProvider.terms.map((term, index) => <li key={`${chosenProvider.id}-terms-${index}`}>{term}</li>)}</ol>
            <a className="terms-source-link" href={chosenProvider.termsSourceUrl} target="_blank" rel="noreferrer">Open the insurer’s official terms source <ExternalLink size={14}/></a>
            <p className="terms-reviewed-date">Summary version {chosenProvider.termsVersion}. Source checked 7 October 2026. Insurer documents can change; the linked contract and policy schedule control.</p>
          </div>
          <div className="terms-modal-acknowledgements">
            <label><input type="checkbox" checked={termsConfirmed} onChange={(event) => setTermsConfirmed(event.target.checked)}/><span>I have reviewed and accept the plan-specific terms summary above.</span></label>
            <label><input type="checkbox" checked={demoNoticeAccepted} onChange={(event) => setDemoNoticeAccepted(event.target.checked)}/><span>I understand this is an InsureChain eligibility demo. This acceptance does not apply for, purchase, issue, or activate insurance coverage with the insurer.</span></label>
            <div className="terms-modal-actions"><button type="button" className="button button-outline" onClick={() => setShowTermsModal(false)}>Review later</button><button type="button" className="button button-primary" disabled={!termsConfirmed || !demoNoticeAccepted || zkpBusy} onClick={acceptTermsAndContinue}>{zkpBusy ? "Submitting…" : "Accept terms & submit proof"} <ArrowRight size={15}/></button></div>
          </div>
        </section>
      </div>}
    </div>
  );
}

export default App;
