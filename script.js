/* ============================================
   CTC CALCULATOR — FIREBASE AUTH + LOGIC
   New Labour Code | Cross-Device Login System
   LWF + PT: State-wise Auto Calculation
   Health Insurance: Manual Entry (Employer Contribution)
  ✅ PF Mandatory threshold preserved at ₹15,000 (EPF Act)
   ✅ BULK UPLOAD — FULL INDIVIDUAL-LEVEL PARITY
   ✅ computeCTC accepts leavesPerYear param
   ✅ BULK SEARCH — Search by Name/Code/Branch/Any Field
   ✅ REVERSE CALC — Final CTC / Initial CTC / Cash → Gross
   ✅ INPUT MODE SWITCHING — Gross / Final CTC / Initial CTC / Cash
   ✅ BONUS — Configurable Base (Min Wage / Basic / Gross) + Bulk Support
   ============================================ */

// 🔥 FIREBASE CONFIG
const firebaseConfig = {
  apiKey: "AIzaSyBYmsh-IgGPtx804pIWnc7UJ_AvlR51CIo",
  authDomain: "ctc-calculator-51f6d.firebaseapp.com",
  projectId: "ctc-calculator-51f6d",
  storageBucket: "ctc-calculator-51f6d.firebasestorage.app",
  messagingSenderId: "774507368996",
  appId: "1:774507368996:web:fb59fa486bece0bf4c3eb1",
  measurementId: "G-DBRLCZ7VL4"
};

firebase.initializeApp(firebaseConfig);
const auth = firebase.auth();
const db   = firebase.firestore();
const ACCOUNT_MAIL_ENDPOINT = 'https://script.google.com/macros/s/AKfycbxB3yLN4X4F1_MrzMRNnEJ3tgTsUTQxt1xvWUWdiBe7VAU47qjCpVlCC-2nI0c5faWRhQ/exec';
let passwordResetStep = 'email';
let pendingPasswordEmail = null;
let isCreatingAccount = false;

// ============== GLOBAL STATE ==============
let currentUser   = null;
let isAdmin       = false;
let currentUserId = null;
let leaveCountManual = 15;
let gratuityApplicable = 'Y';

let pfApplicable = 'Y';
let calcResult   = null;
let leaveMode    = 'auto';
let leaveApplicable = 'Y'; // 'Y' = Leave applicable, 'N' = No leave
let lwfMode      = 'auto';
let ptMode       = 'auto';

let pfBaseMode     = 'standard';
let pfAddVoluntary = false;
let pfVoluntaryPct = 0;
let pfSpecificAmt  = 0;
let pfEmployerRate = '12.5';
let ctcTreatment = 'additional';
let exGratiaMonthly = 0;
let pliMonthly = 0;

// PF policy values are kept in one place so the calculator, preview, bulk flow,
// and exports all use the same ceiling and contribution rules.
const PF_CONFIG = Object.freeze({
  EPFO_OLD_CEILING: 15000,
  EPFO_NEW_CEILING: 25000,
  EPFO_EFFECTIVE_DATE: '2026-09-17',
  EMPLOYEE_RATE: 0.12,
  EDLI_RATE: 0.005,
});

function roundCurrency(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function normalizeOptionalAmount(value) {
  if (value === null || value === undefined || String(value).trim() === '') return 0;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? roundCurrency(amount) : null;
}

function normalizeCalculationResult(result) {
  const normalized = Object.assign({}, result || {});
  const legacyExGratia = normalized.exGratiaMonthly ?? normalized.exGratia ?? normalized.exGratiaPli ?? 0;
  const legacyPLI = normalized.pliMonthly ?? normalized.pli ?? 0;
  normalized.exGratiaMonthly = normalizeOptionalAmount(legacyExGratia) || 0;
  normalized.pliMonthly = normalizeOptionalAmount(legacyPLI) || 0;
  const storedExGratiaAnnual = normalizeOptionalAmount(normalized.exGratiaAnnual);
  const storedPLIAnnual = normalizeOptionalAmount(normalized.pliAnnual);
  normalized.exGratiaAnnual = storedExGratiaAnnual === null || storedExGratiaAnnual === 0
    ? roundCurrency(normalized.exGratiaMonthly * 12)
    : storedExGratiaAnnual;
  normalized.pliAnnual = storedPLIAnnual === null || storedPLIAnnual === 0
    ? roundCurrency(normalized.pliMonthly * 12)
    : storedPLIAnnual;
  normalized.totalExGratiaPLI = roundCurrency(normalized.exGratiaMonthly + normalized.pliMonthly);
  normalized.totalExGratiaPLIAnnual = roundCurrency(normalized.exGratiaAnnual + normalized.pliAnnual);
  return normalized;
}

function getPFWages(basic, mode, specificAmount, ceiling) {
  switch (mode) {
    case 'full_basic':   return Math.max(0, basic);
    case 'specific_amt': return Math.max(0, specificAmount || 0);
    case 'standard':
    default:             return Math.min(Math.max(0, basic), ceiling);
  }
}

function calculatePFContributions(pfWages, employerRate, basic) {
  const employeePF = roundCurrency(pfWages * PF_CONFIG.EMPLOYEE_RATE);
  const employerPF = Math.round(pfWages * parseFloat(employerRate) / 100);
  const edli = employerRate === '12'
    ? 0
    : Math.round(pfWages * PF_CONFIG.EDLI_RATE);
  return { employeePF, employerPF, edli };
}

function getPFComparison(basic, mode, specificAmount, employerRate, pfEnabled) {
  if (!pfEnabled) {
    return { oldWages: 0, newWages: 0, oldEmployeePF: 0, newEmployeePF: 0, oldEmployerPF: 0, newEmployerPF: 0 };
  }
  const oldWages = getPFWages(basic, mode, specificAmount, PF_CONFIG.EPFO_OLD_CEILING);
  const newWages = getPFWages(basic, mode, specificAmount, PF_CONFIG.EPFO_NEW_CEILING);
  const oldPF = calculatePFContributions(oldWages, employerRate, basic);
  const newPF = calculatePFContributions(newWages, employerRate, basic);
  return {
    oldWages,
    newWages,
    oldEmployeePF: oldPF.employeePF,
    newEmployeePF: newPF.employeePF,
    oldEmployerPF: oldPF.employerPF,
    newEmployerPF: newPF.employerPF,
    oldEdli: oldPF.edli,
    newEdli: newPF.edli,
  };
}

// ============== BONUS STATE ==============
let bonusApplicable = 'Y';
let bonusBase = 'minwage'; // 'minwage' | 'basic' | 'gross'
let bonusPercentMode = 'default'; // 'default' | 'custom'
let bonusCustomPercent = 8.33;

// ============== INPUT MODE (Reverse Calc) ==============
let inputMode = 'gross'; // 'gross' | 'finalCTC' | 'initialCTC' | 'cash'

// ============== LWF STATE-WISE CONFIG ==============
// months: 'all' = Monthly | 'jun-dec' = Half Yearly (June & December) | 'dec' = Yearly (December)
// amount = Employee contribution | employerAmount = Employer contribution
const LWF_STATES = {
  AP:    { name: 'Andhra Pradesh',   frequency: 'Yearly',      months: 'dec',     amount: 30,   employerAmount: 70,   formula: null },
  CH:    { name: 'Chandigarh',       frequency: 'Monthly',     months: 'all',     amount: 5,    employerAmount: 20,   formula: null },
  CG:    { name: 'Chhattisgarh',     frequency: 'Half Yearly', months: 'jun-dec', amount: 15,   employerAmount: 45,   formula: null },
  DL:    { name: 'Delhi',            frequency: 'Half Yearly', months: 'jun-dec', amount: 0.75, employerAmount: 2.25, formula: null },
  Goa:   { name: 'Goa',              frequency: 'Half Yearly', months: 'jun-dec', amount: 60,   employerAmount: 180,  formula: null },
  GJ:    { name: 'Gujarat',          frequency: 'Half Yearly', months: 'jun-dec', amount: 6,    employerAmount: 12,   formula: null },
  HR:    { name: 'Haryana',          frequency: 'Monthly',     months: 'all',     amount: null, employerAmount: null, formula: 'hr' },
  FKL:   { name: 'Karnataka',        frequency: 'Yearly',      months: 'dec',     amount: 50,   employerAmount: 100,  formula: null },
  SKL:   { name: 'Kerala',           frequency: 'Monthly',     months: 'all',     amount: 50,   employerAmount: 50,   formula: null },
  MP:    { name: 'Madhya Pradesh',   frequency: 'Half Yearly', months: 'jun-dec', amount: 10,   employerAmount: 50,   formula: null },
  MH:    { name: 'Maharashtra',      frequency: 'Half Yearly', months: 'jun-dec', amount: 25,   employerAmount: 75,   formula: null },
  OD:    { name: 'Odisha',           frequency: 'Half Yearly', months: 'jun-dec', amount: 10,   employerAmount: 20,   formula: null },
  PB:    { name: 'Punjab',           frequency: 'Monthly',     months: 'all',     amount: 5,    employerAmount: 20,   formula: null },
  TN:    { name: 'Tamil Nadu',       frequency: 'Yearly',      months: 'dec',     amount: 20,   employerAmount: 40,   formula: null },
  TS:    { name: 'Telangana',        frequency: 'Yearly',      months: 'dec',     amount: 2,    employerAmount: 5,    formula: null },
  WB:    { name: 'West Bengal',      frequency: 'Half Yearly', months: 'jun-dec', amount: 3,    employerAmount: 30,   formula: null },
  OTHER: { name: 'Other',            frequency: '-',           months: 'none',    amount: 0,    employerAmount: 0,    formula: null },
};

// Haryana: Employee = 0.2% of Gross capped at Rs.35 | Employer = 2x Employee (capped at Rs.70)
const LWF_HR_EMPLOYEE_CAP = 35;

const LWF_STATE_ALIASES = {
  'AP':  ['AP','ANDHRA PRADESH','ANDHRAPRADESH'],
  'CH':  ['CH','CHANDIGARH'],
  'CG':  ['CG','CHHATTISGARH','CHATTISGARH'],
  'DL':  ['DL','DELHI'],
  'Goa': ['GOA','GA'],
  'GJ':  ['GJ','GUJARAT'],
  'HR':  ['HR','HARYANA'],
  'FKL': ['FKL','KA','KARNATAKA'],
  'SKL': ['SKL','KL','KERALA'],
  'MP':  ['MP','MADHYA PRADESH','MADHYAPRADESH'],
  'MH':  ['MH','MAHARASHTRA'],
  'OD':  ['OD','ODISHA','ORISSA'],
  'PB':  ['PB','PUNJAB'],
  'TN':  ['TN','TAMIL NADU','TAMILNADU'],
  'TS':  ['TS','TG','TELANGANA'],
  'WB':  ['WB','WEST BENGAL','WESTBENGAL'],
  'OTHER': ['OTHER','NONE','NA','NIL',''],
};

function resolveLWFStateCode(input) {
  if (!input) return null;
  const s = String(input).trim().toUpperCase();
  for (const [code, aliases] of Object.entries(LWF_STATE_ALIASES)) {
    if (aliases.includes(s)) return code;
  }
  return null;
}

function computeLWFAuto(stateCode, month, gross, hasLeaves) {
  if (!hasLeaves) return 0;
  if (!stateCode || !LWF_STATES[stateCode]) return 0;
  const state = LWF_STATES[stateCode];
  if (state.formula === 'hr') {
    const hrVal = Math.min(gross * 0.002, LWF_HR_EMPLOYEE_CAP);
    return Math.round(hrVal * 100) / 100;
  }
  const isDecember  = month === 12;
  const isJuneOrDec = month === 6 || month === 12;
  switch (state.months) {
    case 'all':     return state.amount;
    case 'dec':     return isDecember ? state.amount : 0;
    case 'jun-dec': return isJuneOrDec ? state.amount : 0;
    case 'none':    return 0;
    default:        return 0;
  }
}

function computeLWFEmployerAuto(stateCode, month, gross) {
  if (!stateCode || !LWF_STATES[stateCode]) return 0;
  const state = LWF_STATES[stateCode];
  const employerAmt = state.employerAmount !== undefined && state.employerAmount !== null ? state.employerAmount : state.amount;
  if (state.formula === 'hr') {
    const hrEmp = Math.min(gross * 0.002, LWF_HR_EMPLOYEE_CAP) * 2;
    return Math.round(hrEmp * 100) / 100;
  }
  const isDecember  = month === 12;
  const isJuneOrDec = month === 6 || month === 12;
  switch (state.months) {
    case 'all':     return employerAmt;
    case 'dec':     return isDecember ? employerAmt : 0;
    case 'jun-dec': return isJuneOrDec ? employerAmt : 0;
    case 'none':    return 0;
    default:        return 0;
  }
}

function setGratuity(val) {
  gratuityApplicable = val;
  const yesBtn = document.getElementById('gratuityYes');
  const noBtn  = document.getElementById('gratuityNo');
  const hint   = document.getElementById('gratuityHint');
  if (yesBtn) { yesBtn.classList.toggle('active', val === 'Y'); yesBtn.setAttribute('aria-checked', val === 'Y'); }
  if (noBtn)  { noBtn.classList.toggle('active', val === 'N');  noBtn.setAttribute('aria-checked', val === 'N'); }
  if (hint)   { hint.textContent = val === 'Y'
    ? 'Monthly Gratuity = Basic × 4.81% (added to Final CTC)'
    : 'Gratuity disabled — Rs.0 added to Final CTC';
    hint.style.color = val === 'Y' ? 'var(--text-muted)' : 'var(--danger)';
  }
  liveCalc();
}

function getLWFHint(stateCode, month, gross) {
  if (!stateCode || !LWF_STATES[stateCode]) return 'Select a state to see LWF rule';
  const state     = LWF_STATES[stateCode];
  const monthName = new Date(2024, month - 1, 1).toLocaleString('en-IN', { month: 'long' });
  if (stateCode === 'OTHER') return 'No LWF applicable for selected state';
  if (state.formula === 'hr') {
    const hrVal = gross * 0.002;
    const emp   = Math.min(hrVal, LWF_HR_EMPLOYEE_CAP);
    return 'Haryana (Monthly): Employee = Gross x 0.2% = Rs.' + hrVal.toFixed(2) + ' -> capped at Rs.' + LWF_HR_EMPLOYEE_CAP + ' -> Rs.' + emp.toFixed(2) + ' | Employer = 2x = Rs.' + (emp * 2).toFixed(2);
  }
  if (state.employerAmount !== undefined && state.employerAmount !== null && state.employerAmount !== state.amount) {
    const appMonths = { 'all': 'every month', 'dec': 'December only', 'jun-dec': 'June & December only', 'none': 'never' };
    const rule = appMonths[state.months] || '';
    const isApplicable = computeLWFAuto(stateCode, month, gross, true) > 0;
    return state.name + ': Employee Rs.' + state.amount + ' + Employer Rs.' + state.employerAmount + ' applicable ' + rule + '. ' + monthName + ' -> ' + (isApplicable ? 'APPLICABLE' : 'NOT applicable this month');
  }
  const appMonths    = { 'all': 'every month', 'dec': 'December only', 'jun-dec': 'June & December only', 'none': 'never' };
  const isApplicable = computeLWFAuto(stateCode, month, gross, true) > 0;
  const rule         = appMonths[state.months] || '';
  return state.name + ': Rs.' + state.amount + ' applicable ' + rule + '. ' + monthName + ' -> ' + (isApplicable ? 'APPLICABLE' : 'NOT applicable this month');
}

function setLWFMode(mode) {
  lwfMode = mode;
  const autoBtn       = document.getElementById('lwfAuto');
  const manualBtn     = document.getElementById('lwfManual');
  const autoWrapper   = document.getElementById('lwfAutoWrapper');
  const manualWrapper = document.getElementById('lwfManualWrapper');
  if (autoBtn)       autoBtn.classList.toggle('active', mode === 'auto');
  if (manualBtn)     manualBtn.classList.toggle('active', mode === 'manual');
  if (autoWrapper)   autoWrapper.classList.toggle('hidden', mode !== 'auto');
  if (manualWrapper) manualWrapper.classList.toggle('hidden', mode !== 'manual');
  if (mode === 'auto') updateLWFAuto();
  liveCalc();
}

function updateLWFAuto() {
  const stateEl  = document.getElementById('lwfState');
  const monthEl  = document.getElementById('lwfMonth');
  const resultEl = document.getElementById('lwfAutoValue');
  const hintEl   = document.getElementById('lwfAutoHint');
  if (!stateEl || !monthEl) return;
  const stateCode = stateEl.value;
  const month     = parseInt(monthEl.value) || 12;
  const gross     = parseFloat(document.getElementById('grossSalary')?.value) || 0;
  if (!stateCode) {
    if (resultEl) resultEl.textContent = 'Select Work State above';
    if (hintEl)   hintEl.textContent   = 'Select state and month to auto-calculate LWF';
    liveCalc();
    return;
  }
  const lwfVal     = computeLWFAuto(stateCode, month, gross, true);
  const lwfEmpVal  = computeLWFEmployerAuto(stateCode, month, gross);
  const hint       = getLWFHint(stateCode, month, gross);
  const state      = LWF_STATES[stateCode];
  const hasSplit   = state && (state.formula === 'hr' || (state.employerAmount !== undefined && state.employerAmount !== null && state.employerAmount !== state.amount));
  if (resultEl) {
    if (lwfVal > 0) {
      resultEl.textContent = hasSplit
        ? 'Employee: Rs.' + lwfVal + ' | Employer: Rs.' + lwfEmpVal
        : 'Rs.' + lwfVal;
      resultEl.style.color = 'var(--accent3)';
    } else {
      resultEl.textContent = stateCode === 'OTHER' ? 'Rs.0 (No LWF in this state)' : 'Rs.0 (Not applicable this month)';
      resultEl.style.color = 'var(--text-muted)';
    }
  }
  if (hintEl) hintEl.textContent = hint;
  liveCalc();
}

function getLWFValue() {
  if (lwfMode === 'manual') {
    return parseFloat(document.getElementById('lwfAmount')?.value) || 0;
  }
  const stateEl = document.getElementById('lwfState');
  const monthEl = document.getElementById('lwfMonth');
  if (!stateEl || !monthEl || !stateEl.value) return 0;
  const stateCode = stateEl.value;
  const month     = parseInt(monthEl.value) || 12;
  const gross     = parseFloat(document.getElementById('grossSalary')?.value) || 0;
  return computeLWFAuto(stateCode, month, gross, true);
}

function getLWFLabel() {
  if (lwfMode === 'manual') return 'LWF (Manual)';
  const stateEl = document.getElementById('lwfState');
  if (!stateEl || !stateEl.value) return 'LWF (Auto)';
  const state = LWF_STATES[stateEl.value];
  if (!state) return 'LWF (Auto)';
  return 'LWF - ' + (getWorkStateName() || state.name);
}

// ============== PROFESSIONAL TAX CONFIG ==============
const PT_STATES = {
  KA:  { name: 'Karnataka', rules: [{ min: 24999, max: null, amount: function(m) { return m === 2 ? 300 : 200; } }] },
  OD:  { name: 'Odisha', rules: [
    { min: 13305, max: 25000, amount: 125 },
    { min: 25001, max: null,  amount: function(m) { return m === 2 ? 300 : 200; } }
  ]},
  GJ:  { name: 'Gujarat', rules: [
    { min: 6000,  max: 0,    amount: 8 },
    { min: 9000,  max: 0,    amount: 0 },
    { min: 12000, max: null, amount: 200 }
  ]},
  MH:  { name: 'Maharashtra', rules: [
    { min: 7501,  max: 10000, amount: 175, gender: 'Male' },
    { min: 10001, max: null,  amount: function(m) { return m === 2 ? 300 : 200; }, gender: 'Male' },
    { min: 25001, max: null,  amount: function(m) { return m === 2 ? 300 : 200; }, gender: 'Female' }
  ]},
  MH1: { name: 'Maharashtra Metro', rules: [
    { min: 7501,  max: 10000, amount: 175, gender: 'Male' },
    { min: 10001, max: null,  amount: function(m) { return m === 2 ? 300 : 200; }, gender: 'Male' },
    { min: 25001, max: null,  amount: function(m) { return m === 2 ? 300 : 200; }, gender: 'Female' }
  ]},
  AP:  { name: 'Andhra Pradesh', rules: [
    { min: 15001, max: 20000, amount: 150 },
    { min: 20001, max: null,  amount: 200 }
  ]},
  TS:  { name: 'Telangana', rules: [
    { min: 15001, max: 20000, amount: 150 },
    { min: 20001, max: null,  amount: 200 }
  ]},
  AS:  { name: 'Assam', rules: [
    { min: 10001, max: 15000, amount: 150 },
    { min: 15001, max: 25000, amount: 180 },
    { min: 25001, max: null,  amount: 208 }
  ]},
  SK:  { name: 'Sikkim', rules: [
    { min: 20001, max: 30000, amount: 125 },
    { min: 30001, max: 40000, amount: 150 },
    { min: 40001, max: null,  amount: 200 }
  ]},
  KL:  { name: 'Kerala', rules: [
    { min: 12000,  max: 17999,  amount: 120,  month: 6 },
    { min: 18000,  max: 29999,  amount: 180,  month: 6 },
    { min: 30000,  max: 44999,  amount: 300,  month: 6 },
    { min: 45000,  max: 59999,  amount: 450,  month: 6 },
    { min: 60000,  max: 74999,  amount: 600,  month: 6 },
    { min: 75000,  max: 99999,  amount: 750,  month: 6 },
    { min: 100000, max: 124999, amount: 1000, month: 6 },
    { min: 125000, max: null,   amount: 1250, month: 6 }
  ]},
  PB:  { name: 'Punjab', rules: [{ min: 20833, max: null, amount: 200 }] },
  GA:  { name: 'Goa', rules: [
    { min: 15001, max: 25000, amount: 150 },
    { min: 25001, max: null,  amount: 200 }
  ]},
  BR:  { name: 'Bihar', rules: [
    { min: 25001, max: 41666,  amount: 83.33 },
    { min: 41667, max: 83333,  amount: 166.67 },
    { min: 83334, max: null,   amount: 208.33 }
  ]},
  MP:  { name: 'Madhya Pradesh', rules: [
    { min: 18751, max: 25000, amount: 125 },
    { min: 25001, max: 33333, amount: 166 },
    { min: 33334, max: null,  amount: function(m) { return m === 3 ? 208 : 212; } }
  ]},
  ML:  { name: 'Meghalaya', rules: [
    { min: 4167,  max: 6250,  amount: 16.50 },
    { min: 6251,  max: 8333,  amount: 25 },
    { min: 8334,  max: 12500, amount: 41.50 },
    { min: 12501, max: 16666, amount: 62.50 },
    { min: 16667, max: 20833, amount: 83.33 },
    { min: 20834, max: 25000, amount: 104.16 },
    { min: 25001, max: 29166, amount: 125 },
    { min: 29167, max: 33333, amount: 150 },
    { min: 33334, max: 37500, amount: 175 },
    { min: 37501, max: 41666, amount: 200 },
    { min: 41667, max: null,  amount: 208 }
  ]},
  WB:  { name: 'West Bengal', rules: [
    { min: 10001, max: 15000, amount: 110 },
    { min: 15001, max: 25000, amount: 130 },
    { min: 25001, max: 40000, amount: 150 },
    { min: 40001, max: null,  amount: 200 }
  ]},
  TN:  { name: 'Tamil Nadu', rules: [
    { min: 21001, max: 30000, amount: 30 },
    { min: 30001, max: 45000, amount: 70.83 },
    { min: 45001, max: 60000, amount: 155 },
    { min: 60001, max: 75000, amount: 171 },
    { min: 75001, max: null,  amount: 208 }
  ]},
  TR:  { name: 'Tripura', rules: [
    { min: 7501,  max: 15000, amount: 150 },
    { min: 15001, max: null,  amount: 208 }
  ]},
  JH:  { name: 'Jharkhand', rules: [
    { min: 25001, max: 41666, amount: 100 },
    { min: 41667, max: 66666, amount: 150 },
    { min: 66667, max: 83333, amount: 175 },
    { min: 83334, max: null,  amount: 208 }
  ]},
  MN:  { name: 'Manipur', rules: [
    { min: 4168,  max: 6250,  amount: 100 },
    { min: 6251,  max: 8333,  amount: 167 },
    { min: 8334,  max: 10416, amount: 200 },
    { min: 10417, max: null,  amount: function(m) { return m === 3 ? 208 : 212; } }
  ]},
  OTHER: { name: 'Other', rules: [] }
};

const PT_STATE_ALIASES = {
  'KA':  ['KA','KARNATAKA'],
  'OD':  ['OD','ODISHA','ORISSA'],
  'GJ':  ['GJ','GUJARAT'],
  'MH':  ['MH','MAHARASHTRA'],
  'MH1': ['MH1','MAHARASHTRA METRO','MAHARASHTRAMETRO','MH METRO'],
  'AP':  ['AP','ANDHRA PRADESH','ANDHRAPRADESH'],
  'TS':  ['TS','TELANGANA'],
  'AS':  ['AS','ASSAM'],
  'SK':  ['SK','SIKKIM'],
  'KL':  ['KL','KERALA'],
  'PB':  ['PB','PUNJAB'],
  'GA':  ['GA','GOA'],
  'BR':  ['BR','BIHAR'],
  'MP':  ['MP','MADHYA PRADESH','MADHYAPRADESH'],
  'ML':  ['ML','MEGHALAYA'],
  'WB':  ['WB','WEST BENGAL','WESTBENGAL'],
  'TN':  ['TN','TAMIL NADU','TAMILNADU'],
  'TR':  ['TR','TRIPURA'],
  'JH':  ['JH','JHARKHAND'],
  'MN':  ['MN','MANIPUR'],
  'OTHER': ['OTHER','NONE','NA','NIL','NO PT','','NOPT'],
};

// ============== WORK STATE (one state for both PT and LWF) ==============
// Each state maps to its PT code and LWF code. 'OTHER' means that state has no
// PT (or no LWF) in the tables above, so that component comes out as Rs.0.
const WORK_STATES = {
  AP:    { name: 'Andhra Pradesh',    pt: 'AP',    lwf: 'AP'    },
  AS:    { name: 'Assam',             pt: 'AS',    lwf: 'OTHER' },
  BR:    { name: 'Bihar',             pt: 'BR',    lwf: 'OTHER' },
  CH:    { name: 'Chandigarh',        pt: 'OTHER', lwf: 'CH'    },
  CG:    { name: 'Chhattisgarh',      pt: 'OTHER', lwf: 'CG'    },
  DL:    { name: 'Delhi',             pt: 'OTHER', lwf: 'DL'    },
  GA:    { name: 'Goa',               pt: 'GA',    lwf: 'Goa'   },
  GJ:    { name: 'Gujarat',           pt: 'GJ',    lwf: 'GJ'    },
  HR:    { name: 'Haryana',           pt: 'OTHER', lwf: 'HR'    },
  JH:    { name: 'Jharkhand',         pt: 'JH',    lwf: 'OTHER' },
  KA:    { name: 'Karnataka',         pt: 'KA',    lwf: 'FKL'   },
  KL:    { name: 'Kerala',            pt: 'KL',    lwf: 'SKL'   },
  MP:    { name: 'Madhya Pradesh',    pt: 'MP',    lwf: 'MP'    },
  MH:    { name: 'Maharashtra',       pt: 'MH',    lwf: 'MH'    },
  MH1:   { name: 'Maharashtra Metro', pt: 'MH1',   lwf: 'MH'    },
  MN:    { name: 'Manipur',           pt: 'MN',    lwf: 'OTHER' },
  ML:    { name: 'Meghalaya',         pt: 'ML',    lwf: 'OTHER' },
  OD:    { name: 'Odisha',            pt: 'OD',    lwf: 'OD'    },
  PB:    { name: 'Punjab',            pt: 'PB',    lwf: 'PB'    },
  SK:    { name: 'Sikkim',            pt: 'SK',    lwf: 'OTHER' },
  TN:    { name: 'Tamil Nadu',        pt: 'TN',    lwf: 'TN'    },
  TS:    { name: 'Telangana',         pt: 'TS',    lwf: 'TS'    },
  TR:    { name: 'Tripura',           pt: 'TR',    lwf: 'OTHER' },
  WB:    { name: 'West Bengal',       pt: 'WB',    lwf: 'WB'    },
  OTHER: { name: 'Other (No PT / LWF)', pt: 'OTHER', lwf: 'OTHER' },
};

// Accepts a work-state key, a state name, or any PT / LWF state code or alias
// (e.g. 'KA', 'Karnataka', 'FKL', 'Delhi', 'TG'). Returns the WORK_STATES key or null.
function resolveWorkState(input) {
  if (input === null || input === undefined) return null;
  const raw = String(input).trim().toUpperCase();
  if (!raw) return null;
  const squash = function(v) { return String(v).toUpperCase().replace(/[^A-Z0-9]/g, ''); };
  const s = squash(raw);
  const keys = Object.keys(WORK_STATES);
  // 1) Work-state key or full name
  for (const k of keys) {
    if (squash(k) === s || squash(WORK_STATES[k].name) === s) return k;
  }
  if (['OTHER', 'NONE', 'NA', 'NIL', 'NOPT', 'NOLWF'].includes(s)) return 'OTHER';
  // 2) PT / LWF codes and aliases
  for (const k of keys) {
    if (k === 'OTHER') continue;
    const st = WORK_STATES[k];
    const aliases = [st.pt, st.lwf]
      .concat(st.pt  !== 'OTHER' ? (PT_STATE_ALIASES[st.pt]   || []) : [])
      .concat(st.lwf !== 'OTHER' ? (LWF_STATE_ALIASES[st.lwf] || []) : [])
      .filter(function(a) { return a && a !== 'OTHER'; });
    // A shared LWF code (MH) must not pull Maharashtra Metro away from Maharashtra
    if (k === 'MH1' && s === 'MH') continue;
    if (aliases.some(function(a) { return squash(a) === s; })) return k;
  }
  return null;
}

// Minimum HRA (as a share of Basic) required by a state's rules.
// Maharashtra (incl. Metro): HRA must be at least 5% of Basic.
const STATE_MIN_HRA_PCT = { MH: 0.05, MH1: 0.05 };

function getStateMinHraPct(workStateKey) {
  return STATE_MIN_HRA_PCT[workStateKey] || 0;
}

function populateWorkStateSelect() {
  const sel = document.getElementById('workState');
  if (!sel || sel.options.length > 1) return;
  Object.keys(WORK_STATES).forEach(function(k) {
    const opt = document.createElement('option');
    opt.value = k;
    opt.textContent = k === 'OTHER' ? WORK_STATES[k].name : WORK_STATES[k].name + ' (' + k + ')';
    sel.appendChild(opt);
  });
}

function getWorkStateName() {
  const k = document.getElementById('workState')?.value;
  return (k && WORK_STATES[k]) ? WORK_STATES[k].name : null;
}

function updateWorkStateHint() {
  const hint = document.getElementById('workStateHint');
  if (!hint) return;
  const k = document.getElementById('workState')?.value;
  if (!k || !WORK_STATES[k]) {
    hint.textContent = 'Select the state once - it is used for both Professional Tax and LWF.';
    return;
  }
  const st = WORK_STATES[k];
  const parts = [
    st.pt  === 'OTHER' ? 'No PT in this state (Rs.0)'  : 'PT: state slab',
    st.lwf === 'OTHER' ? 'No LWF in this state (Rs.0)' : 'LWF: state rule',
  ];
  if (getStateMinHraPct(k) > 0) parts.push('HRA: min ' + Math.round(getStateMinHraPct(k) * 100) + '% of Basic');
  hint.textContent = st.name + ' - ' + parts.join(' | ');
}

// One state choice drives both PT and LWF
function setWorkState(key) {
  const st = WORK_STATES[key];
  const ptStateEl  = document.getElementById('ptState');
  const lwfStateEl = document.getElementById('lwfState');
  if (ptStateEl)  ptStateEl.value  = st ? st.pt  : '';
  if (lwfStateEl) lwfStateEl.value = st ? st.lwf : '';
  updateWorkStateHint();
  updatePTAuto();
  updateLWFAuto();
}

// One salary month drives both PT and LWF
function setWorkMonth(month) {
  const ptMonthEl  = document.getElementById('ptMonth');
  const lwfMonthEl = document.getElementById('lwfMonth');
  if (ptMonthEl)  ptMonthEl.value  = month;
  if (lwfMonthEl) lwfMonthEl.value = month;
  updatePTAuto();
  updateLWFAuto();
}

function resolvePTStateCode(input) {
  if (!input) return null;
  const s = String(input).trim().toUpperCase();
  for (const [code, aliases] of Object.entries(PT_STATE_ALIASES)) {
    if (aliases.includes(s)) return code;
  }
  return null;
}

function computePTAuto(stateCode, salary, month, gender) {
  if (!stateCode || !PT_STATES[stateCode]) return 0;
  const state = PT_STATES[stateCode];
  if (!state.rules || state.rules.length === 0) return 0;
  for (var i = 0; i < state.rules.length; i++) {
    const rule = state.rules[i];
    if (salary < rule.min) continue;
    if (rule.max !== null && salary > rule.max) continue;
    if (rule.month !== undefined && rule.month !== month) continue;
    if (rule.gender !== undefined && rule.gender !== gender) continue;
    if (typeof rule.amount === 'function') return Math.round(rule.amount(month) * 100) / 100;
    return Math.round(rule.amount * 100) / 100;
  }
  return 0;
}

function getPTHint(stateCode, salary, month, gender) {
  if (!stateCode || !PT_STATES[stateCode]) return 'Select a state to see PT rule';
  const state     = PT_STATES[stateCode];
  const stateName = state.name;
  if (stateCode === 'OTHER') return 'No Professional Tax applicable for selected state';
  var applicableRules = [];
  for (var i = 0; i < state.rules.length; i++) {
    const rule = state.rules[i];
    if (salary < rule.min) continue;
    if (rule.max !== null && salary > rule.max) continue;
    if (rule.month !== undefined && rule.month !== month) continue;
    if (rule.gender !== undefined && rule.gender !== gender) continue;
    applicableRules.push(rule);
  }
  if (applicableRules.length === 0)
    return stateName + ': No PT applicable for salary Rs.' + salary.toLocaleString('en-IN') + ' in ' + new Date(2024, month-1).toLocaleString('en-IN', {month:'long'});
  const rule   = applicableRules[0];
  const amount = typeof rule.amount === 'function' ? rule.amount(month) : rule.amount;
  return stateName + ': Rs.' + amount + ' applicable (Salary: Rs.' + salary.toLocaleString('en-IN') + ', Month: ' + new Date(2024, month-1).toLocaleString('en-IN', {month:'long'}) + (rule.gender ? ', Gender: ' + rule.gender : '') + ')';
}

function setPTMode(mode) {
  ptMode = mode;
  const autoBtn       = document.getElementById('ptAuto');
  const manualBtn     = document.getElementById('ptManual');
  const autoWrapper   = document.getElementById('ptAutoWrapper');
  const manualWrapper = document.getElementById('ptManualWrapper');
  const manualInput   = document.getElementById('ptAmount');
  if (autoBtn)       autoBtn.classList.toggle('active', mode === 'auto');
  if (manualBtn)     manualBtn.classList.toggle('active', mode === 'manual');
  if (autoWrapper)   autoWrapper.classList.toggle('hidden', mode !== 'auto');
  if (manualWrapper) manualWrapper.classList.toggle('hidden', mode !== 'manual');
  const stateEl     = document.getElementById('ptState');
  const genderGroup = document.getElementById('ptGenderGroup');
  if (stateEl && genderGroup) {
    genderGroup.style.display = ['MH', 'MH1'].includes(stateEl.value) ? 'flex' : 'none';
  }
  if (mode === 'auto') {
    updatePTAuto();
  } else {
    const autoVal = computePTAuto(
      document.getElementById('ptState')?.value,
      parseFloat(document.getElementById('grossSalary')?.value) || 0,
      parseInt(document.getElementById('ptMonth')?.value) || 12,
      document.getElementById('ptGender')?.value || 'Male'
    );
    if (manualInput) manualInput.value = autoVal > 0 ? autoVal : '';
  }
  liveCalc();
}

function updatePTAuto() {
  const stateEl     = document.getElementById('ptState');
  const monthEl     = document.getElementById('ptMonth');
  const genderEl    = document.getElementById('ptGender');
  const resultEl    = document.getElementById('ptAutoValue');
  const hintEl      = document.getElementById('ptAutoHint');
  const genderGroup = document.getElementById('ptGenderGroup');
  if (!stateEl || !monthEl) return;
  const stateCode = stateEl.value;
  const month     = parseInt(monthEl.value) || 12;
  const salary    = parseFloat(document.getElementById('grossSalary')?.value) || 0;
  const gender    = genderEl?.value || 'Male';
  if (genderGroup) genderGroup.style.display = ['MH', 'MH1'].includes(stateCode) ? 'flex' : 'none';
  if (!stateCode) {
    if (resultEl) resultEl.textContent = 'Select Work State above';
    if (hintEl)   hintEl.textContent   = 'Select state, month & gender to auto-calculate Professional Tax';
    liveCalc();
    return;
  }
  const ptVal = computePTAuto(stateCode, salary, month, gender);
  const hint  = getPTHint(stateCode, salary, month, gender);
  if (resultEl) {
    resultEl.textContent = ptVal > 0 ? 'Rs.' + ptVal : (stateCode === 'OTHER' ? 'Rs.0 (No PT in this state)' : 'Rs.0 (Not applicable)');
    resultEl.style.color = ptVal > 0 ? 'var(--accent3)' : 'var(--text-muted)';
  }
  if (hintEl) hintEl.textContent = hint;
  liveCalc();
}

function getPTValue() {
  if (ptMode === 'manual') return parseFloat(document.getElementById('ptAmount')?.value) || 0;
  const stateEl  = document.getElementById('ptState');
  const monthEl  = document.getElementById('ptMonth');
  const genderEl = document.getElementById('ptGender');
  if (!stateEl || !monthEl || !stateEl.value) return 0;
  return computePTAuto(stateEl.value, parseFloat(document.getElementById('grossSalary')?.value) || 0,
    parseInt(monthEl.value) || 12, genderEl?.value || 'Male');
}

function getPTLabel() {
  if (ptMode === 'manual') return 'PT (Manual)';
  const stateEl = document.getElementById('ptState');
  if (!stateEl || !stateEl.value) return 'PT (Auto)';
  const state = PT_STATES[stateEl.value];
  if (!state) return 'PT (Auto)';
  return 'PT - ' + (getWorkStateName() || state.name);
}

// ============== BONUS FUNCTIONS ==============
function setBonusApplicable(val) {
  bonusApplicable = val;
  const yesBtn  = document.getElementById('bonusYes');
  const noBtn   = document.getElementById('bonusNo');
  const wrapper = document.getElementById('bonusOptionsWrapper');
  if (yesBtn) {
    yesBtn.classList.toggle('active', val === 'Y');
    yesBtn.setAttribute('aria-checked', val === 'Y' ? 'true' : 'false');
  }
  if (noBtn) {
    noBtn.classList.toggle('active', val === 'N');
    noBtn.setAttribute('aria-checked', val === 'N' ? 'true' : 'false');
  }
  if (wrapper) wrapper.style.display = val === 'Y' ? 'block' : 'none';
  updateBonusPreview();
  liveCalc();
}

function setBonusBase(base) {
  bonusBase = base;
  ['minwage', 'basic', 'gross'].forEach(function(b) {
    const btn = document.getElementById('bonusBase_' + b);
    if (btn) btn.classList.toggle('active', b === base);
  });
  updateBonusPreview();
  liveCalc();
}

// ✅ Bonus percentage mode: default 8.33% or custom
function setBonusPercentMode(mode) {
  bonusPercentMode = mode;
  const defaultBtn = document.getElementById('bonusPercentDefault');
  const customBtn  = document.getElementById('bonusPercentCustom');
  const customWrap = document.getElementById('bonusCustomPercentWrapper');
  if (defaultBtn) defaultBtn.classList.toggle('active', mode === 'default');
  if (customBtn)  customBtn.classList.toggle('active', mode === 'custom');
  if (customWrap) customWrap.classList.toggle('hidden', mode !== 'custom');
  updateBonusPreview();
  liveCalc();
}

function updateBonusCustomPercent() {
  const input = document.getElementById('bonusCustomPercentInput');
  let val = parseFloat(input?.value);
  if (isNaN(val) || val < 0) val = 8.33;
  if (val > 100) val = 100;
  bonusCustomPercent = val;
  updateBonusPreview();
  liveCalc();
}

function getBonusPercent() {
  return bonusPercentMode === 'custom' ? bonusCustomPercent : 8.33;
}

function updateBonusPreview(basic, minWage, gross) {
  const previewEl  = document.getElementById('bonusLivePreview');
  const baseNameEl = document.getElementById('bonusPreviewBase');
  const baseAmtEl  = document.getElementById('bonusPreviewBaseAmt');
  const amountEl   = document.getElementById('bonusPreviewAmount');
  const eligEl     = document.getElementById('bonusPreviewEligibility');
  const hintEl     = document.getElementById('bonusHint');
  if (!previewEl) return;
  if (bonusApplicable !== 'Y') {
    previewEl.style.display = 'none';
    return;
  }
  previewEl.style.display = 'block';
  // Get values if not passed
  if (basic === undefined) {
    const grossVal   = parseFloat(document.getElementById('grossSalary')?.value) || 0;
    const minWageVal = parseFloat(document.getElementById('minWage')?.value) || 0;
    const basicPct   = pfApplicable === 'Y' ? 0.55 : 0.53;
    const basicFromGross = Math.round(grossVal * basicPct);
    basic   = Math.min(Math.max(basicFromGross, minWageVal), grossVal);
    minWage = minWageVal;
    gross   = grossVal;
  }
  const bonusPct   = getBonusPercent();
  const isEligible = basic <= 21000;
  let baseAmt = 0, baseLabel = '';
  switch (bonusBase) {
    case 'minwage': baseAmt = minWage || 0; baseLabel = 'Minimum Wage';  break;
    case 'basic':   baseAmt = basic   || 0; baseLabel = 'Basic Salary';  break;
    case 'gross':   baseAmt = gross   || 0; baseLabel = 'Gross Salary';  break;
    default:        baseAmt = minWage || 0; baseLabel = 'Minimum Wage';
  }
  const bonusAmt = isEligible ? Math.round(baseAmt * (bonusPct / 100)) : 0;
  if (baseNameEl) baseNameEl.textContent = baseLabel;
  if (baseAmtEl)  baseAmtEl.textContent  = baseAmt > 0 ? 'Rs.' + Math.round(baseAmt).toLocaleString('en-IN') : '—';
  if (amountEl) {
    amountEl.textContent = bonusAmt > 0 ? 'Rs.' + bonusAmt.toLocaleString('en-IN') : 'Rs.0';
    amountEl.style.color = bonusAmt > 0 ? 'var(--accent4)' : 'var(--text-muted)';
  }
  if (eligEl) {
    eligEl.textContent = isEligible
      ? '✓ Eligible (Basic Rs.' + Math.round(basic).toLocaleString('en-IN') + ' ≤ Rs.21,000)'
      : '✗ Not Eligible (Basic Rs.' + Math.round(basic).toLocaleString('en-IN') + ' > Rs.21,000)';
    eligEl.style.color = isEligible ? 'var(--accent3)' : 'var(--danger)';
  }
  if (hintEl) {
    hintEl.textContent = isEligible
      ? 'Bonus = ' + bonusPct + '% × Rs.' + Math.round(baseAmt).toLocaleString('en-IN') + ' (' + baseLabel + ') = Rs.' + bonusAmt.toLocaleString('en-IN')
      : 'No bonus: Basic (Rs.' + Math.round(basic).toLocaleString('en-IN') + ') > Rs.21,000 eligibility limit';
  }
  const badgeEl = document.getElementById('bonusFormulaBadge');
  if (badgeEl) badgeEl.textContent = bonusPct + '% | Eligible if Basic ≤ Rs.21,000';
}

/**
 * Core bonus computation — reads global bonusApplicable / bonusBase / percent
 * but can also accept overrides (used in bulk processing).
 */
function computeBonusAmount(basic, minWage, gross, applOverride, baseOverride, percentOverride) {
  const appl    = (applOverride !== undefined) ? applOverride : bonusApplicable;
  const base    = (baseOverride  !== undefined) ? baseOverride  : bonusBase;
  const percent = (percentOverride !== undefined && percentOverride !== null && !isNaN(percentOverride)) ? percentOverride : getBonusPercent();
  if (appl !== 'Y') return 0;
  if (basic > 21000) return 0;
  let baseAmt = 0;
  switch (base) {
    case 'basic':   baseAmt = basic   || 0; break;
    case 'gross':   baseAmt = gross   || 0; break;
    case 'minwage':
    default:        baseAmt = minWage || 0;
  }
  return Math.round(baseAmt * (percent / 100));
}

// ============== PF MODE FUNCTIONS ==============
function setPFApplicable(val) {
  pfApplicable = val;
  const pfYes         = document.getElementById('pfYes');
  const pfNo          = document.getElementById('pfNo');
  const pfModeSection = document.getElementById('pfModeSection');
  const hint          = document.getElementById('pfHint');

  if (pfYes) pfYes.classList.toggle('active', val === 'Y');
  if (pfNo)  pfNo.classList.toggle('active', val === 'N');

  const gross   = parseFloat(document.getElementById('grossSalary')?.value) || 0;
  const minWage = parseFloat(document.getElementById('minWage')?.value) || 0;
  const basicPct = val === 'Y' ? 0.55 : 0.53;
  const basicFromGross = Math.round(gross * basicPct);
  const basic = Math.min(Math.max(basicFromGross, minWage), gross);
  const isPFMandatory = basic <= PF_CONFIG.EPFO_OLD_CEILING;

  if (pfNo) {
    if (isPFMandatory && val === 'N') {
      pfApplicable = 'Y';
      if (pfYes) pfYes.classList.add('active');
      if (pfNo) pfNo.classList.remove('active');
      showToast('⚠️ PF Mandatory: Basic Salary (₹' + Math.round(basic).toLocaleString('en-IN') + ') is ≤ ₹' + PF_CONFIG.EPFO_OLD_CEILING.toLocaleString('en-IN') + '. As per EPF Act, PF cannot be disabled.');
    }
    pfNo.disabled = isPFMandatory;
    pfNo.title = isPFMandatory ? 'PF mandatory threshold preserved at Rs.' + PF_CONFIG.EPFO_OLD_CEILING.toLocaleString('en-IN') + ' as per EPF Act' : '';
    pfNo.style.cursor = isPFMandatory ? 'not-allowed' : 'pointer';
    pfNo.style.opacity = isPFMandatory ? '0.5' : '1';
  }

  if (pfModeSection) pfModeSection.style.display = pfApplicable === 'Y' ? 'block' : 'none';

  if (pfApplicable === 'N') {
    if (hint) hint.textContent = '53% of Gross or Min Wage (whichever is higher) -> Basic. No PF deducted.';
    pfBaseMode     = 'standard';
    pfAddVoluntary = false;
    pfEmployerRate = '12.5';
    _syncPFUI();
  } else {
    updatePFHint();
  }
  liveCalc();
}

function setPF(val) {
  const gross   = parseFloat(document.getElementById('grossSalary')?.value) || 0;
  const minWage = parseFloat(document.getElementById('minWage')?.value) || 0;
  const basicPct = val === 'Y' ? 0.55 : 0.53;
  const basicFromGross = Math.round(gross * basicPct);
  const basic = Math.min(Math.max(basicFromGross, minWage), gross);

  if (val === 'N' && basic <= PF_CONFIG.EPFO_OLD_CEILING) {
    showToast('⚠️ PF Cannot Be Disabled: When Basic Salary (₹' + Math.round(basic).toLocaleString('en-IN') + ') is ₹' + PF_CONFIG.EPFO_OLD_CEILING.toLocaleString('en-IN') + ' or less, PF is MANDATORY as per EPF Act 1952.');
    return;
  }
  setPFApplicable(val);
}

function setPFBaseMode(mode) {
  pfBaseMode = mode;
  _syncPFUI();
  updatePFHint();
  liveCalc();
}

function togglePFVoluntary() {
  pfAddVoluntary = !pfAddVoluntary;
  _syncPFUI();
  updatePFHint();
  liveCalc();
}

function togglePFEmployerRate() {
  pfEmployerRate = pfEmployerRate === '12.5' ? '12' : '12.5';
  _syncPFUI();
  updatePFHint();
  liveCalc();
}

function setCTCTreatment(value) {
  ctcTreatment = value === 'restructure' ? 'restructure' : 'additional';
  const additional = document.getElementById('ctcTreatmentAdditional');
  const restructure = document.getElementById('ctcTreatmentRestructure');
  if (additional) {
    additional.classList.toggle('active', ctcTreatment === 'additional');
    additional.setAttribute('aria-checked', ctcTreatment === 'additional' ? 'true' : 'false');
  }
  if (restructure) {
    restructure.classList.toggle('active', ctcTreatment === 'restructure');
    restructure.setAttribute('aria-checked', ctcTreatment === 'restructure' ? 'true' : 'false');
  }
  liveCalc();
}

function _syncPFUI() {
  ['standard', 'full_basic', 'specific_amt'].forEach(function(m) {
    const btn = document.getElementById('pfBase_' + m);
    if (btn) btn.classList.toggle('active', m === pfBaseMode);
  });
  const volBtn = document.getElementById('pfAddon_voluntary');
  if (volBtn) volBtn.classList.toggle('active', pfAddVoluntary);
  const empRateBtn = document.getElementById('pfEmployerRateToggle');
  if (empRateBtn) {
    empRateBtn.classList.toggle('active', pfEmployerRate === '12');
    empRateBtn.querySelector('.pfm-sub').textContent = pfEmployerRate === '12'
      ? 'Employer: 12% | EDLI: Rs.0'
      : 'Employer: 12.5% | EDLI: 0.5% of applicable PF wages';
  }
  const voluntaryWrapper = document.getElementById('pfVoluntaryWrapper');
  const specificWrapper  = document.getElementById('pfSpecificWrapper');
  if (voluntaryWrapper) voluntaryWrapper.classList.toggle('hidden', !pfAddVoluntary);
  if (specificWrapper)  specificWrapper.classList.toggle('hidden', pfBaseMode !== 'specific_amt');
}

function updatePFHint() {
  const hint = document.getElementById('pfHint');
  if (!hint) return;

  const gross   = parseFloat(document.getElementById('grossSalary')?.value) || 0;
  const minWage = parseFloat(document.getElementById('minWage')?.value) || 0;

  // Basic ab 50% of InitialCTC se aata hai — estimate for hint only
  const basicEstimate = Math.max(Math.round(gross * 0.50), minWage);
  const basic = Math.min(basicEstimate, gross);
  const isPFMandatory = basic <= PF_CONFIG.EPFO_OLD_CEILING;

  const mandatoryBadge = isPFMandatory ? ' 🔒 MANDATORY' : '';

  if (pfApplicable === 'N') {
    hint.textContent = '50% of Initial CTC → Basic (min: MinWage). No PF deducted.' + mandatoryBadge;
    return;
  }

  const vpct    = parseFloat(document.getElementById('pfVoluntaryPct')?.value) || 0;
  const sAmt    = parseFloat(document.getElementById('pfSpecificAmtVal')?.value) || 0;
  const addText = pfAddVoluntary ? ' + Voluntary ' + vpct + '% (Employee Only)' : '';
  const empRateText = pfEmployerRate === '12'
    ? 'Employer: 12% of PF Wages | EDLI: Rs.0'
    : 'Employer: 12.5% of PF Wages | EDLI: 0.5% of applicable PF wages';

  switch (pfBaseMode) {
    case 'standard':
      hint.textContent = '50% of Initial CTC → Basic (min: MinWage). PF Wages = min(Basic, Rs.' + PF_CONFIG.EPFO_NEW_CEILING.toLocaleString('en-IN') + '). Employee: 12% + Vol% of PF Wages. ' + empRateText + '.' + addText + mandatoryBadge;
      break;
    case 'full_basic':
      hint.textContent = '50% of Initial CTC → Basic (min: MinWage). PF Wages = Full Basic. Employee: 12% + Vol% of Basic. ' + empRateText + '.' + addText + mandatoryBadge;
      break;
    case 'specific_amt':
      hint.textContent = '50% of Initial CTC → Basic (min: MinWage). PF Wages = Rs.' + sAmt.toLocaleString('en-IN') + ' (fixed). Employee: 12% + Vol% of PF Wages. ' + empRateText + '.' + addText + mandatoryBadge;
      break;
  }
}

// ============== INITIALIZATION ==============
function onReady(callback) {
  if (document.readyState !== 'loading') callback();
  else document.addEventListener('DOMContentLoaded', callback);
}

onReady(function() {
  setupAuthListener();
  setupEventListeners();
  initializeCalculator();
  populateWorkStateSelect();
  initBulkTab();
  injectPFModeUI();
  injectBonusModeUI();      // ✅ Bonus UI injection
  injectBulkSearchStyles();
  injectInputModeStyles();
});

// ============== INJECT BONUS MODE UI ==============
function injectBonusModeUI() {
  if (document.getElementById('bonusModeSection')) return;

  // Inject styles
  const style = document.createElement('style');
  style.textContent = `
    .bonus-mode-section {
      border-top: 1px solid rgba(255,255,255,0.06);
      padding-top: 12px;
      margin-top: 12px;
    }
    .bonus-mode-main-label {
      display: flex; align-items: center; gap: 8px;
      font-size: 13px; font-weight: 600;
      color: var(--text-main); margin-bottom: 8px;
    }
    .bonus-toggle-row {
      display: flex; gap: 8px; margin-bottom: 10px;
    }
    .bonus-yn-btn {
      flex: 1; padding: 8px 12px; border-radius: 8px;
      border: 1.5px solid rgba(255,255,255,0.08);
      background: rgba(255,255,255,0.03);
      cursor: pointer; font-family: inherit;
      font-size: 12px; font-weight: 700;
      color: var(--text-dim); transition: all 0.2s;
    }
    .bonus-yn-btn:hover { border-color: rgba(255,255,255,0.18); color: var(--text-main); }
    .bonus-yn-btn.active { border-color: var(--accent4); background: rgba(246,173,85,0.12); color: var(--accent4); }
    .bonus-base-grid {
      display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 10px;
    }
    .bonus-base-btn {
      display: flex; flex-direction: column; align-items: center; gap: 3px;
      padding: 10px 8px; border-radius: 10px;
      border: 1.5px solid rgba(255,255,255,0.08);
      background: rgba(255,255,255,0.03);
      cursor: pointer; font-family: inherit;
      text-align: center; color: var(--text-dim); transition: all 0.2s;
    }
    .bonus-base-btn:hover { border-color: rgba(255,255,255,0.18); color: var(--text-main); }
    .bonus-base-btn.active { border-color: var(--accent4); background: rgba(246,173,85,0.10); color: var(--text-main); }
    .bonus-base-btn .pfm-icon { font-size: 18px; line-height: 1; }
    .bonus-base-btn .pfm-title { font-size: 11px; font-weight: 700; }
    .bonus-base-btn .pfm-sub { font-size: 9.5px; color: var(--text-muted); }
    .bonus-live-preview {
      background: rgba(246,173,85,0.06);
      border: 1px solid rgba(246,173,85,0.18);
      border-radius: 10px; padding: 10px 14px; margin-top: 8px;
    }
    .bonus-preview-row {
      display: flex; justify-content: space-between; align-items: center; padding: 3px 0;
    }
    .bonus-prev-label { font-size: 12px; color: var(--text-dim); }
    .bonus-prev-val { font-size: 13px; font-weight: 700; font-family: monospace; }
  `;
  document.head.appendChild(style);

  // Find a good anchor — after PF mode section, or after pfHint field-group
  let anchor = document.getElementById('pfModeSection');
  if (!anchor) {
    document.querySelectorAll('.field-group').forEach(function(g) {
      if (g.querySelector('#pfHint')) anchor = g;
    });
  }
  if (!anchor) return;

  const bonusHTML = `
  <div id="bonusModeSection" class="bonus-mode-section">
    <label class="bonus-mode-main-label">
      Statutory Bonus
      <span class="formula-badge" id="bonusFormulaBadge">8.33% | Eligible if Basic ≤ Rs.21,000</span>
    </label>
    <div class="bonus-toggle-row">
      <button class="bonus-yn-btn active" id="bonusYes"
        onclick="setBonusApplicable('Y')" type="button"
        role="switch" aria-checked="true">✓ Applicable</button>
      <button class="bonus-yn-btn" id="bonusNo"
        onclick="setBonusApplicable('N')" type="button"
        role="switch" aria-checked="false">✗ Not Applicable</button>
    </div>
    <div id="bonusOptionsWrapper">
      <div class="pf-group-label">Bonus Base <span style="font-size:10px;color:var(--text-muted)">(select one)</span></div>
      <div class="bonus-base-grid">
        <button class="bonus-base-btn active" id="bonusBase_minwage"
          onclick="setBonusBase('minwage')" type="button">
          <span class="pfm-icon">⚖️</span>
          <span class="pfm-title">Min Wage</span>
          <span class="pfm-sub">% of<br>Minimum Wage</span>
        </button>
        <button class="bonus-base-btn" id="bonusBase_basic"
          onclick="setBonusBase('basic')" type="button">
          <span class="pfm-icon">🏛️</span>
          <span class="pfm-title">Basic</span>
          <span class="pfm-sub">% of<br>Basic Salary</span>
        </button>
        <button class="bonus-base-btn" id="bonusBase_gross"
          onclick="setBonusBase('gross')" type="button">
          <span class="pfm-icon">💰</span>
          <span class="pfm-title">Gross</span>
          <span class="pfm-sub">% of<br>Gross Salary</span>
        </button>
      </div>
      <div class="pf-group-label" style="margin-top:10px;">Bonus Percentage <span style="font-size:10px;color:var(--text-muted)">(select one)</span></div>
      <div class="toggle-group" role="radiogroup" aria-label="Bonus Percent Mode">
        <button class="toggle-btn active" id="bonusPercentDefault" onclick="setBonusPercentMode('default')" type="button" role="radio" aria-checked="true">Default (8.33%)</button>
        <button class="toggle-btn" id="bonusPercentCustom" onclick="setBonusPercentMode('custom')" type="button" role="radio" aria-checked="false">Custom %</button>
      </div>
      <div id="bonusCustomPercentWrapper" class="hidden" style="margin-top:10px;">
        <label class="pt-sub-label">Custom Bonus Percentage</label>
        <div class="input-prefix">
          <span>%</span>
          <input type="number" id="bonusCustomPercentInput" placeholder="e.g. 10" min="0" max="100" step="0.01" value="8.33"
                 oninput="updateBonusCustomPercent()" style="padding-left:36px;" />
        </div>
        <div class="field-hint">Enter your own bonus percentage (overrides default 8.33%)</div>
      </div>
      <div class="bonus-live-preview" id="bonusLivePreview" style="display:none;">
        <div class="bonus-preview-row">
          <span class="bonus-prev-label">Base</span>
          <span class="bonus-prev-val" id="bonusPreviewBase" style="color:var(--accent4)">—</span>
        </div>
        <div class="bonus-preview-row">
          <span class="bonus-prev-label">Base Amount</span>
          <span class="bonus-prev-val" id="bonusPreviewBaseAmt" style="color:var(--text-dim)">—</span>
        </div>
        <div class="bonus-preview-row">
          <span class="bonus-prev-label">Bonus</span>
          <span class="bonus-prev-val" id="bonusPreviewAmount" style="color:var(--accent4)">—</span>
        </div>
        <div class="bonus-preview-row">
          <span class="bonus-prev-label">Eligibility</span>
          <span class="bonus-prev-val" id="bonusPreviewEligibility" style="font-size:11px;">—</span>
        </div>
      </div>
      <div class="field-hint" id="bonusHint" style="margin-top:6px;">
        Bonus = 8.33% of selected base (only if Basic ≤ Rs.21,000)
      </div>
    </div>
  </div>`;

  anchor.insertAdjacentHTML('afterend', bonusHTML);
}

// ============== INJECT INPUT MODE STYLES ==============
function injectInputModeStyles() {
  const style = document.createElement('style');
  style.textContent = `
    .input-mode-group { margin-bottom: 20px; }
    .input-mode-tabs {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 8px;
    }
    .mode-tab {
      display: flex; flex-direction: column; align-items: flex-start; gap: 2px;
      padding: 10px 12px;
      border: 1.5px solid rgba(255,255,255,0.08); border-radius: 10px;
      background: rgba(255,255,255,0.03); cursor: pointer; transition: all 0.2s;
      text-align: left; font-family: inherit;
    }
    .mode-tab:hover { border-color: rgba(99,179,237,0.35); background: rgba(99,179,237,0.06); }
    .mode-tab.active { border-color: var(--accent); background: rgba(99,179,237,0.12); }
    .mode-icon { font-size: 16px; line-height: 1; }
    .mode-title { font-size: 12px; font-weight: 700; color: var(--text-main, #e8ecf4); letter-spacing: 0.01em; }
    .mode-tab.active .mode-title { color: var(--accent); }
    .mode-sub { font-size: 10px; color: var(--text-muted, #4a5568); font-weight: 400; }
    .mode-tab.active .mode-sub { color: var(--text-dim, #7a869a); }
    .reverse-calc-note {
      margin-top: 10px; padding: 10px 14px;
      background: rgba(246,173,85,0.08); border: 1px solid rgba(246,173,85,0.3);
      border-radius: 8px; font-size: 12px; color: var(--accent4, #f6ad55); line-height: 1.5;
    }
  `;
  document.head.appendChild(style);
}

// ============== INPUT MODE SWITCHING ==============
function setInputMode(mode) {
  inputMode = mode;
  ['gross', 'finalCTC', 'initialCTC', 'cash'].forEach(function(m) {
    var btn = document.getElementById('mode' + m.charAt(0).toUpperCase() + m.slice(1));
    if (btn) {
      btn.classList.toggle('active', m === mode);
      btn.setAttribute('aria-checked', m === mode ? 'true' : 'false');
    }
  });
  var blocks = {
    gross      : document.getElementById('grossInputBlock'),
    finalCTC   : document.getElementById('finalCTCInputBlock'),
    initialCTC : document.getElementById('initialCTCInputBlock'),
    cash       : document.getElementById('cashInputBlock'),
  };
  Object.keys(blocks).forEach(function(key) {
    if (blocks[key]) blocks[key].classList.toggle('hidden', key !== mode);
  });
  if (mode !== 'finalCTC')   { var el = document.getElementById('inputFinalCTC');   if (el) el.value = ''; }
  if (mode !== 'initialCTC') { var el = document.getElementById('inputInitialCTC'); if (el) el.value = ''; }
  if (mode !== 'cash')       { var el = document.getElementById('inputCash');       if (el) el.value = ''; }
  liveCalc();
}

// ============== INJECT BULK SEARCH STYLES ==============
function injectBulkSearchStyles() {
  const style = document.createElement('style');
  style.textContent = `
    .bulk-search-bar {
      display: flex; align-items: center; gap: 10px;
      margin: 16px 0 10px 0; padding: 14px 16px;
      background: rgba(255,255,255,0.03);
      border: 1.5px solid rgba(255,255,255,0.08); border-radius: 14px; transition: border-color 0.2s;
    }
    .bulk-search-bar:focus-within { border-color: rgba(99,179,237,0.45); background: rgba(99,179,237,0.04); }
    .bulk-search-icon { font-size: 16px; color: var(--text-muted); flex-shrink: 0; user-select: none; }
    .bulk-search-input {
      flex: 1; background: transparent; border: none; outline: none;
      color: var(--text-main); font-size: 14px; font-family: inherit;
      padding: 0; caret-color: var(--accent);
    }
    .bulk-search-input::placeholder { color: var(--text-muted); font-size: 13px; }
    .bulk-search-clear {
      background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.1);
      border-radius: 6px; color: var(--text-dim); font-size: 12px;
      padding: 4px 10px; cursor: pointer; transition: all 0.15s; display: none; font-family: inherit;
    }
    .bulk-search-clear:hover { background: rgba(252,129,129,0.15); border-color: rgba(252,129,129,0.35); color: #fc8181; }
    .bulk-search-count { font-size: 12px; color: var(--text-muted); white-space: nowrap; flex-shrink: 0; }
    .bulk-search-count .match-count { color: var(--accent3); font-weight: 700; }
    .bulk-search-highlight { background: rgba(252,211,77,0.28); color: #f6e05e; border-radius: 2px; padding: 0 1px; font-weight: 700; }
    #bulkTableBody tr.bulk-hidden { display: none; }
    #bulkTableBody tr.bulk-match { background: rgba(99,179,237,0.04) !important; }
    .bulk-no-results { text-align: center; padding: 24px; color: var(--text-muted); font-size: 13px; display: none; }
    .bulk-no-results.visible { display: block; }
  `;
  document.head.appendChild(style);
}

// ============== INJECT PF MODE UI ==============
function injectPFModeUI() {
  let pfField = document.querySelector('.field-group:has(#pfYes)');
  if (!pfField) {
    document.querySelectorAll('.field-hint').forEach(function(h) {
      if (h.id === 'pfHint') pfField = h.closest('.field-group');
    });
  }
  if (!pfField) return;
  _insertPFModeAfter(pfField);
}

function _insertPFModeAfter(pfField) {
  if (document.getElementById('pfModeSection')) return;
  const pfModeHTML = `
  <div id="pfModeSection" class="pf-mode-section" style="margin-top:12px;">
    <label class="pf-mode-main-label">
      PF Contribution Mode
      <span class="formula-badge">Multi-Select + Voluntary (Emp Only) + Employer Rate Toggle</span>
    </label>
    <div class="pf-group-label">Base Mode <span style="font-size:10px;color:var(--text-muted)">(select one)</span></div>
    <div class="pf-mode-grid">
      <button class="pf-mode-btn active" id="pfBase_standard" onclick="setPFBaseMode('standard')" type="button">
        <span class="pfm-icon">🏛️</span>
        <span class="pfm-title">Standard</span>
        <span class="pfm-sub">PF Wages = min(Basic, Rs.25,000)</span>
      </button>
      <button class="pf-mode-btn" id="pfBase_full_basic" onclick="setPFBaseMode('full_basic')" type="button">
        <span class="pfm-icon">💯</span>
        <span class="pfm-title">Full Basic</span>
        <span class="pfm-sub">PF Wages = Full Basic<br>(No statutory cap)</span>
      </button>
      <button class="pf-mode-btn" id="pfBase_specific_amt" onclick="setPFBaseMode('specific_amt')" type="button">
        <span class="pfm-icon">₹</span>
        <span class="pfm-title">Specific Amount</span>
        <span class="pfm-sub">Fixed PF Wages<br>amount</span>
      </button>
    </div>
    <div class="pf-group-label" style="margin-top:10px;">Add-On <span style="font-size:10px;color:var(--text-muted)">(optional, applies to EMPLOYEE only)</span></div>
    <div class="pf-addon-grid">
      <button class="pf-addon-btn" id="pfAddon_voluntary" onclick="togglePFVoluntary()" type="button">
        <span class="pfm-icon">➕</span>
        <span class="pfm-title">+ Voluntary % (Employee)</span>
        <span class="pfm-sub">Extra % on PF Wages for Employee ONLY</span>
      </button>
    </div>
    <div class="pf-group-label" style="margin-top:10px;">Employer Settings <span style="font-size:10px;color:var(--text-muted)">(toggle rate)</span></div>
    <div class="pf-addon-grid">
      <button class="pf-addon-btn" id="pfEmployerRateToggle" onclick="togglePFEmployerRate()" type="button">
        <span class="pfm-icon">⚙️</span>
        <span class="pfm-title">Employer PF Rate</span>
        <span class="pfm-sub">Employer: 12.5% | EDLI: 0.5% of applicable PF wages</span>
      </button>
    </div>
    <div id="pfSpecificWrapper" class="hidden pf-extra-input" style="margin-top:10px;">
      <label class="pt-sub-label">PF Wages Amount (Fixed)</label>
      <div class="input-prefix">
        <span>₹</span>
        <input type="number" id="pfSpecificAmtVal" placeholder="e.g. 15000" min="0" step="1"
               oninput="updatePFHint(); liveCalc();" />
      </div>
      <div class="field-hint" style="margin-top:4px;">Fixed PF Wages used for calculation.</div>
    </div>
    <div id="pfVoluntaryWrapper" class="hidden pf-extra-input" style="margin-top:10px;">
      <label class="pt-sub-label">Voluntary Extra PF % (Employee Side Only)</label>
      <div class="input-prefix">
        <span>%</span>
        <input type="number" id="pfVoluntaryPct" placeholder="e.g. 5" min="0" max="88" step="0.5"
               oninput="updatePFHint(); liveCalc();" style="padding-left:36px;" />
      </div>
      <div class="field-hint" style="margin-top:4px;">Extra % added to Employee (12%) contribution on PF Wages ONLY.</div>
    </div>
    <div class="pf-live-preview" id="pfLivePreview" style="display:none; margin-top:10px;">
      <div class="pf-preview-row">
        <span class="pf-prev-label">Employee PF (12% + Vol%)</span>
        <span class="pf-prev-val danger" id="pfPreviewEmpVal">—</span>
      </div>
      <div class="pf-preview-row">
        <span class="pf-prev-label">Employer PF (<span id="pfPreviewEmrRate">12.5</span>%)</span>
        <span class="pf-prev-val accent" id="pfPreviewEmrVal">—</span>
      </div>
      <div class="pf-preview-row">
        <span class="pf-prev-label">EDLI</span>
        <span class="pf-prev-val" id="pfPreviewEdliVal" style="color:var(--text-dim);font-size:11px;">—</span>
      </div>
      <div class="pf-preview-row">
        <span class="pf-prev-label">PF Wages Used</span>
        <span class="pf-prev-val" id="pfPreviewBaseVal" style="color:var(--text-dim);font-size:11px;">—</span>
      </div>
      <div class="pf-preview-row">
        <span class="pf-prev-label">Mode</span>
        <span class="pf-prev-val" id="pfPreviewMode" style="color:var(--text-dim);font-size:11px;">—</span>
      </div>
    </div>
  </div>`;

  const style = document.createElement('style');
  style.textContent = `
    .pf-mode-section { border-top: 1px solid rgba(255,255,255,0.06); padding-top: 12px; }
    .pf-mode-main-label { display:flex; align-items:center; gap:8px; font-size:13px; font-weight:600; color:var(--text-main); margin-bottom:8px; }
    .pf-group-label { font-size:11px; font-weight:700; color:var(--text-muted); text-transform:uppercase; letter-spacing:0.06em; margin-bottom:6px; }
    .pf-mode-grid { display:grid; grid-template-columns:repeat(3,1fr); gap:8px; }
    .pf-addon-grid { display:grid; grid-template-columns:1fr; gap:8px; }
    .pf-mode-btn, .pf-addon-btn {
      display:flex; flex-direction:column; align-items:center; gap:3px;
      padding:10px 8px; border-radius:10px; border:1.5px solid rgba(255,255,255,0.08);
      background:rgba(255,255,255,0.03); cursor:pointer; transition:all 0.2s;
      text-align:center; color:var(--text-dim);
    }
    .pf-mode-btn:hover, .pf-addon-btn:hover { border-color:rgba(255,255,255,0.18); background:rgba(255,255,255,0.06); color:var(--text-main); }
    .pf-mode-btn.active { border-color:var(--accent); background:rgba(99,179,237,0.1); color:var(--text-main); }
    .pf-addon-btn.active { border-color:var(--accent3); background:rgba(104,211,145,0.1); color:var(--text-main); }
    .pf-addon-btn { flex-direction:row; justify-content:center; padding:8px 14px; gap:8px; }
    .pfm-icon { font-size:18px; line-height:1; }
    .pfm-title { font-size:11px; font-weight:700; letter-spacing:0.02em; color:inherit; }
    .pfm-sub { font-size:9.5px; color:var(--text-muted); line-height:1.4; }
    .pf-mode-btn.active .pfm-sub, .pf-addon-btn.active .pfm-sub { color:var(--text-dim); }
    .pf-extra-input { background:rgba(255,255,255,0.03); border-radius:10px; padding:12px; border:1px solid rgba(255,255,255,0.07); }
    .pf-extra-input label { font-size:12px; color:var(--text-dim); font-weight:600; margin-bottom:6px; display:block; }
    .pf-live-preview { background:rgba(99,179,237,0.06); border:1px solid rgba(99,179,237,0.15); border-radius:10px; padding:10px 14px; }
    .pf-preview-row { display:flex; justify-content:space-between; align-items:center; padding:3px 0; }
    .pf-prev-label { font-size:12px; color:var(--text-dim); }
    .pf-prev-val { font-size:13px; font-weight:700; font-family:monospace; }
    .pf-prev-val.danger { color:var(--danger, #fc8181); }
    .pf-prev-val.accent { color:var(--accent, #63b3ed); }
    .min-wage-warning {
      margin-top: 8px; padding: 10px 14px;
      background: rgba(252,129,129,0.12); border: 1.5px solid rgba(252,129,129,0.45);
      border-radius: 10px; color: #fc8181;
      font-size: 13px; font-weight: 600; line-height: 1.5;
      animation: fadeInWarn 0.25s ease;
    }
    .min-wage-warning.hidden { display: none; }
    @keyframes fadeInWarn { from { opacity:0; transform:translateY(-4px); } to { opacity:1; transform:translateY(0); } }
    .hi-field {
      background: rgba(246,173,85,0.04); border: 1px solid rgba(246,173,85,0.2);
      border-radius: 10px; padding: 14px 14px 10px; margin-bottom: 14px; transition: border-color 0.2s;
    }
    .hi-field:hover { border-color: rgba(246,173,85,0.35); }
  `;
  document.head.appendChild(style);
  pfField.insertAdjacentHTML('afterend', pfModeHTML);
}

function updatePFPreview(basic) {
  const previewEl = document.getElementById('pfLivePreview');
  const empValEl  = document.getElementById('pfPreviewEmpVal');
  const emrValEl  = document.getElementById('pfPreviewEmrVal');
  const emrRateEl = document.getElementById('pfPreviewEmrRate');
  const edliValEl = document.getElementById('pfPreviewEdliVal');
  const baseValEl = document.getElementById('pfPreviewBaseVal');
  const modeEl    = document.getElementById('pfPreviewMode');
  if (!previewEl) return;
  if (pfApplicable !== 'Y' || basic <= 0) { previewEl.style.display = 'none'; return; }
  previewEl.style.display = 'block';
  const pfWages = getPFBaseWagesFromGlobals(basic);
  const empPF   = computeEmployeePFFromGlobals(basic);
  const emrPF   = computeEmployerPFFromGlobals(basic);
  const edli    = computeEDLIFromGlobals(basic);
  if (empValEl)  empValEl.textContent  = 'Rs.' + empPF.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (emrValEl)  emrValEl.textContent  = 'Rs.' + Math.round(emrPF).toLocaleString('en-IN');
  if (emrRateEl) emrRateEl.textContent = pfEmployerRate;
  if (edliValEl) edliValEl.textContent = edli > 0 ? 'Rs.' + edli : 'Rs.0 (N/A)';
  if (baseValEl) baseValEl.textContent = 'Rs.' + Math.round(pfWages).toLocaleString('en-IN');
  if (modeEl)    modeEl.textContent    = getPFModeLabel();
}

function getPFBaseWagesFromGlobals(basic) {
  if (pfApplicable !== 'Y') return 0;
  return getPFWages(basic, pfBaseMode,
    parseFloat(document.getElementById('pfSpecificAmtVal')?.value) || 0,
    PF_CONFIG.EPFO_NEW_CEILING);
}
function computeEmployeePFFromGlobals(basic) {
  if (pfApplicable !== 'Y') return 0;
  const pfWages = getPFBaseWagesFromGlobals(basic);
  const vpct = pfAddVoluntary ? (parseFloat(document.getElementById('pfVoluntaryPct')?.value) || 0) : 0;
  const basePF = calculatePFContributions(pfWages, pfEmployerRate, basic).employeePF;
  return basePF + (pfAddVoluntary ? roundCurrency(pfWages * vpct / 100) : 0);
}
function computeEmployerPFFromGlobals(basic) {
  if (pfApplicable !== 'Y') return 0;
  return calculatePFContributions(getPFBaseWagesFromGlobals(basic), pfEmployerRate, basic).employerPF;
}
function computeEDLIFromGlobals(basic) {
  if (pfApplicable !== 'Y') return 0;
  return calculatePFContributions(getPFBaseWagesFromGlobals(basic), pfEmployerRate, basic).edli;
}

function getPFModeLabel() {
  if (pfApplicable !== 'Y') return 'No PF';
  const vpct    = parseFloat(document.getElementById('pfVoluntaryPct')?.value) || 0;
  const sAmt    = parseFloat(document.getElementById('pfSpecificAmtVal')?.value) || 0;
  const volSuffix  = pfAddVoluntary ? ' + Voluntary ' + vpct + '% (Emp Only)' : '';
  const rateSuffix = pfEmployerRate === '12' ? ' | Empl@12% | EDLI=0' : '';
  switch (pfBaseMode) {
    case 'standard':     return 'Standard (PF Wages=min(Basic,Rs.' + PF_CONFIG.EPFO_NEW_CEILING.toLocaleString('en-IN') + '))' + volSuffix + rateSuffix;
    case 'full_basic':   return 'Full Basic (PF Wages=Basic)' + volSuffix + rateSuffix;
    case 'specific_amt': return 'Specific PF Wages Rs.' + Math.round(sAmt).toLocaleString('en-IN') + volSuffix + rateSuffix;
    default:             return 'Standard';
  }
}

// ============== AUTH LISTENER ==============
function setupAuthListener() {
  auth.onAuthStateChanged(async function(user) {
    if (isCreatingAccount) return;
    if (user) {
      try {
        const userDoc = await db.collection('users').doc(user.uid).get();
        if (userDoc.exists) {
          currentUser   = userDoc.data();
          currentUserId = user.uid;
          isAdmin       = currentUser.role === 'admin';
          updateUserInfo();
          showMainApp();
          updateLastLogin();
          if (isAdmin) {
            document.getElementById('adminPanelBtn').style.display = 'flex';
            loadUsersTable();
            updateAdminInfo();
          }
          showToast('✓ Welcome, ' + currentUser.name.split(' ')[0] + '!');
        } else {
          await auth.signOut();
          showLoginPage();
        }
      } catch (error) {
        console.error('Auth state error:', error);
        showToast('⚠️ Session error. Please login again.');
        await auth.signOut();
        showLoginPage();
      }
    } else {
      currentUser   = null;
      isAdmin       = false;
      currentUserId = null;
      showLoginPage();
    }
  });
}

// ============== EVENT LISTENERS ==============
function setupEventListeners() {
  const loginForm = document.getElementById('loginForm');
  if (loginForm) loginForm.addEventListener('submit', handleLogin);
  const createAccountForm = document.getElementById('createAccountForm');
  if (createAccountForm) createAccountForm.addEventListener('submit', handleCreateAccount);
  const forgotPasswordForm = document.getElementById('forgotPasswordForm');
  if (forgotPasswordForm) forgotPasswordForm.addEventListener('submit', handleForgotPassword);
  const createUserForm = document.getElementById('createUserForm');
  if (createUserForm) createUserForm.addEventListener('submit', handleCreateUser);
  const showCreateAccountLink = document.getElementById('showCreateAccount');
  if (showCreateAccountLink) showCreateAccountLink.addEventListener('click', function(e) { e.preventDefault(); showCreateAccount(); });
  const showForgotPasswordLink = document.getElementById('showForgotPassword');
  if (showForgotPasswordLink) showForgotPasswordLink.addEventListener('click', function(e) { e.preventDefault(); showForgotPassword(); });
  const resendOtpLink = document.getElementById('resendOtpLink');
  if (resendOtpLink) resendOtpLink.addEventListener('click', function(e) {
    e.preventDefault();
    if (pendingPasswordEmail) sendPasswordOtp(pendingPasswordEmail);
  });
  const changeEmailLink = document.getElementById('changeEmailLink');
  if (changeEmailLink) changeEmailLink.addEventListener('click', function(e) { e.preventDefault(); showForgotPassword(); });
  const createAccountBackToLogin = document.getElementById('createAccountBackToLogin');
  if (createAccountBackToLogin) createAccountBackToLogin.addEventListener('click', function(e) { e.preventDefault(); showLoginPage(); });
  const forgotPasswordBackToLogin = document.getElementById('forgotPasswordBackToLogin');
  if (forgotPasswordBackToLogin) forgotPasswordBackToLogin.addEventListener('click', function(e) { e.preventDefault(); showLoginPage(); });
  const adminPanelBtn = document.getElementById('adminPanelBtn');
  if (adminPanelBtn) adminPanelBtn.addEventListener('click', function() {
    if (isAdmin) { switchTab('admin'); loadUsersTable(); updateAdminInfo(); }
  });
  document.querySelectorAll('.nav-item[data-tab]').forEach(function(btn) {
    btn.addEventListener('click', function() {
      const tab = btn.dataset.tab;
      if (tab !== 'admin' || isAdmin) switchTab(tab);
    });
  });
  const grossInput   = document.getElementById('grossSalary');
  const minWageInput = document.getElementById('minWage');
  if (grossInput) grossInput.addEventListener('input', function() {
    if (lwfMode === 'auto') updateLWFAuto();
    if (ptMode  === 'auto') updatePTAuto();
    setPFApplicable(pfApplicable);
    updateBonusPreview(); // ✅ update bonus on gross change
  });
  if (minWageInput) minWageInput.addEventListener('input', function() {
    setPFApplicable(pfApplicable);
    updateBonusPreview(); // ✅ update bonus on minWage change
  });
}

// ============== PAGE NAVIGATION ==============
function showLoginPage() {
  safeToggle('loginPage', false);
  safeToggle('createAccountPage', true);
  safeToggle('forgotPasswordPage', true);
  safeToggle('mainApp', true);
  safeToggle('loginError', true);
  const form = document.getElementById('loginForm');
  if (form) form.reset();
}
function showCreateAccount() {
  safeToggle('loginPage', true);
  safeToggle('createAccountPage', false);
  safeToggle('forgotPasswordPage', true);
  safeToggle('mainApp', true);
  document.getElementById('createAccountForm')?.reset();
  safeToggle('createAccountError', true);
  safeToggle('createAccountSuccess', true);
}
function showForgotPassword() {
  safeToggle('loginPage', true);
  safeToggle('createAccountPage', true);
  safeToggle('forgotPasswordPage', false);
  safeToggle('mainApp', true);
  document.getElementById('forgotPasswordForm')?.reset();
  pendingPasswordEmail = null;
  setPasswordResetStep('email');
  showPasswordResetMessage();
}
function showMainApp() {
  safeToggle('loginPage', true);
  safeToggle('createAccountPage', true);
  safeToggle('forgotPasswordPage', true);
  safeToggle('mainApp', false);
  if (typeof liveCalc === 'function') liveCalc();
}
function safeToggle(elementId, hide) {
  const el = document.getElementById(elementId);
  if (el) el.classList.toggle('hidden', hide);
}

// ============== AUTH FUNCTIONS ==============
function togglePassword(inputId) {
  const input = document.getElementById(inputId);
  if (input) input.type = input.type === 'password' ? 'text' : 'password';
}

function createInitialPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%';
  const values = new Uint32Array(12);
  crypto.getRandomValues(values);
  return Array.from(values, value => alphabet[value % alphabet.length]).join('');
}

async function notifyAccountEmail(params) {
  const callbackName = 'ctcMailCallback_' + Date.now() + '_' + Math.floor(Math.random() * 100000);
  const query = new URLSearchParams(Object.assign({}, params, { callback: callbackName })).toString();
  return new Promise(function(resolve, reject) {
    const script = document.createElement('script');
    const cleanup = function() {
      delete window[callbackName];
      script.remove();
    };
    const timer = setTimeout(function() {
      cleanup();
      reject(new Error('Mail service timed out'));
    }, 90000);
    window[callbackName] = function(data) {
      clearTimeout(timer);
      cleanup();
      if (!data || !data.success) reject(new Error(data?.message || 'Mail service rejected the request'));
      else resolve(data);
    };
    script.onerror = function() {
      clearTimeout(timer);
      cleanup();
      reject(new Error('Could not connect to mail service'));
    };
    script.src = ACCOUNT_MAIL_ENDPOINT + '?' + query;
    document.head.appendChild(script);
  });
}

async function handleCreateAccount(e) {
  e.preventDefault();
  const name = (document.getElementById('createUsername')?.value || '').trim();
  const companyName = (document.getElementById('createCompanyName')?.value || '').trim();
  const email = (document.getElementById('createEmail')?.value || '').trim().toLowerCase();
  const contactNumber = (document.getElementById('createContactNumber')?.value || '').trim();
  const errorEl = document.getElementById('createAccountError');
  const successEl = document.getElementById('createAccountSuccess');
  if (errorEl) errorEl.classList.add('hidden');
  if (successEl) successEl.classList.add('hidden');
  if (!name || !companyName || !email || !contactNumber) { showError(errorEl, 'All fields are required'); return; }
  if (!/^\d{10}$/.test(contactNumber)) { showError(errorEl, 'Enter a valid 10-digit contact number'); return; }

  const password = createInitialPassword();
  let createdCredential = null;
  isCreatingAccount = true;
  try {
    createdCredential = await auth.createUserWithEmailAndPassword(email, password);
    await db.collection('users').doc(createdCredential.user.uid).set({
      uid: createdCredential.user.uid, name, username: name, companyName, email, contactNumber,
      role: 'user', createdAt: firebase.firestore.FieldValue.serverTimestamp(), lastLogin: null
    });
    const mailResult = await notifyAccountEmail({ action: 'createAccount', email, companyName, password, contactNumber, userName: name });
    await auth.signOut();
    if (successEl) {
      successEl.textContent = mailResult.mailSent === false
        ? 'Account created and saved. Email could not be sent; ask the administrator to authorize Gmail.'
        : 'Account created. Your login password has been sent to your email.';
      successEl.classList.remove('hidden');
    }
    document.getElementById('createAccountForm')?.reset();
    setTimeout(showLoginPage, 1000);
  } catch (error) {
    if (createdCredential) {
      try {
        await db.collection('users').doc(createdCredential.user.uid).delete();
        await createdCredential.user.delete();
      } catch (cleanupError) {
        console.warn('Could not clean up incomplete account:', cleanupError);
      }
    }
    let message = 'Account creation failed';
    if (error.code === 'auth/email-already-in-use') message = 'Email already registered';
    else if (error.code === 'auth/invalid-email') message = 'Invalid email format';
    else if (error.code === 'auth/weak-password') message = 'Generated password was rejected. Please try again.';
    else if (error.code === 'auth/operation-not-allowed') message = 'Email/Password sign-up is disabled in Firebase. Enable it in Firebase Console > Authentication > Sign-in method.';
    else if (error.code === 'auth/invalid-api-key') message = 'Firebase API key is invalid or restricted.';
    else if (error.code === 'auth/project-not-found') message = 'Firebase project was not found. Check the Firebase configuration.';
    else if (error.code === 'auth/unauthorized-domain') message = 'This website domain is not authorized in Firebase Authentication settings.';
    else if (error.code === 'auth/network-request-failed') message = 'Network request failed. Check your internet connection and reload the page.';
    else if (error.message) message += ': ' + error.message;
    console.error('Create account failed:', error.code || error.message, error);
    showError(errorEl, message);
  } finally {
    isCreatingAccount = false;
    if (auth.currentUser) await auth.signOut();
  }
}

function setPasswordResetStep(step) {
  passwordResetStep = step;
  const onOtp = step === 'otp';
  const onPassword = step === 'password';
  const emailInput = document.getElementById('forgotEmail');
  if (emailInput) emailInput.readOnly = step !== 'email';
  safeToggle('otpStep', !(onOtp || onPassword));
  safeToggle('passwordStep', !onPassword);
  const otpInput = document.getElementById('forgotOtp');
  if (otpInput) otpInput.readOnly = onPassword;
  const submit = document.getElementById('forgotPasswordSubmit');
  if (submit) {
    submit.disabled = false;
    submit.textContent = onPassword ? 'Update Password & Sign In' : onOtp ? 'Verify OTP' : 'Send OTP';
  }
  if (onOtp) otpInput?.focus();
  if (onPassword) document.getElementById('resetNewPassword')?.focus();
}

function showPasswordResetMessage(kind, message) {
  const errorEl = document.getElementById('forgotPasswordError');
  const successEl = document.getElementById('forgotPasswordSuccess');
  if (errorEl) errorEl.classList.add('hidden');
  if (successEl) successEl.classList.add('hidden');
  if (!message) return;
  if (kind === 'error') { showError(errorEl, message); return; }
  if (successEl) { successEl.textContent = message; successEl.classList.remove('hidden'); }
}

async function sendPasswordOtp(email) {
  const submit = document.getElementById('forgotPasswordSubmit');
  if (submit) { submit.disabled = true; submit.textContent = 'Sending OTP…'; }
  showPasswordResetMessage('success', 'Sending OTP to ' + email + '. This can take up to a minute…');
  try {
    await notifyAccountEmail({ action: 'sendOtp', email });
    pendingPasswordEmail = email;
    setPasswordResetStep('otp');
    showPasswordResetMessage('success', 'OTP sent to ' + email + '. Enter it below.');
  } catch (error) {
    if (error.message === 'Mail service timed out') {
      // The mail service is slow on cold starts; the email may still arrive.
      pendingPasswordEmail = email;
      setPasswordResetStep('otp');
      showPasswordResetMessage('success', 'OTP is taking longer than usual. If it arrives, enter it below, or click Resend OTP.');
      return;
    }
    setPasswordResetStep(pendingPasswordEmail ? 'otp' : 'email');
    showPasswordResetMessage('error', 'Could not send OTP: ' + (error.message || 'please try again.'));
  }
}

async function handleForgotPassword(e) {
  e.preventDefault();
  const email = (document.getElementById('forgotEmail')?.value || '').trim().toLowerCase();
  const otp = (document.getElementById('forgotOtp')?.value || '').trim();
  const submit = document.getElementById('forgotPasswordSubmit');
  showPasswordResetMessage();

  if (passwordResetStep === 'email') {
    if (!email) { showPasswordResetMessage('error', 'Please enter your email address'); return; }
    await sendPasswordOtp(email);
    return;
  }

  if (passwordResetStep === 'otp') {
    if (!/^\d{6}$/.test(otp)) { showPasswordResetMessage('error', 'Enter the 6-digit OTP from your email'); return; }
    setPasswordResetStep('password');
    showPasswordResetMessage('success', 'Now set your new password.');
    return;
  }

  const newPassword = document.getElementById('resetNewPassword')?.value || '';
  const confirmPassword = document.getElementById('resetConfirmPassword')?.value || '';
  if (newPassword.length < 8) { showPasswordResetMessage('error', 'New password must be at least 8 characters'); return; }
  if (newPassword !== confirmPassword) { showPasswordResetMessage('error', 'Passwords do not match'); return; }
  if (submit) { submit.disabled = true; submit.textContent = 'Updating password…'; }
  try {
    await notifyAccountEmail({ action: 'resetPassword', email: pendingPasswordEmail, otp, newPassword });
  } catch (error) {
    if (/otp/i.test(error.message || '')) {
      // Wrong or expired OTP: send the user back to fix it.
      const otpInput = document.getElementById('forgotOtp');
      if (otpInput) otpInput.value = '';
      setPasswordResetStep('otp');
      showPasswordResetMessage('error', 'Invalid or expired OTP. Enter the correct OTP or click Resend OTP.');
    } else {
      setPasswordResetStep('password');
      showPasswordResetMessage('error', error.message || 'Could not update password');
    }
    return;
  }
  const signInEmail = pendingPasswordEmail;
  pendingPasswordEmail = null;
  showPasswordResetMessage('success', 'Password updated. Signing you in…');
  try {
    await auth.signInWithEmailAndPassword(signInEmail, newPassword);
  } catch (error) {
    showLoginPage();
    const loginEmail = document.getElementById('loginEmail');
    if (loginEmail) loginEmail.value = signInEmail;
    showToast('✓ Password updated. Please sign in with your new password.');
  }
}

async function handleLogin(e) {
  e.preventDefault();
  const email    = (document.getElementById('loginEmail')?.value || '').trim().toLowerCase();
  const password = document.getElementById('loginPassword')?.value || '';
  const errorEl  = document.getElementById('loginError');
  if (errorEl) errorEl.classList.add('hidden');
  if (!email || !password) { showError(errorEl, 'Please enter email and password'); return; }
  try { await auth.signInWithEmailAndPassword(email, password); }
  catch (error) {
    let msg = 'Login failed';
    if (error.code === 'auth/user-not-found')         msg = 'No account with this email';
    else if (error.code === 'auth/wrong-password')    msg = 'Incorrect password';
    else if (error.code === 'auth/invalid-email')     msg = 'Invalid email format';
    else if (error.code === 'auth/too-many-requests') msg = 'Too many attempts. Try later.';
    showError(errorEl, msg);
  }
}

async function handleCreateUser(e) {
  e.preventDefault();
  if (!isAdmin) { showToast('⚠️ Admin access required'); return; }
  const name            = (document.getElementById('newUserName')?.value || '').trim();
  const email           = (document.getElementById('newUserEmail')?.value || '').trim().toLowerCase();
  const password        = document.getElementById('newUserPassword')?.value || '';
  const confirmPassword = document.getElementById('confirmNewPassword')?.value || '';
  const msgEl = document.getElementById('createUserMsg');
  if (msgEl) msgEl.classList.add('hidden');
  if (!name || !email || !password) { showError(msgEl, 'All fields are required', true); return; }
  if (password.length < 8)          { showError(msgEl, 'Password must be at least 8 characters', true); return; }
  if (password !== confirmPassword)  { showError(msgEl, 'Passwords do not match', true); return; }
  try {
    const userCredential = await auth.createUserWithEmailAndPassword(email, password);
    const uid = userCredential.user.uid;
    await db.collection('users').doc(uid).set({
      uid, name, email, role: 'user', createdBy: currentUserId,
      createdAt: firebase.firestore.FieldValue.serverTimestamp(), lastLogin: null
    });
    showSuccess(msgEl, '✓ User "' + name + '" created! Share credentials with them.');
    document.getElementById('createUserForm')?.reset();
    loadUsersTable();
  } catch (error) {
    let msg = 'Failed to create user';
    if (error.code === 'auth/email-already-in-use') msg = 'Email already registered';
    showError(msgEl, msg, true);
  }
}

function logout() {
  auth.signOut()
    .then(function() { showToast('↪️ Logged out successfully'); })
    .catch(function() { showToast('⚠️ Logout failed'); });
}

async function updateLastLogin() {
  if (!currentUserId) return;
  try {
    await db.collection('users').doc(currentUserId).update({ lastLogin: firebase.firestore.FieldValue.serverTimestamp() });
  } catch (e) { console.warn('Could not update last login:', e); }
}

// ============== ADMIN PANEL ==============
function updateAdminInfo() {
  if (!isAdmin || !currentUser) return;
  const adminInfoEl = document.getElementById('currentAdminInfo');
  if (adminInfoEl) adminInfoEl.textContent = currentUser.name + ' • ' + (currentUser.companyName || 'N/A');
}

async function loadUsersTable() {
  if (!isAdmin) return;
  const tbody      = document.getElementById('usersTableBody');
  const noUsersMsg = document.getElementById('noUsersMsg');
  if (!tbody) return;
  try {
    const snapshot = await db.collection('users').where('role', '==', 'user').orderBy('createdAt', 'desc').get();
    if (snapshot.empty) {
      tbody.innerHTML = '';
      if (noUsersMsg) noUsersMsg.classList.remove('hidden');
      if (document.getElementById('totalUsersCount')) document.getElementById('totalUsersCount').textContent = '0';
      return;
    }
    if (noUsersMsg) noUsersMsg.classList.add('hidden');
    let html = ''; let count = 0;
    snapshot.forEach(function(doc) {
      const user = doc.data(); count++;
      const date = user.createdAt?.toDate()?.toLocaleDateString('en-IN', { year: 'numeric', month: 'short', day: 'numeric' }) || 'N/A';
      html += '<tr><td><strong>' + escapeHtml(user.name) + '</strong></td><td>' + escapeHtml(user.email) + '</td><td>' + date + '</td><td><button class="btn-sm btn-delete" onclick="deleteUser(\'' + user.uid + '\')">🗑️ Delete</button></td></tr>';
    });
    tbody.innerHTML = html;
    if (document.getElementById('totalUsersCount')) document.getElementById('totalUsersCount').textContent = count;
  } catch (error) {
    console.error('Load users error:', error);
    showToast('⚠️ Failed to load users');
  }
}

async function deleteUser(uid) {
  if (!isAdmin) return;
  if (!confirm('Are you sure you want to delete this user?')) return;
  try {
    await db.collection('users').doc(uid).delete();
    showToast('✓ User deleted from system');
    loadUsersTable();
  } catch (error) { showToast('⚠️ Failed to delete user'); }
}

async function clearAllData() {
  if (!isAdmin) return;
  if (!confirm('⚠️ WARNING: This will delete ALL user data!\n\nAre you absolutely sure?')) return;
  const confirmText = prompt('Type "DELETE ALL" to confirm:');
  if (confirmText !== 'DELETE ALL') { showToast('⚠️ Operation cancelled'); return; }
  try {
    const snapshot = await db.collection('users').where('role', '==', 'user').get();
    const batch    = db.batch();
    snapshot.forEach(function(doc) { batch.delete(doc.ref); });
    await batch.commit();
    showToast('✓ All user data cleared');
    loadUsersTable();
  } catch (error) { showToast('⚠️ Failed to clear data'); }
}

// ============== UTILITY ==============
function showError(element, message, isAdminForm) {
  if (!element) return;
  element.textContent = message;
  element.classList.remove('hidden');
  element.className = isAdminForm ? 'admin-msg error' : 'auth-error';
}
function showSuccess(element, message) {
  if (!element) return;
  element.textContent = message;
  element.classList.remove('hidden');
  element.className = 'admin-msg success';
}
function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text || '';
  return div.innerHTML;
}
function showToast(msg) {
  const t = document.getElementById('toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(function() { t.classList.remove('show'); }, 3000);
}
function updateUserInfo() {
  if (!currentUser) return;
  const nameEl   = document.getElementById('userName');
  const emailEl  = document.getElementById('userEmail');
  const avatarEl = document.getElementById('userAvatar');
  if (nameEl)   nameEl.textContent   = currentUser.name;
  if (emailEl)  emailEl.textContent  = currentUser.email;
  if (avatarEl && currentUser.name) avatarEl.textContent = currentUser.name.charAt(0).toUpperCase();
}

// ============== CALCULATOR INIT ==============
function initializeCalculator() {
  setPFApplicable('Y');
  pfBaseMode     = 'standard';
  pfAddVoluntary = false;
  pfEmployerRate = '12.5';
  _syncPFUI();
  setLeaveMode('auto');
  gratuityApplicable = 'Y';
  setGratuity('Y');
  setLWFMode('auto');
  setPTMode('auto');
  const currentMonth = new Date().getMonth() + 1;
  const monthEl      = document.getElementById('lwfMonth');
  const ptMonthEl    = document.getElementById('ptMonth');
  if (monthEl)   monthEl.value   = currentMonth;
  if (ptMonthEl) ptMonthEl.value = currentMonth;
  populateWorkStateSelect();
  const workMonthEl = document.getElementById('workMonth');
  if (workMonthEl) workMonthEl.value = currentMonth;
  updateWorkStateHint();

  // ✅ Init bonus
  bonusApplicable = 'Y';
  bonusBase       = 'minwage';
  bonusPercentMode = 'default';
  bonusCustomPercent = 8.33;
  setBonusApplicable('Y');
  setBonusBase('minwage');
  updateBonusPreview();


  // ✅ Init leave applicable
  leaveApplicable = 'Y';
  injectLeaveApplicableToggle();
  setLeaveApplicable('Y');

  // ✅ Init input mode
  inputMode = 'gross';
  setInputMode('gross');
}

// ============================================================
//  ✅ CORE CTC ENGINE — Bonus Base configurable, Health Insurance
// ============================================================
function computeCTC(gross, minWage, pf, pt, lwf, healthInsuranceAmt, leaveOverride,
                    pfBaseModeOverride, pfVoluntaryOverride, pfVolPctOverride,
                    pfSpecAmtOverride, pfEmpRateOverride, leavesPerYear, previousBasic,
                    bonusApplOverride, bonusBaseOverride, bonusPercentOverride, exGratiaAmt,
                    lwfEmployerOverride, pliAmt, leaveApplOverride, gratuityApplOverride,
                    hraMinPctOverride) {

  gross   = Math.round(gross);

  // State minimum HRA (share of Basic). Bulk passes it per row; the single
  // calculator takes it from the selected Work State.
  const hraMinPct = (typeof hraMinPctOverride === 'number' && hraMinPctOverride >= 0)
    ? hraMinPctOverride
    : getStateMinHraPct(document.getElementById('workState')?.value);
  // Smallest Gross that still holds Basic plus the state's minimum HRA
  const grossFloorFor = function(b) { return b + Math.round(b * hraMinPct); };
  minWage = Math.round(minWage);

  previousBasic = (previousBasic !== undefined && previousBasic !== null && !isNaN(previousBasic))
    ? Math.round(previousBasic) : null;

  const effectiveLeaves = (leavesPerYear !== undefined && leavesPerYear !== null && !isNaN(leavesPerYear))
    ? leavesPerYear
    : (typeof leaveMode !== 'undefined' && leaveMode === 'manual'
        ? (parseInt(document.getElementById('leaveCountInput')?.value) || 15)
        : 15);

  const resolvedBase    = pfBaseModeOverride  ?? (typeof pfBaseMode !== 'undefined' ? pfBaseMode : 'standard');
  const resolvedHasVol  = pfVoluntaryOverride ?? (typeof pfAddVoluntary !== 'undefined' ? pfAddVoluntary : false);
  const resolvedVolPct  = pfVolPctOverride    ?? (parseFloat(document.getElementById('pfVoluntaryPct')?.value) || 0);
  const resolvedSpecAmt = pfSpecAmtOverride   ?? (parseFloat(document.getElementById('pfSpecificAmtVal')?.value) || 0);
  const resolvedEmpRate = pfEmpRateOverride   ?? (typeof pfEmployerRate !== 'undefined' ? pfEmployerRate : '12.5');

  // ✅ Resolved bonus percentage (default 8.33% or custom, or bulk override)
  const resolvedBonusPercent = (bonusPercentOverride !== undefined && bonusPercentOverride !== null && !isNaN(bonusPercentOverride))
    ? bonusPercentOverride
    : (typeof getBonusPercent === 'function' ? getBonusPercent() : 8.33);

  // ============================================================
  // ITERATIVE SOLVE: Basic = MAX(50% of InitialCTC, Min Wage, Previous Basic)
  // InitialCTC = Gross + EPF_Emp + EDLI + Bonus + ESI_Emp
  // ESI_Emp depends on Basic, EPF depends on Basic, Bonus depends on Basic
  // So we iterate until Basic converges
  // ============================================================

  let basic = minWage; // starting estimate
  let basicOneIterAgo = null;  // basic value from the previous iteration

  for (let iter = 0; iter < 30; iter++) {

    // PF mandatory check
    let pfCurrent = pf;
    if (basic <= PF_CONFIG.EPFO_OLD_CEILING && pfCurrent !== 'Y') pfCurrent = 'Y';

    // PF Wages
    let pfWages = 0;
    if (pfCurrent === 'Y') {
      // Keep the pre-change salary structure stable; the revised ceiling is
      // applied to the final contribution after Basic has converged.
      const ceilingForBasicSolve = resolvedBase === 'standard'
        ? PF_CONFIG.EPFO_OLD_CEILING
        : PF_CONFIG.EPFO_NEW_CEILING;
      pfWages = getPFWages(basic, resolvedBase, resolvedSpecAmt, ceilingForBasicSolve);
    }

    // EPF Employer
    let epfEmployer = 0;
    if (pfCurrent === 'Y') {
      epfEmployer = Math.round(pfWages * parseFloat(resolvedEmpRate) / 100);
    }

    // EDLI
    const edliEmployer = pfCurrent === 'Y'
      ? calculatePFContributions(pfWages, resolvedEmpRate, basic).edli
      : 0;

    // Bonus
    const bonus = computeBonusAmount(basic, minWage, gross, bonusApplOverride, bonusBaseOverride, resolvedBonusPercent);

    // ESI Employer (3.25% of Basic if Basic <= 21000)
    const esiEmployer = basic <= 21000 ? Math.round(basic * 0.0325) : 0;

    // Initial CTC = Gross + EPF Emp + EDLI + Bonus + ESI Emp
    // (Gross can never be less than Basic + state minimum HRA — see the floor after the loop)
    const initialCTC = Math.max(gross, grossFloorFor(basic)) + epfEmployer + edliEmployer + bonus + esiEmployer;

    // New Basic = MAX(50% of Initial CTC, Minimum Wage, Previous Basic)
    // (no Gross cap — Basic is purely the highest of these three)
    let newBasic = Math.round(Math.max(
      initialCTC * 0.50,
      minWage,
      previousBasic || 0
    ));

    // Convergence check
    if (Math.abs(newBasic - basic) <= 1) {
      basic = newBasic;
      break;
    }

    // Oscillation guard: near the Rs.21,000 ESI / bonus-eligibility threshold
    // Bonus + ESI Employer switch on/off, so Initial CTC (and Basic) can bounce
    // between two values forever. If newBasic matches the value from two steps
    // back, we are in that 2-cycle — settle on the higher value so Basic stays
    // at 50% of the Initial CTC that still counts Bonus + ESI. (Once Basic clears
    // Rs.21,000 the final calc drops Bonus + ESI Employer to 0.)
    if (basicOneIterAgo !== null && Math.abs(newBasic - basicOneIterAgo) <= 1) {
      basic = Math.max(newBasic, basic);
      break;
    }

    basicOneIterAgo = basic;
    basic = newBasic;
  }

  // ============================================================
  // FINAL CALCULATION with converged basic
  // ============================================================

  // Gross cannot be less than the total of its heads (Basic + HRA + Conveyance
  // + Defray). If Min Wage / Previous Basic pushes Basic above Gross, raise
  // Gross to Basic so the heads still add up to Gross. In states with a minimum
  // HRA (Maharashtra: 5% of Basic), Gross must also hold that minimum HRA.
  const grossBeforeFloor = gross;
  if (grossFloorFor(basic) > gross) gross = grossFloorFor(basic);
  const grossRaisedForHra = hraMinPct > 0 && gross > grossBeforeFloor && gross > basic;

  let pfFinal = pf;
  if (basic <= PF_CONFIG.EPFO_OLD_CEILING && pfFinal !== 'Y') pfFinal = 'Y';

  // PF Wages final
  let pfWages = 0;
  if (pfFinal === 'Y') {
    pfWages = getPFWages(basic, resolvedBase, resolvedSpecAmt, PF_CONFIG.EPFO_NEW_CEILING);
  }

  // EPF Employee
  let epfEmployee = 0;
  if (pfFinal === 'Y') {
    const basePF         = calculatePFContributions(pfWages, resolvedEmpRate, basic).employeePF;
    const voluntaryExtra = resolvedHasVol ? roundCurrency(pfWages * resolvedVolPct / 100) : 0;
    epfEmployee          = basePF + voluntaryExtra;
  }

  // EPF Employer
  let epfEmployer = 0;
  if (pfFinal === 'Y') {
    epfEmployer = Math.round(pfWages * parseFloat(resolvedEmpRate) / 100);
  }

  // EDLI
  const edliEmployer = pfFinal === 'Y'
    ? calculatePFContributions(pfWages, resolvedEmpRate, basic).edli
    : 0;

  // Bonus
  const bonus = computeBonusAmount(basic, minWage, gross, bonusApplOverride, bonusBaseOverride, resolvedBonusPercent);

  // ESI
  const esiEmployer = basic <= 21000 ? Math.round(basic * 0.0325) : 0;
  const esiEmployee = basic <= 21000 ? Math.round(basic * 0.0075) : 0;

  // Initial CTC (now includes ESI Employer)
  const initialCTC = gross + epfEmployer + edliEmployer + bonus + esiEmployer;

  // HRA = 50% of Basic
  let hra = Math.round(basic * 0.5);
  if (basic + hra > gross) hra = Math.max(gross - basic, 0);
  // Never below the state's minimum HRA (Gross was raised above to make room)
  const minHra = Math.round(basic * hraMinPct);
  if (hra < minHra) hra = minHra;

  // Conveyance / Defray
  let deferAllowance = 0;
  let conv           = 0;
  if (gross > 100000) {
    deferAllowance  = Math.round(gross * 0.10);
    const usedSoFar = basic + hra + deferAllowance;
    if (usedSoFar > gross) {
      deferAllowance = Math.max(gross - basic - hra, 0);
      conv           = 0;
    } else {
      conv = Math.max(gross - basic - hra - deferAllowance, 0);
    }
  } else {
    conv = Math.max(gross - basic - hra, 0);
  }

  const healthIns = Math.round(healthInsuranceAmt || 0);

  // Leave Component
  const leaveAuto      = Math.round((basic / 26) * (effectiveLeaves / 12));
  const leaveRaw       = (leaveOverride !== null && leaveOverride !== undefined && !isNaN(leaveOverride) && leaveOverride >= 0)
    ? Math.round(leaveOverride) : leaveAuto;
  // Bulk passes a per-row Leave (Y/N); otherwise use the screen toggle.
  const leaveAppl      = (leaveApplOverride === 'Y' || leaveApplOverride === 'N')
    ? leaveApplOverride
    : ((typeof leaveApplicable !== 'undefined') ? leaveApplicable : 'Y');
  const leaveComponent = leaveAppl === 'N' ? 0 : leaveRaw;

  // LWF Employer
  const lwfEmployerContrib = (function() {
    // Explicit override (bulk processing passes the state-wise employer amount here)
    if (lwfEmployerOverride !== undefined && lwfEmployerOverride !== null && !isNaN(lwfEmployerOverride) && lwfEmployerOverride >= 0) {
      return lwfEmployerOverride;
    }
    if (lwfMode === 'auto') {
      const stateEl = document.getElementById('lwfState');
      if (stateEl && stateEl.value) {
        return computeLWFEmployerAuto(stateEl.value,
          parseInt(document.getElementById('lwfMonth')?.value) || 12, gross);
      }
    }
    return lwf;
  })();

  // Gratuity
  // Bulk passes a per-row Gratuity (Y/N); otherwise use the screen toggle.
  const gratuityAppl = (gratuityApplOverride === 'Y' || gratuityApplOverride === 'N')
    ? gratuityApplOverride
    : ((typeof gratuityApplicable !== 'undefined') ? gratuityApplicable : 'Y');
  const gratuityComponent = gratuityAppl === 'Y'
    ? Math.round(basic * 0.0481)
    : 0;

  // Ex-Gratia and PLI remain separate employer-cost components.
  const resolvedExGratia = normalizeOptionalAmount(exGratiaAmt);
  const resolvedPLI = normalizeOptionalAmount(pliAmt);
  const exGratia = resolvedExGratia === null ? 0 : resolvedExGratia;
  const pli = resolvedPLI === null ? 0 : resolvedPLI;
  const exGratiaAnnual = roundCurrency(exGratia * 12);
  const pliAnnual = roundCurrency(pli * 12);

  // Final CTC
  const finalCTC = initialCTC + healthIns + lwfEmployerContrib + leaveComponent + gratuityComponent + exGratia + pli;

  // Cash in Hand
  const cashInHand = gross - epfEmployee - esiEmployee - lwf - pt;

  const pfModeLabel = (function() {
    if (pfFinal !== 'Y') return 'No PF';
    const volSuffix  = resolvedHasVol ? ' + Voluntary ' + resolvedVolPct + '% (Emp Only)' : '';
    const rateSuffix = resolvedEmpRate === '12' ? ' | Empl@12% | EDLI=0' : '';
    switch (resolvedBase) {
      case 'standard':     return 'Standard (PF Wages=min(Basic,Rs.' + PF_CONFIG.EPFO_NEW_CEILING.toLocaleString('en-IN') + '))' + volSuffix + rateSuffix;
      case 'full_basic':   return 'Full Basic (PF Wages=Basic)' + volSuffix + rateSuffix;
      case 'specific_amt': return 'Specific PF Wages Rs.' + Math.round(resolvedSpecAmt).toLocaleString('en-IN') + volSuffix + rateSuffix;
      default:             return 'Standard';
    }
  })();

  return normalizeCalculationResult({
    gross, basic, hra, conv,
    hraMinPct,
    minHra,
    grossRaisedForHra,
    convLabel      : 'Conveyance',
    deferAllowance,
    isHighGross    : gross > 100000,
    minWage,
    previousBasic,
    pfApplicable   : pfFinal,
    pfWages,
    pfEmployerRate : resolvedEmpRate,
    epfEmployer, edliEmployer, bonus, initialCTC,
    esiEmployer, esiEmployee,
    healthInsurance: healthIns,
    leaveComponent, leaveAuto,
    gratuityComponent,
    exGratia,
    pli,
    exGratiaMonthly: exGratia,
    exGratiaAnnual,
    pliMonthly: pli,
    pliAnnual,
    totalExGratiaPLI: roundCurrency(exGratia + pli),
    totalExGratiaPLIAnnual: roundCurrency(exGratiaAnnual + pliAnnual),
    leavesPerYear  : effectiveLeaves,
    leaveApplicable: leaveAppl,
    gratuityApplicable: gratuityAppl,
    lwf, pt,
    finalCTC,
    finalCTCAnnual : finalCTC * 12,
    epfEmployee,
    lwfEmployee    : lwf,
    lwfEmployer    : lwfEmployerContrib,
    ptDeduction    : pt,
    cashInHand,
    pfModeLabel,
    pfBaseUsed     : resolvedBase,
    pfHasVoluntary : resolvedHasVol,
    pfVolPct       : resolvedVolPct,
    pfSpecAmt      : resolvedSpecAmt,
    leaveMode      : (leaveOverride !== null && leaveOverride !== undefined && !isNaN(leaveOverride) && leaveOverride >= 0) ? 'manual' : 'auto',
    bonusApplicable: bonusApplOverride !== undefined ? bonusApplOverride : bonusApplicable,
    bonusBase      : bonusBaseOverride  !== undefined ? bonusBaseOverride  : bonusBase,
    bonusPercent   : resolvedBonusPercent,
    pfComparison   : getPFComparison(basic, resolvedBase, resolvedSpecAmt, resolvedEmpRate, pfFinal === 'Y'),
    ctcTreatment,
  });
}

// ============================================================
//  ✅ REVERSE CALC helpers — pass bonus overrides through
// ============================================================
function reverseCalcFromFinalCTC(targetFinalCTC, minWage, pt, lwf, healthInsAmt, leavesPerYear, prevBasic, exGratiaAmt, pliAmt) {
  var lo = minWage, hi = targetFinalCTC * 2, mid, result, iterations = 0;
  while (lo < hi - 1 && iterations < 100) {
    mid    = Math.round((lo + hi) / 2);
    result = computeCTC(mid, minWage, pfApplicable, pt, lwf, healthInsAmt, null,
      undefined, undefined, undefined, undefined, undefined, leavesPerYear, prevBasic, undefined, undefined, undefined, exGratiaAmt, undefined, pliAmt);
    if (result.finalCTC < targetFinalCTC) lo = mid; else hi = mid;
    iterations++;
  }
  var rLo = computeCTC(lo, minWage, pfApplicable, pt, lwf, healthInsAmt, null, undefined, undefined, undefined, undefined, undefined, leavesPerYear, prevBasic, undefined, undefined, undefined, exGratiaAmt, undefined, pliAmt);
  var rHi = computeCTC(hi, minWage, pfApplicable, pt, lwf, healthInsAmt, null, undefined, undefined, undefined, undefined, undefined, leavesPerYear, prevBasic, undefined, undefined, undefined, exGratiaAmt, undefined, pliAmt);
  var chosenGross = (Math.abs(rHi.finalCTC - targetFinalCTC) <= Math.abs(rLo.finalCTC - targetFinalCTC)) ? hi : lo;
  return computeCTC(chosenGross, minWage, pfApplicable, pt, lwf, healthInsAmt, null,
    undefined, undefined, undefined, undefined, undefined, leavesPerYear, prevBasic, undefined, undefined, undefined, exGratiaAmt, undefined, pliAmt);
}

  function reverseCalcFromInitialCTC(targetInitialCTC, minWage, pt, lwf, healthInsAmt, leavesPerYear, prevBasic, exGratiaAmt, pliAmt) {
  var lo = minWage, hi = targetInitialCTC * 2, mid, result, iterations = 0;
  while (lo < hi - 1 && iterations < 100) {
    mid    = Math.round((lo + hi) / 2);
    result = computeCTC(mid, minWage, pfApplicable, pt, lwf, healthInsAmt, null,
      undefined, undefined, undefined, undefined, undefined, leavesPerYear, prevBasic, undefined, undefined, undefined, exGratiaAmt, undefined, pliAmt);
    if (result.initialCTC < targetInitialCTC) lo = mid; else hi = mid;
    iterations++;
  }
  var rLo = computeCTC(lo, minWage, pfApplicable, pt, lwf, healthInsAmt, null, undefined, undefined, undefined, undefined, undefined, leavesPerYear, prevBasic, undefined, undefined, undefined, exGratiaAmt, undefined, pliAmt);
  var rHi = computeCTC(hi, minWage, pfApplicable, pt, lwf, healthInsAmt, null, undefined, undefined, undefined, undefined, undefined, leavesPerYear, prevBasic, undefined, undefined, undefined, exGratiaAmt, undefined, pliAmt);
  var chosenGross = (Math.abs(rHi.initialCTC - targetInitialCTC) <= Math.abs(rLo.initialCTC - targetInitialCTC)) ? hi : lo;
  return computeCTC(chosenGross, minWage, pfApplicable, pt, lwf, healthInsAmt, null,
    undefined, undefined, undefined, undefined, undefined, leavesPerYear, prevBasic, undefined, undefined, undefined, exGratiaAmt, undefined, pliAmt);
}

  function reverseCalcFromCash(targetCash, minWage, pt, lwf, healthInsAmt, leavesPerYear, prevBasic, exGratiaAmt, pliAmt) {
  var lo = minWage, hi = targetCash * 3, mid, result, iterations = 0;
  while (lo < hi - 1 && iterations < 100) {
    mid    = Math.round((lo + hi) / 2);
    result = computeCTC(mid, minWage, pfApplicable, pt, lwf, healthInsAmt, null,
      undefined, undefined, undefined, undefined, undefined, leavesPerYear, prevBasic, undefined, undefined, undefined, exGratiaAmt, undefined, pliAmt);
    if (result.cashInHand < targetCash) lo = mid; else hi = mid;
    iterations++;
  }
  var rLo = computeCTC(lo, minWage, pfApplicable, pt, lwf, healthInsAmt, null, undefined, undefined, undefined, undefined, undefined, leavesPerYear, prevBasic, undefined, undefined, undefined, exGratiaAmt, undefined, pliAmt);
  var rHi = computeCTC(hi, minWage, pfApplicable, pt, lwf, healthInsAmt, null, undefined, undefined, undefined, undefined, undefined, leavesPerYear, prevBasic, undefined, undefined, undefined, exGratiaAmt, undefined, pliAmt);
  var chosenGross = (Math.abs(rHi.cashInHand - targetCash) <= Math.abs(rLo.cashInHand - targetCash)) ? hi : lo;
  return computeCTC(chosenGross, minWage, pfApplicable, pt, lwf, healthInsAmt, null,
    undefined, undefined, undefined, undefined, undefined, leavesPerYear, prevBasic, undefined, undefined, undefined, exGratiaAmt, undefined, pliAmt);
}

// ============== INDIVIDUAL CALC HELPERS ==============
function setLeaveMode(mode) {
  leaveMode = mode;
  injectLeaveApplicableToggle();
  const autoBtn     = document.getElementById('leaveAuto');
  const manualBtn   = document.getElementById('leaveManual');
  const manualInput = document.getElementById('leaveManualWrapper');
  const hint        = document.getElementById('leaveHint');
  const badge       = document.getElementById('leaveFormulaBadge');

  if (autoBtn)     autoBtn.classList.toggle('active', mode === 'auto');
  if (manualBtn)   manualBtn.classList.toggle('active', mode === 'manual');
  if (manualInput) manualInput.classList.toggle('hidden', mode !== 'manual');

  if (hint) {
    hint.textContent = mode === 'manual'
      ? 'Formula: Basic ÷ 26 × (Your Leaves) ÷ 12 = Monthly Provision'
      : 'Formula: Basic ÷ 26 × 15 ÷ 12 (15 leaves/year default)';
  }
  if (badge) {
    badge.textContent = mode === 'manual'
      ? 'Basic ÷ 26 × Leaves ÷ 12'
      : 'Basic ÷ 26 × 15 ÷ 12';
  }

  if (mode === 'manual') updateLeaveCalc();
  liveCalc();
}

// ============== LEAVE APPLICABLE TOGGLE ==============
function injectLeaveApplicableToggle() {
  if (document.getElementById('leaveApplicableToggle')) return;

  // Find leave field container
  const leaveAutoBtn = document.getElementById('leaveAuto');
  if (!leaveAutoBtn) return;
  const leaveField = leaveAutoBtn.closest('.special-field') || leaveAutoBtn.closest('.field-group');
  if (!leaveField) return;

  const toggleHTML = `
    <div id="leaveApplicableToggle" style="margin-bottom:10px;">
      <div class="toggle-group" role="radiogroup" aria-label="Leave Encashment Applicable">
        <button class="toggle-btn active" id="leaveAppYes"
          onclick="setLeaveApplicable('Y')" type="button"
          role="radio" aria-checked="true">
          ✓ Leave Applicable
        </button>
        <button class="toggle-btn" id="leaveAppNo"
          onclick="setLeaveApplicable('N')" type="button"
          role="radio" aria-checked="false">
          ✗ No Leave
        </button>
      </div>
      <div class="field-hint" id="leaveApplicableHint" style="margin-top:4px;">
        Leave Encashment = Basic ÷ 26 × Leaves ÷ 12 (added to Final CTC)
      </div>
    </div>
  `;

  // Insert before the existing Auto/Manual toggle
  const existingToggle = leaveField.querySelector('.toggle-group');
  if (existingToggle) {
    existingToggle.insertAdjacentHTML('beforebegin', toggleHTML);
  } else {
    leaveField.insertAdjacentHTML('afterbegin', toggleHTML);
  }
}

function setLeaveApplicable(val) {
  leaveApplicable = val;

  const yesBtn    = document.getElementById('leaveAppYes');
  const noBtn     = document.getElementById('leaveAppNo');
  const hintEl    = document.getElementById('leaveApplicableHint');
  const autoGroup = document.getElementById('leaveAuto')?.closest('.toggle-group');
  const manualWrapper = document.getElementById('leaveManualWrapper');
  const leaveHint = document.getElementById('leaveHint');
  const leaveBadge = document.getElementById('leaveFormulaBadge');

  if (yesBtn) {
    yesBtn.classList.toggle('active', val === 'Y');
    yesBtn.setAttribute('aria-checked', val === 'Y' ? 'true' : 'false');
  }
  if (noBtn) {
    noBtn.classList.toggle('active', val === 'N');
    noBtn.setAttribute('aria-checked', val === 'N' ? 'true' : 'false');
  }

  // Auto/Manual toggle aur manual wrapper hide/show karo
  if (autoGroup) autoGroup.style.display = val === 'Y' ? 'flex' : 'none';
  if (manualWrapper) manualWrapper.classList.toggle('hidden', val === 'N' || leaveMode !== 'manual');
  if (leaveHint) leaveHint.style.display = val === 'Y' ? 'block' : 'none';
  if (leaveBadge) leaveBadge.style.display = val === 'Y' ? 'inline-flex' : 'none';

  if (hintEl) {
    hintEl.textContent = val === 'Y'
      ? 'Leave Encashment = Basic ÷ 26 × Leaves ÷ 12 (added to Final CTC)'
      : 'Leave Encashment disabled — Rs.0 will be added to Final CTC';
    hintEl.style.color = val === 'Y' ? 'var(--text-muted)' : 'var(--danger)';
  }

  liveCalc();
}

function updateLeaveCalc() {
  const gross         = parseFloat(document.getElementById('grossSalary')?.value) || 0;
  const minWage       = parseFloat(document.getElementById('minWage')?.value) || 0;
  const leaveInput    = document.getElementById('leaveCountInput');
  const previewBasic  = document.getElementById('leavePreviewBasic');
  const previewLeaves = document.getElementById('leavePreviewLeaves');
  const previewAmount = document.getElementById('leavePreviewAmount');

  if (!leaveInput) return;

  let leaves = parseInt(leaveInput.value);
  if (isNaN(leaves)) leaves = 15;
  if (leaves < 0) leaves = 0;
  // No upper limit on custom number of leaves per year
  leaveCountManual = leaves;
  leaveInput.value = leaves;

  const basicPct       = pfApplicable === 'Y' ? 0.55 : 0.53;
  const basicFromGross = Math.round(gross * basicPct);
  const basic          = Math.min(Math.max(basicFromGross, minWage), gross);
  const leaveAmount    = basic > 0 ? Math.round((basic / 26) * (leaves / 12)) : 0;

  if (previewBasic)  previewBasic.textContent  = basic > 0 ? Math.round(basic).toLocaleString('en-IN') : '—';
  if (previewLeaves) previewLeaves.textContent = leaves;
  if (previewAmount) previewAmount.textContent = leaveAmount > 0 ? leaveAmount.toLocaleString('en-IN') : '0';

  liveCalc();
}

function updateLeavePlaceholder() {
  const gross   = parseFloat(document.getElementById('grossSalary')?.value) || 0;
  const minWage = parseFloat(document.getElementById('minWage')?.value) || 0;
  const leaveCountInput = document.getElementById('leaveCountInput');
  if (gross > 0 && minWage > 0) {
    const basicPct = pfApplicable === 'Y' ? 0.55 : 0.53;
    const basic    = Math.min(Math.max(Math.round(gross * basicPct), minWage), gross);
    const leaves   = (leaveMode === 'manual' && leaveCountInput) ? (parseInt(leaveCountInput.value) || 15) : 15;
    Math.round((basic / 26) * (leaves / 12)); // autoVal available if needed
  }
}

// ============================================================
//  ✅ REVERSE CALC — block a target that cannot be reached
//  Gross cannot drop below Basic, so a target below the minimum
//  these inputs allow is an error: nothing is calculated and the
//  minimum is shown. Returns true when the target is reachable.
// ============================================================
const REVERSE_TARGET_WARNINGS = ['finalCTCWarning', 'initialCTCWarning', 'cashWarning'];

function hideReverseTargetWarnings() {
  REVERSE_TARGET_WARNINGS.forEach(function(id) { safeToggle(id, true); });
}

function checkReverseTarget(warnId, label, target, achieved, gross, silent) {
  if (achieved > target + 1) {
    const minText = 'Rs.' + achieved.toLocaleString('en-IN');
    const warnAmtEl = document.getElementById(warnId + 'Amt');
    if (warnAmtEl) warnAmtEl.textContent = achieved.toLocaleString('en-IN');
    safeToggle(warnId, false);
    safeToggle('summaryEmpty', false);
    safeToggle('summaryResults', true);
    safeToggle('breakdownEmpty', false);
    safeToggle('breakdownContent', true);
    const exportPreview = document.getElementById('exportPreview');
    if (exportPreview) exportPreview.innerHTML = '<div class="preview-empty">' + label + ' kam se kam ' + minText + ' honi chahiye</div>';
    calcResult = null;
    if (!silent) showToast('❌ ' + label + ' Rs.' + target.toLocaleString('en-IN') + ' is not achievable — minimum ' + label + ' should be ' + minText);
    return false;
  }
  safeToggle(warnId, true);
  if (!silent) showToast('✓ Reverse calc: Gross Rs.' + gross.toLocaleString('en-IN') + ' → ' + label + ' Rs.' + achieved.toLocaleString('en-IN'));
  return true;
}

// ============================================================
//  ✅ LIVE CALC — supports all 4 input modes
// ============================================================
function liveCalc() {
  updateLeavePlaceholder();
  updatePFHint();
  const minWage = parseFloat(document.getElementById('minWage')?.value) || 0;

  // Non-gross modes: reverse calculation
  if (inputMode !== 'gross') {
    hideReverseTargetWarnings(); // calculate() shows it again if the target is still unreachable
    if (minWage > 0) {
      var hasInput = false;
      if (inputMode === 'finalCTC')   hasInput = (parseFloat(document.getElementById('inputFinalCTC')?.value)   || 0) > 0;
      if (inputMode === 'initialCTC') hasInput = (parseFloat(document.getElementById('inputInitialCTC')?.value) || 0) > 0;
      if (inputMode === 'cash')       hasInput = (parseFloat(document.getElementById('inputCash')?.value)       || 0) > 0;
      if (hasInput) calculate(true);
    }
    return;
  }

  // Gross mode
  const gross     = parseFloat(document.getElementById('grossSalary')?.value) || 0;
  const warnEl    = document.getElementById('minWageWarning');
  const warnAmtEl = document.getElementById('minWageWarningAmt');

  if (gross > 0 && minWage > 0 && gross < minWage) {
    if (warnEl)    warnEl.classList.remove('hidden');
    if (warnAmtEl) warnAmtEl.textContent = minWage.toLocaleString('en-IN');
    setText('r_initialCTC', '—');
    safeToggle('summaryEmpty', false);
    safeToggle('summaryResults', true);
    safeToggle('breakdownEmpty', false);
    safeToggle('breakdownContent', true);
    const exportPreview = document.getElementById('exportPreview');
    if (exportPreview) exportPreview.innerHTML = '<div class="preview-empty">Gross salary minimum wages se kam hai</div>';
    calcResult = null;
    return;
  } else {
    if (warnEl) warnEl.classList.add('hidden');
  }

  if (gross > 0 && minWage > 0) calculate(true);
}

// ============================================================
//  ✅ CALCULATE — supports all 4 input modes
// ============================================================
function calculate(silent) {
  const minWage      = parseFloat(document.getElementById('minWage')?.value) || 0;
  const prevBasic    = parseFloat(document.getElementById('previousBasic')?.value) || null;
  const pt           = getPTValue();
  const lwf          = getLWFValue();
  const healthInsAmt = parseFloat(document.getElementById('healthInsurance')?.value) || 0;
  const exGratiaInput = document.getElementById('exGratia')?.value;
  const pliInput       = document.getElementById('pli')?.value;
  const exGratiaAmt  = normalizeOptionalAmount(exGratiaInput);
  const pliAmt       = normalizeOptionalAmount(pliInput);

  if (exGratiaAmt === null || pliAmt === null) {
    if (!silent) showToast('⚠️ Ex-Gratia and PLI must be valid non-negative amounts');
    return;
  }
  exGratiaMonthly = exGratiaAmt;
  pliMonthly = pliAmt;

  if (minWage <= 0) {
    if (!silent) showToast('⚠️ Please enter Minimum Wage');
    return;
  }

  const leavesPerYear = leaveMode === 'manual'
    ? (parseInt(document.getElementById('leaveCountInput')?.value) || 15)
    : 15;

  let leaveOverride = null;
  if (leaveMode === 'manual') {
    const val = parseFloat(document.getElementById('leaveCustom')?.value);
    if (!isNaN(val) && val >= 0) leaveOverride = val;
  }

  let r = null;

  // =================== INPUT MODE SWITCHING ===================
  if (inputMode === 'finalCTC') {
    const targetFinalCTC = parseFloat(document.getElementById('inputFinalCTC')?.value) || 0;
    if (targetFinalCTC <= 0) { if (!silent) showToast('⚠️ Please enter Final CTC'); return; }
    if (targetFinalCTC < minWage) { if (!silent) showToast('⚠️ Final CTC cannot be less than Minimum Wage'); return; }
    r = reverseCalcFromFinalCTC(targetFinalCTC, minWage, pt, lwf, healthInsAmt, leavesPerYear, prevBasic, exGratiaAmt, pliAmt);
    if (!checkReverseTarget('finalCTCWarning', 'Final CTC', targetFinalCTC, r.finalCTC, r.gross, silent)) return;
    const grossEl = document.getElementById('grossSalary');
    if (grossEl) grossEl.value = r.gross;
  }
  else if (inputMode === 'initialCTC') {
    const targetInitialCTC = parseFloat(document.getElementById('inputInitialCTC')?.value) || 0;
    if (targetInitialCTC <= 0) { if (!silent) showToast('⚠️ Please enter Initial CTC'); return; }
    if (targetInitialCTC < minWage) { if (!silent) showToast('⚠️ Initial CTC cannot be less than Minimum Wage'); return; }
    r = reverseCalcFromInitialCTC(targetInitialCTC, minWage, pt, lwf, healthInsAmt, leavesPerYear, prevBasic, exGratiaAmt, pliAmt);
    if (!checkReverseTarget('initialCTCWarning', 'Initial CTC', targetInitialCTC, r.initialCTC, r.gross, silent)) return;
    const grossEl = document.getElementById('grossSalary');
    if (grossEl) grossEl.value = r.gross;
  }
  else if (inputMode === 'cash') {
    const targetCash = parseFloat(document.getElementById('inputCash')?.value) || 0;
    if (targetCash <= 0) { if (!silent) showToast('⚠️ Please enter Cash in Hand'); return; }
    if (targetCash < minWage * 0.5) { if (!silent) showToast('⚠️ Cash in Hand seems too low for this Minimum Wage'); return; }
    r = reverseCalcFromCash(targetCash, minWage, pt, lwf, healthInsAmt, leavesPerYear, prevBasic, exGratiaAmt, pliAmt);
    if (!checkReverseTarget('cashWarning', 'Cash in Hand', targetCash, r.cashInHand, r.gross, silent)) return;
    const grossEl = document.getElementById('grossSalary');
    if (grossEl) grossEl.value = r.gross;
  }
  else {
    // Normal gross mode
    const gross = parseFloat(document.getElementById('grossSalary')?.value) || 0;
    if (gross <= 0 || minWage <= 0) {
      if (!silent) showToast('⚠️ Please enter Gross Salary and Minimum Wage');
      return;
    }
    if (gross < minWage) {
      if (!silent) showToast('⚠️ Gross Salary minimum wages (Rs.' + minWage.toLocaleString('en-IN') + ') se kam hai!');
      return;
    }
    r = computeCTC(gross, minWage, pfApplicable, pt, lwf, healthInsAmt, leaveOverride,
      undefined, undefined, undefined, undefined, undefined, leavesPerYear, prevBasic,
      undefined, undefined, undefined, exGratiaAmt, undefined, pliAmt);
    if (!silent) showToast('✓ CTC Calculated Successfully');
  }
  // =================== END INPUT MODE SWITCHING ===================

  if (!r) return;

  updatePFPreview(r.basic);

  // ✅ Update bonus preview with actual computed values
  const grossVal   = parseFloat(document.getElementById('grossSalary')?.value) || r.gross || 0;
  const minWageVal = parseFloat(document.getElementById('minWage')?.value)     || r.minWage || 0;
  updateBonusPreview(r.basic, minWageVal, grossVal);

  r.lwfMode      = lwfMode;
  r.lwfLabel     = getLWFLabel();
  r.lwfStateName = (function() {
    if (lwfMode === 'manual') return 'Manual';
    const stateEl = document.getElementById('lwfState');
    if (!stateEl || !stateEl.value) return 'Not Selected';
    return getWorkStateName() || LWF_STATES[stateEl.value]?.name || stateEl.value;
  })();

  r.ptMode      = ptMode;
  r.ptLabel     = getPTLabel();
  r.ptStateName = (function() {
    if (ptMode === 'manual') return 'Manual';
    const stateEl = document.getElementById('ptState');
    if (!stateEl || !stateEl.value) return 'Not Selected';
    return getWorkStateName() || PT_STATES[stateEl.value]?.name || stateEl.value;
  })();

  calcResult = normalizeCalculationResult(r);
  r = calcResult;
  renderSummary(r);
  renderBreakdown(r);
  renderExportPreview(r);
}

function fmt(n) { return 'Rs.' + Math.round(n).toLocaleString('en-IN'); }
function pct(part, total) { if (!total) return '0%'; return (part / total * 100).toFixed(1) + '%'; }
function fmtPF(n) { return 'Rs.' + roundCurrency(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function fmtSignedPF(n) { return (n >= 0 ? '+' : '') + fmtPF(n); }

function renderPFSummary(r) {
  const comparison = r.pfComparison || {};
  const employeeIncrease = roundCurrency((comparison.newEmployeePF || 0) - (comparison.oldEmployeePF || 0));
  const employerIncrease = roundCurrency((comparison.newEmployerPF || 0) - (comparison.oldEmployerPF || 0));
  const combinedMovement = roundCurrency(employeeIncrease + employerIncrease);
  const ctcImpact = ctcTreatment === 'additional' ? employerIncrease : 0;
  setText('pfSummaryWage', r.pfApplicable === 'Y' ? fmtPF(comparison.newWages || r.pfWages) : 'N/A');
  setText('pfSummaryEmployee', r.pfApplicable === 'Y' ? fmtPF(r.epfEmployee) : 'N/A');
  setText('pfSummaryEmployer', r.pfApplicable === 'Y' ? fmt(r.epfEmployer) : 'N/A');
  setText('pfSummaryEmployeeIncrease', fmtSignedPF(employeeIncrease) + '/month');
  setText('pfSummaryEmployerIncrease', fmtSignedPF(employerIncrease) + '/month');
  setText('pfSummaryCombined', fmtSignedPF(combinedMovement) + '/month');
  setText('pfSummaryCTCImpact', ctcTreatment === 'additional' ? fmtSignedPF(ctcImpact) + '/month' : 'Rs.0.00/month');
  setText('pfSummaryTakeHome', fmtSignedPF(-employeeIncrease) + '/month');
  const restructureEl = document.getElementById('pfRestructureAmount');
  if (restructureEl) {
    restructureEl.textContent = ctcTreatment === 'restructure'
      ? 'Amount requiring salary restructuring within existing CTC: ' + fmtPF(employerIncrease) + '/month'
      : '';
  }
}

function renderSummary(r) {
  safeToggle('summaryEmpty', true);
  safeToggle('summaryResults', false);
  setText('r_initialCTC', fmt(r.initialCTC));
  setText('annualCTC',    fmt(r.finalCTCAnnual));
  setText('monthlyCTC',   fmt(r.finalCTC));
  setText('r_basic',      fmt(r.basic));
  setText('r_hra',        fmt(r.hra));
  setText('r_conv',       fmt(r.conv));
  setText('r_gross',      fmt(r.gross));
  setText('r_cash',       fmt(r.cashInHand));
  setText('r_bonus',      r.bonus > 0 ? fmt(r.bonus) : 'N/A');
  renderPFSummary(r);
}
function setText(elementId, text) { const el = document.getElementById(elementId); if (el) el.textContent = text; }

function renderBreakdown(r) {
  safeToggle('breakdownEmpty', true);
  safeToggle('breakdownContent', false);

  // Maharashtra: HRA held at the 5% minimum when 50% did not fit in Gross
  const hraLabel = (r.hraMinPct > 0 && r.minHra > 0 && r.hra <= r.minHra)
    ? 'HRA (min ' + Math.round(r.hraMinPct * 100) + '% of Basic - state rule' + (r.grossRaisedForHra ? '; Gross raised to fit' : '') + ')'
    : 'HRA (50% of Basic)';
  const salRows = r.isHighGross
    ? [['Basic', r.basic], [hraLabel, r.hra], ['Defray Expenses (10%)', r.deferAllowance], [r.convLabel + ' (Residual)', r.conv]]
    : [['Basic', r.basic], [hraLabel, r.hra], [r.convLabel, r.conv]];

  let salHtml = '';
  salRows.forEach(function(item) {
    salHtml += '<tr><td>' + item[0] + '</td><td>' + fmt(item[1]) + '</td><td>' + pct(item[1], r.gross) + '</td></tr>';
  });
  setTextContent('salaryTable', salHtml);
  setText('tfoot_gross', fmt(r.gross));

  const pfModeBadge = r.pfApplicable === 'Y'
    ? '<span style="font-size:9px;color:var(--accent3);font-weight:600;background:rgba(104,211,145,0.1);padding:2px 6px;border-radius:4px;margin-left:4px;">' + r.pfModeLabel + '</span>'
    : '';
  const edliNote = r.pfEmployerRate === '12' ? ' (Rs.0 - Employer@12%)' : ' (0.5% of applicable PF wages)';

  // ✅ Bonus label shows base used + percentage used
  const bonusBaseLabelMap = { minwage: 'Min Wage', basic: 'Basic', gross: 'Gross' };
  const bonusBaseLabel    = bonusBaseLabelMap[r.bonusBase] || 'Min Wage';
  const bonusPercentLabel = (r.bonusPercent !== undefined && r.bonusPercent !== null) ? r.bonusPercent : 8.33;
  const bonusApplLabel    = r.bonusApplicable === 'N' ? ' (Disabled)' : '';
  const empRows = [
    ['EPF – Employer @ ' + r.pfEmployerRate + '% of PF Wages ' + pfModeBadge, r.pfEmployerRate + '%', r.epfEmployer],
    ['EDLI – Employer' + edliNote, r.pfEmployerRate === '12' ? 'N/A' : '0.5%', r.edliEmployer],
    ['Bonus (' + bonusPercentLabel + '% of ' + bonusBaseLabel + ', Basic ≤ Rs.21,000)' + bonusApplLabel, bonusPercentLabel + '%', r.bonus],
  ];
  let empHtml = '';
  empRows.forEach(function(item) {
    empHtml += '<tr><td>' + item[0] + '</td><td style="color:var(--text-dim)">' + item[1] + '</td><td>' + (item[2] > 0 ? fmt(item[2]) : '<span style="color:var(--text-muted)">—</span>') + '</td></tr>';
  });
  setTextContent('employerTable', empHtml);
  setText('tfoot_initialCTC', fmt(r.initialCTC));

  const dedRows = [
    ['EPF – Employee @ 12% + Vol% of PF Wages ' + pfModeBadge, r.pfModeLabel, r.epfEmployee, r.pfApplicable === 'Y'],
    ['ESI – Employee @ 0.75% (basic ≤ Rs.21,000)', '0.75%', r.esiEmployee, r.basic <= 21000],
    ['PT – ' + (r.ptStateName||'N/A') + ' (' + (r.ptMode === 'manual' ? 'Manual' : 'Auto') + ')', 'State', r.ptDeduction, r.ptDeduction > 0],
    ['LWF – ' + (r.lwfStateName||'N/A') + ' (' + (r.lwfMode === 'manual' ? 'Manual' : 'Auto') + ')', 'State', r.lwfEmployee, r.lwfEmployee > 0],
  ];
  let dedHtml = '';
  dedRows.forEach(function(item) {
    const dispVal = item[3] && item[2] > 0
      ? '<span style="color:var(--danger)">' + fmt(item[2]) + '</span>'
      : '<span style="color:var(--text-muted)">—</span>';
    const displayAmount = item[0].indexOf('EPF – Employee') >= 0 && item[3] ? fmtPF(item[2]) : fmt(item[2]);
    const preciseDispVal = item[3] && item[2] > 0
      ? '<span style="color:var(--danger)">' + displayAmount + '</span>'
      : '<span style="color:var(--text-muted)">—</span>';
    dedHtml += '<tr><td>' + item[0] + '</td><td style="color:var(--text-dim);font-size:11px">' + item[1] + '</td><td>' + preciseDispVal + '</td></tr>';
  });
  setTextContent('deductionTable', dedHtml);
  setText('tfoot_cash', fmt(r.cashInHand));

  const empName = (document.getElementById('empName')?.value || '').trim() || 'Employee';

  const userLeavesDisplay = r.leavesPerYear || 15;
  const leaveApplStatus = (typeof leaveApplicable !== 'undefined' && leaveApplicable === 'N');
  const leaveLabel = leaveApplStatus
    ? 'Leave Component <span style="font-size:9px;color:var(--danger);font-weight:600;background:rgba(252,129,129,0.1);padding:2px 6px;border-radius:4px;margin-left:4px;">DISABLED</span>'
    : (r.leaveMode === 'manual'
        ? 'Leave Component <span style="font-size:9px;color:var(--accent2);font-weight:600;background:rgba(159,122,234,0.15);padding:2px 6px;border-radius:4px;margin-left:4px;">' + userLeavesDisplay + ' LEAVES</span>'
        : 'Leave Component <span style="font-size:9px;color:var(--text-muted);font-weight:600;background:rgba(255,255,255,0.05);padding:2px 6px;border-radius:4px;margin-left:4px;">' + userLeavesDisplay + ' LEAVES (Auto)</span>');

  const lwfLabel = r.lwfMode === 'manual'
    ? 'LWF – Employer <span style="font-size:9px;color:var(--accent2);font-weight:600;background:rgba(159,122,234,0.15);padding:2px 6px;border-radius:4px;margin-left:4px;">MANUAL</span>'
    : 'LWF – Employer (' + (r.lwfStateName||'N/A') + ') <span style="font-size:9px;color:var(--accent3);font-weight:600;background:rgba(104,211,145,0.1);padding:2px 6px;border-radius:4px;margin-left:4px;">AUTO</span>';
  const ptLabel = r.ptMode === 'manual'
    ? 'PT – Employee <span style="font-size:9px;color:var(--accent2);font-weight:600;background:rgba(159,122,234,0.15);padding:2px 6px;border-radius:4px;margin-left:4px;">MANUAL</span>'
    : 'PT – ' + (r.ptStateName||'N/A') + ' <span style="font-size:9px;color:var(--accent3);font-weight:600;background:rgba(104,211,145,0.1);padding:2px 6px;border-radius:4px;margin-left:4px;">AUTO</span>';
  const pfModeDisplayLabel = r.pfApplicable === 'Y'
    ? 'PF Mode: <span style="font-size:9px;color:var(--accent3);font-weight:600;background:rgba(104,211,145,0.1);padding:2px 6px;border-radius:4px;">' + r.pfModeLabel + '</span>'
    : 'PF: <span style="font-size:9px;color:var(--text-muted);font-weight:600;background:rgba(255,255,255,0.05);padding:2px 6px;border-radius:4px;">Not Applicable</span>';
  const edliDisplay = r.edliEmployer > 0 ? fmt(r.edliEmployer) : 'Rs.0 (N/A)';

  // ✅ Bonus display label
  const bonusDisplayLabel = r.bonusApplicable === 'N'
    ? 'Bonus: <span style="font-size:9px;color:var(--text-muted);font-weight:600;background:rgba(255,255,255,0.05);padding:2px 6px;border-radius:4px;">Disabled</span>'
    : 'Bonus (' + bonusPercentLabel + '% of ' + bonusBaseLabel + ') <span style="font-size:9px;color:var(--accent4);font-weight:600;background:rgba(246,173,85,0.1);padding:2px 6px;border-radius:4px;margin-left:4px;">' + bonusBaseLabel.toUpperCase() + '</span>';

  const finalItemsData = [
    { label: 'Gross Salary',                val: fmt(r.gross),             sub: 'Monthly',                        cls: '' },
    { label: 'Initial CTC',                 val: fmt(r.initialCTC),        sub: 'Gross + Employer Contributions', cls: '' },
    { label: 'ESI – Employer',              val: r.esiEmployer > 0 ? fmt(r.esiEmployer) : 'N/A', sub: '3.25% of Gross (if ≤ Rs.21k)', cls: '' },
    { label: 'Health Insurance (Monthly)',  val: fmt(r.healthInsurance),   sub: 'Employer contribution (manual)', cls: 'purple' },
    { label: leaveLabel,                    val: fmt(r.leaveComponent),    sub: r.leaveMode === 'manual' ? 'Manual (Auto: ' + fmt(r.leaveAuto) + ')' : 'Basic/26 x ' + userLeavesDisplay + 'Lvs / 12', cls: '' },
    { label: lwfLabel,                      val: r.lwfEmployer > 0 ? fmt(r.lwfEmployer) : 'Rs.0 (N/A)', sub: r.lwfMode === 'auto' ? (r.lwfStateName||'N/A') + ' – State-wise auto (Employee: ' + (r.lwf > 0 ? fmt(r.lwf) : 'Rs.0') + ')' : 'Manual override', cls: '' },
    { label: ptLabel,                       val: r.ptDeduction > 0 ? fmt(r.ptDeduction) : 'Rs.0 (N/A)', sub: r.ptMode === 'auto' ? (r.ptStateName||'N/A') + ' – State-wise auto' : 'Manual override', cls: '' },
    { label: 'Final CTC (Monthly)',         val: fmt(r.finalCTC),          sub: empName, cls: 'highlight' },
    { label: 'Final CTC (Annual)',          val: fmt(r.finalCTCAnnual),    sub: empName, cls: 'highlight' },
    { label: 'Cash in Hand',               val: fmt(r.cashInHand),        sub: 'After all deductions', cls: 'green' },
    { label: pfModeDisplayLabel,           val: r.pfApplicable === 'Y' ? fmt(r.epfEmployee) : 'Rs.0',
      sub: r.pfApplicable === 'Y' ? 'Employee: 12%+Vol% | Employer: ' + r.pfEmployerRate + '% | EDLI: ' + edliDisplay + ' | PF Wages: Rs.' + Math.round(r.pfWages).toLocaleString('en-IN') : 'No PF applicable', cls: 'purple' },
    { label: 'Gratuity (4.81% of Basic)' + (gratuityApplicable === 'N' ? ' <span style="font-size:9px;color:var(--danger);font-weight:600;background:rgba(252,129,129,0.1);padding:2px 6px;border-radius:4px;margin-left:4px;">DISABLED</span>' : ' <span style="font-size:9px;color:var(--accent3);font-weight:600;background:rgba(104,211,145,0.1);padding:2px 6px;border-radius:4px;margin-left:4px;">4.81% of Basic</span>'),
  val: fmt(r.gratuityComponent || 0),
  sub: gratuityApplicable === 'Y' ? '4.81% × Rs.' + Math.round(r.basic).toLocaleString('en-IN') + ' = Rs.' + (r.gratuityComponent || 0).toLocaleString('en-IN') : 'Gratuity disabled',
  cls: 'green' },
    { label: bonusDisplayLabel,            val: r.bonus > 0 ? fmt(r.bonus) : 'Rs.0', sub: r.bonus > 0 ? bonusPercentLabel + '% × Rs.' + Math.round(r.bonusBase === 'basic' ? r.basic : r.bonusBase === 'gross' ? r.gross : r.minWage).toLocaleString('en-IN') + ' (' + bonusBaseLabel + ')' : (r.bonusApplicable === 'N' ? 'Disabled' : 'Not eligible (Basic > Rs.21,000)'), cls: 'amber' },
    { label: 'Ex-Gratia (Monthly)',        val: fmt(r.exGratiaMonthly), sub: 'Annual: ' + fmt(r.exGratiaAnnual), cls: 'purple' },
    { label: 'PLI (Monthly)',              val: fmt(r.pliMonthly),      sub: 'Annual: ' + fmt(r.pliAnnual), cls: 'amber' },
  ];

  if (r.isHighGross) {
    finalItemsData.splice(1, 0, {
      label: 'Defray Expenses (10%)',
      val: fmt(r.deferAllowance),
      sub: 'Gross > Rs.1,00,000 | Conveyance (Residual): ' + fmt(r.conv),
      cls: 'purple'
    });
  }

  let fiHtml = '';
  finalItemsData.forEach(function(item) {
    fiHtml += '<div class="final-item ' + item.cls + '"><div class="fi-label">' + item.label + '</div><div class="fi-val">' + item.val + '</div><div class="fi-sub">' + item.sub + '</div></div>';
  });
  setTextContent('finalItems', fiHtml);
}
function setTextContent(elementId, html) { const el = document.getElementById(elementId); if (el) el.innerHTML = html; }

// Component rows shared by the PDF, CSV, clipboard and on-screen export preview.
// Optional components are listed only when they carry a value; EPF and Bonus always
// appear (Rs.0 when not applicable). Each row: { label, monthly, annual, highlight, decimals }
// where annual === null means the component is state/month based and has no annual figure.
function buildExportSections(r) {
  const bonusBaseLabelMap = { minwage: 'Min Wage', basic: 'Basic', gross: 'Gross' };
  const bonusBaseLabel    = bonusBaseLabelMap[r.bonusBase] || 'Min Wage';
  const bonusPercentLabel = (r.bonusPercent !== undefined && r.bonusPercent !== null) ? r.bonusPercent : 8.33;
  function stateSuffix(name) {
    return name && name !== 'Manual' && name !== 'Not Selected' && name !== 'N/A' ? ' (' + name + ')' : '';
  }
  function row(label, monthly, annual, extra) {
    return Object.assign({ label: label, monthly: monthly || 0, annual: annual, highlight: false, decimals: false }, extra || {});
  }
  function yearly(n) { return (n || 0) * 12; }

  const salary = [row('Basic Salary', r.basic, yearly(r.basic)), row('HRA', r.hra, yearly(r.hra))];
  if (r.isHighGross) {
    salary.push(row('Defray Expenses (10%)', r.deferAllowance, yearly(r.deferAllowance)));
    salary.push(row((r.convLabel || 'Conveyance') + ' (Residual)', r.conv, yearly(r.conv)));
  } else {
    salary.push(row(r.convLabel || 'Conveyance', r.conv, yearly(r.conv)));
  }
  salary.push(row('Gross Salary', r.gross, yearly(r.gross), { highlight: true }));

  const pfOn           = r.pfApplicable === 'Y';
  const epfEmployerAmt = pfOn ? (r.epfEmployer || 0) : 0;
  const epfEmployeeAmt = pfOn ? (r.epfEmployee || 0) : 0;
  const bonusAmt       = r.bonusApplicable === 'N' ? 0 : (r.bonus || 0);

  const employer = [row('EPF – Employer' + (pfOn ? ' (' + r.pfEmployerRate + '%)' : ''), epfEmployerAmt, yearly(epfEmployerAmt))];
  if (r.edliEmployer > 0) employer.push(row('EDLI – Employer', r.edliEmployer, yearly(r.edliEmployer)));
  employer.push(row('Bonus ' + bonusPercentLabel + '% of ' + bonusBaseLabel, bonusAmt, yearly(bonusAmt)));
  if (r.esiEmployer > 0) employer.push(row('ESI – Employer (3.25%)', r.esiEmployer, yearly(r.esiEmployer)));
  employer.push(row('Initial CTC', r.initialCTC, yearly(r.initialCTC), { highlight: true }));
  if (r.healthInsurance > 0)   employer.push(row('Health Insurance', r.healthInsurance, yearly(r.healthInsurance)));
  if (r.leaveComponent > 0)    employer.push(row('Leave Encashment (' + (r.leavesPerYear || 15) + ' leaves/yr)', r.leaveComponent, yearly(r.leaveComponent)));
  if (r.gratuityComponent > 0) employer.push(row('Gratuity (4.81% of Basic)', r.gratuityComponent, yearly(r.gratuityComponent)));
  if (r.exGratiaMonthly > 0 || r.exGratiaAnnual > 0) employer.push(row('Ex-Gratia', r.exGratiaMonthly, r.exGratiaAnnual || 0));
  if (r.pliMonthly > 0 || r.pliAnnual > 0)           employer.push(row('PLI', r.pliMonthly, r.pliAnnual || 0));
  if (r.lwfEmployer > 0) employer.push(row('LWF – Employer' + stateSuffix(r.lwfStateName), r.lwfEmployer, null));

  const deductions = [row('EPF – Employee' + (pfOn ? ' (12%)' : ''), epfEmployeeAmt, yearly(epfEmployeeAmt), { decimals: true })];
  if (r.esiEmployee > 0) deductions.push(row('ESI – Employee (0.75%)', r.esiEmployee, yearly(r.esiEmployee)));
  if (r.ptDeduction > 0) deductions.push(row('Professional Tax' + stateSuffix(r.ptStateName), r.ptDeduction, null));
  if (r.lwf > 0)         deductions.push(row('LWF – Employee' + stateSuffix(r.lwfStateName), r.lwf, null));

  const summary = [
    row('Final CTC', r.finalCTC, r.finalCTCAnnual, { highlight: true }),
    row('Net Cash in Hand', r.cashInHand, yearly(r.cashInHand), { highlight: true }),
  ];

  return [
    { title: 'SALARY STRUCTURE',       rows: salary },
    { title: 'EMPLOYER CONTRIBUTIONS', rows: employer },
    { title: 'EMPLOYEE DEDUCTIONS',    rows: deductions },
    { title: 'FINAL SUMMARY',          rows: summary },
  ].filter(function(section) { return section.rows.length > 0; });
}

function renderExportPreview(r) {
  const rows = [];
  buildExportSections(r).forEach(function(section) {
    rows.push(['header', section.title]);
    section.rows.forEach(function(item) { rows.push(['row', item]); });
  });

  let html = '<table class="preview-table">';
  html += '<tr class="section-head"><td colspan="3" style="text-align:left;padding-bottom:4px;">CTC BREAKDOWN — MONTHLY &amp; ANNUAL</td></tr>';
  html += '<tr style="border-bottom:1px solid rgba(255,255,255,0.1)">'
        + '<td style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--text-dim);padding-bottom:6px;">Component</td>'
        + '<td style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--text-dim);padding-bottom:6px;text-align:right;">Monthly</td>'
        + '<td style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--text-dim);padding-bottom:6px;text-align:right;">Annual (×12)</td>'
        + '</tr>';
 
  rows.forEach(function(entry) {
    if (entry[0] === 'header') {
      html += '<tr class="section-head"><td colspan="3">' + entry[1] + '</td></tr>';
      return;
    }

    const item   = entry[1];
    const format = item.decimals ? fmtPF : fmt;
    const monthlyCell = format(item.monthly);
    const annualCell  = item.annual === null
      ? '<span style="color:var(--text-muted);">—</span>'
      : '<span style="color:var(--accent3);">' + format(item.annual) + '</span>';

    const rowStyle = item.highlight ? ' style="background:rgba(99,179,237,0.04);"' : '';

    html += '<tr' + rowStyle + '>'
          + '<td>' + item.label + '</td>'
          + '<td style="text-align:right;">' + monthlyCell + '</td>'
          + '<td style="text-align:right;">' + annualCell + '</td>'
          + '</tr>';
  });
 
  html += '</table>';
  setTextContent('exportPreview', html);
}

function switchTab(tab) {
  document.querySelectorAll('.tab-panel')?.forEach(function(p) { p.classList.remove('active'); });
  document.querySelectorAll('.nav-item')?.forEach(function(b) { b.classList.remove('active'); });
  const tabPanel = document.getElementById('tab-' + tab);
  const navBtn   = document.querySelector('[data-tab="' + tab + '"]');
  if (tabPanel) tabPanel.classList.add('active');
  if (navBtn)   navBtn.classList.add('active');
}

function resetAll() {
  ['empName', 'empFatherName', 'empDesignation', 'empDepartment', 'empDOB', 'empDOJ', 'empLocation', 'grossSalary', 'minWage', 'previousBasic', 'healthInsurance', 'exGratia', 'pli'].forEach(function(id) {
    const el = document.getElementById(id);
    if (el) el.value = (id === 'healthInsurance' || id === 'exGratia' || id === 'pli') ? '0' : '';
  });

  const warnEl = document.getElementById('minWageWarning');
  if (warnEl) warnEl.classList.add('hidden');

  lwfMode = 'auto'; setLWFMode('auto');
  const lwfStateEl  = document.getElementById('lwfState');  if (lwfStateEl)  lwfStateEl.value  = '';
  const lwfResultEl = document.getElementById('lwfAutoValue'); if (lwfResultEl) lwfResultEl.textContent = 'Select Work State above';
  const lwfHintEl   = document.getElementById('lwfAutoHint');  if (lwfHintEl)   lwfHintEl.textContent   = 'Select state and month to auto-calculate LWF';
  const lwfAmountEl = document.getElementById('lwfAmount');    if (lwfAmountEl) lwfAmountEl.value = '0';
  const monthEl     = document.getElementById('lwfMonth');     if (monthEl)     monthEl.value = new Date().getMonth() + 1;

  ptMode = 'auto'; setPTMode('auto');
  const ptStateEl  = document.getElementById('ptState');    if (ptStateEl)  ptStateEl.value  = '';
  const ptResultEl = document.getElementById('ptAutoValue'); if (ptResultEl) ptResultEl.textContent = 'Select Work State above';
  const ptHintEl   = document.getElementById('ptAutoHint');  if (ptHintEl)   ptHintEl.textContent   = 'Select state, month & gender to auto-calculate Professional Tax';
  const ptAmountEl = document.getElementById('ptAmount');    if (ptAmountEl) ptAmountEl.value = '0';
  const ptMonthEl  = document.getElementById('ptMonth');     if (ptMonthEl)  ptMonthEl.value = new Date().getMonth() + 1;
  const workStateEl = document.getElementById('workState');  if (workStateEl) workStateEl.value = '';
  const workMonthEl = document.getElementById('workMonth');  if (workMonthEl) workMonthEl.value = new Date().getMonth() + 1;
  updateWorkStateHint();

  leaveMode = 'auto'; setLeaveMode('auto');
  leaveApplicable = 'Y';
  setLeaveApplicable('Y');
  const leaveCountInput = document.getElementById('leaveCountInput'); if (leaveCountInput) leaveCountInput.value = '15';
  leaveCountManual = 15;

  pfApplicable   = 'Y';
  pfBaseMode     = 'standard';
  pfAddVoluntary = false;
  pfEmployerRate = '12.5';
  ctcTreatment   = 'additional';
  setPFApplicable('Y');
  setCTCTreatment('additional');
  _syncPFUI();
  const pfVolEl  = document.getElementById('pfVoluntaryPct');   if (pfVolEl)  pfVolEl.value  = '';
  const pfSpecEl = document.getElementById('pfSpecificAmtVal'); if (pfSpecEl) pfSpecEl.value = '';
  const pfPreview = document.getElementById('pfLivePreview');   if (pfPreview) pfPreview.style.display = 'none';

  // ✅ Reset bonus
  bonusApplicable = 'Y';
  bonusBase       = 'minwage';
  bonusPercentMode = 'default';
  bonusCustomPercent = 8.33;
  setBonusApplicable('Y');
  setBonusBase('minwage');
  setBonusPercentMode('default');
  const bonusCustomInput = document.getElementById('bonusCustomPercentInput'); if (bonusCustomInput) bonusCustomInput.value = '8.33';
  updateBonusPreview();


  gratuityApplicable = 'Y';
  setGratuity('Y');

  // ✅ Reset input mode
  inputMode = 'gross';
  setInputMode('gross');
  var el;
  el = document.getElementById('inputFinalCTC');   if (el) el.value = '';
  el = document.getElementById('inputInitialCTC'); if (el) el.value = '';
  el = document.getElementById('inputCash');       if (el) el.value = '';

  setText('r_initialCTC', '—');
  safeToggle('summaryEmpty', false);
  safeToggle('summaryResults', true);
  safeToggle('breakdownEmpty', false);
  safeToggle('breakdownContent', true);

  const exportPreview = document.getElementById('exportPreview');
  if (exportPreview) exportPreview.innerHTML = '<div class="preview-empty">Calculate first to see export preview</div>';
  calcResult = null;
  showToast('↺ Calculator Reset');
}

// ============== EXPORT FUNCTIONS ==============
function exportPDF() {
  if (!calcResult) { showToast('Please calculate first'); return; }
  const r       = calcResult;
  const empName = (document.getElementById('empName')?.value || '').trim() || 'Employee';
  const empFatherName  = (document.getElementById('empFatherName')?.value || '').trim() || '-';
  const empDesignation = (document.getElementById('empDesignation')?.value || '').trim() || '-';
  const empDepartment  = (document.getElementById('empDepartment')?.value || '').trim() || '-';
  const empDOBRaw = document.getElementById('empDOB')?.value || '';
  const empDOJRaw = document.getElementById('empDOJ')?.value || '';
  function fmtDate(d) {
    if (!d) return '-';
    const dt = new Date(d + 'T00:00:00');
    if (isNaN(dt.getTime())) return d;
    return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  }
  const empDOB = fmtDate(empDOBRaw);
  const empDOJ = fmtDate(empDOJRaw);
  const empLocation = (document.getElementById('empLocation')?.value || '').trim() || '-';
  const now     = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'long', year: 'numeric' });

  const { jsPDF } = window.jspdf;
  const doc = new jsPDF('p', 'mm', 'a4');
  const PW = 210, PH = 297, M = 12, CW = PW - (M * 2), HH = 25, FH = 15;
  let Y = HH + 10;

  function fmtP(n) { return 'Rs.' + Math.round(n).toLocaleString('en-IN'); }
 
  function needPage(need) {
    if (Y + need > PH - FH - 10) { doc.addPage(); Y = 18; addMiniHeader(); return true; }
    return false;
  }
 
  function addMainHeader() {
    doc.setFillColor(28, 58, 108); doc.rect(0, 0, PW, HH, 'F');
    doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(14);
    doc.text('CTC ANNEXURE', PW/2, 14, {align:'center'});
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8);
  }
 
  function addMiniHeader() {
    doc.setFillColor(28, 58, 108); doc.rect(0, 0, PW, 10, 'F');
    doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(8);
    doc.text('CTC Report - ' + empName.substring(0,20), PW/2, 6.5, {align:'center'});
    Y = 15;
  }
 
  function addFooter(pn, tp) {
    const fy = PH - 10;
    doc.setDrawColor(200, 200, 200); doc.line(M, fy, PW-M, fy);
    doc.setTextColor(120, 120, 120); doc.setFont('helvetica', 'normal'); doc.setFontSize(7);
    doc.text('Generated: ' + now, M, fy + 4);
    doc.text('Page ' + pn + ' of ' + tp, PW-M, fy + 4, {align:'right'});
  }
 
  function addInfo() {
    needPage(52);
    doc.setFillColor(248, 250, 255);
    doc.setDrawColor(200, 210, 230); 
    doc.setLineWidth(0.3);
    const idBoxH = 52;  // ✅ Increased height to accommodate all fields
    doc.rect(M, Y - 2, CW, idBoxH, 'FD');

    doc.setTextColor(35, 35, 35); 
    doc.setFontSize(8);
    
    // ✅ Single column layout for better alignment
    const labelX = M + 5;
    const valueX = M + 55;  // ✅ Fixed position for values
    const labelWidth = 45;   // ✅ Width for labels
    
    const employeeDetails = [
      ['Employee Name:',    empName],
      ['Father Name:',      empFatherName],
      ['Designation:',      empDesignation],
      ['Department:',       empDepartment],
      ['Date of Birth:',    empDOB],
      ['Date of Joining:',  empDOJ],
      ['Location/Branch:',  empLocation],
    ];

    employeeDetails.forEach(function(it, i) {
      const rowY = Y + 5 + (i * 6);
      
      // Label (Bold, Blue)
      doc.setFont('helvetica', 'bold'); 
      doc.setTextColor(28, 58, 108);
      doc.text(it[0], labelX, rowY);
      
      // Value (Normal, Black)
      doc.setFont('helvetica', 'normal'); 
      doc.setTextColor(35, 35, 35);
      const val = String(it[1]).length > 40 ? String(it[1]).substring(0,38)+'…' : String(it[1]);
      doc.text(val, valueX, rowY);
    });

    Y += idBoxH + 6;
}
 
  function addTitle(txt) {
    needPage(20);
    doc.setFillColor(240, 240, 240); doc.rect(M, Y-2, CW, 8, 'F');
    doc.setDrawColor(28, 58, 108); doc.setLineWidth(0.3);
    doc.line(M, Y-2, M+CW, Y-2); doc.line(M, Y+6, M+CW, Y+6);
    doc.setTextColor(28, 58, 108); doc.setFont('helvetica', 'bold'); doc.setFontSize(10);
    doc.text(txt, M+5, Y+3);
    Y += 16;
  }
 
  // 3-column table: Component | Monthly | Annual
  function addTable3Col(headers, rows) {
    const W1 = CW * 0.50, W2 = CW * 0.25, W3 = CW - W1 - W2, RH = 7;
    // FIX: Only check space for header row — each data row does its own needPage check
    needPage(RH + 8);
    doc.setFontSize(8);
 
    // Header row
    doc.setFillColor(28, 58, 108); doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold');
    doc.rect(M, Y, W1, RH, 'F'); doc.rect(M+W1, Y, W2, RH, 'F'); doc.rect(M+W1+W2, Y, W3, RH, 'F');
    doc.text(headers[0], M+3, Y+4.5);
    doc.text(headers[1], M+W1+W2-2, Y+4.5, {align:'right'});
    doc.text(headers[2], M+W1+W2+W3-2, Y+4.5, {align:'right'});
    doc.setDrawColor(28, 58, 108); doc.setLineWidth(0.4);
    doc.rect(M, Y, CW, RH, 'S');
    Y += RH;
 
    doc.setTextColor(35, 35, 35); doc.setFont('helvetica', 'normal');
    // Track alternating row index only for non-section-header rows
    let dataRowIndex = 0;
 
    rows.forEach(function(row, ri) {
      const isSectionHeader = row[3] === true;
      const isHighlight     = row[4] === true;
 
      if (isSectionHeader) {
        // Count how many rows follow until next section header (for keep-together)
        let followRows = 0;
        for (var k = ri + 1; k < rows.length && rows[k][3] !== true; k++) followRows++;
        // Keep section header + at least 2 following rows together (avoid orphan)
        const keepTogether = Math.min(followRows, 2);
        needPage(RH * (1 + keepTogether) + 4);
 
        doc.setFillColor(230, 237, 250); doc.rect(M, Y, CW, RH, 'F');
        doc.setFont('helvetica', 'bold'); doc.setTextColor(28, 58, 108);
        doc.text(String(row[0]), M+3, Y+4.5);
        doc.setDrawColor(180, 180, 180); doc.setLineWidth(0.2);
        doc.rect(M, Y, CW, RH, 'S');
        doc.setFont('helvetica', 'normal'); doc.setTextColor(35, 35, 35);
        Y += RH;
        dataRowIndex = 0; // reset alternating for each section
        return;
      }
 
      // Per-row page check
      needPage(RH + 5);
 
      // Always draw background — ensures visibility after page break
      if (isHighlight) {
        doc.setFillColor(220, 235, 255);
      } else if (dataRowIndex % 2 === 0) {
        doc.setFillColor(250, 250, 250);
      } else {
        doc.setFillColor(255, 255, 255);
      }
      doc.rect(M, Y, CW, RH, 'F');
 
      if (isHighlight) { doc.setFont('helvetica', 'bold'); }
 
      doc.setDrawColor(180, 180, 180); doc.setLineWidth(0.2);
      doc.rect(M, Y, W1, RH, 'S'); doc.rect(M+W1, Y, W2, RH, 'S'); doc.rect(M+W1+W2, Y, W3, RH, 'S');
 
      let label = String(row[0]); if (label.length > 42) label = label.substring(0, 39) + '...';
      doc.setTextColor(35, 35, 35);
      doc.text(label, M+3, Y+4.5);
 
      // Monthly
      const monthlyVal = row[1];
      if (monthlyVal !== null && monthlyVal !== undefined && monthlyVal !== '—') {
        doc.setTextColor(isHighlight ? 28 : 35, isHighlight ? 58 : 35, isHighlight ? 108 : 35);
        doc.text(String(monthlyVal), M+W1+W2-2, Y+4.5, {align:'right'});
      } else {
        doc.setTextColor(180,180,180); doc.text('—', M+W1+W2-2, Y+4.5, {align:'right'});
      }
      doc.setTextColor(35,35,35);
 
      // Annual
      const annualVal = row[2];
      if (annualVal && annualVal !== '—') {
        doc.setTextColor(0, 120, 60);
        doc.text(String(annualVal), M+W1+W2+W3-2, Y+4.5, {align:'right'});
        doc.setTextColor(35, 35, 35);
      } else {
        doc.setTextColor(180,180,180); doc.text('—', M+W1+W2+W3-2, Y+4.5, {align:'right'}); doc.setTextColor(35,35,35);
      }
 
      if (isHighlight) { doc.setFont('helvetica', 'normal'); }
      dataRowIndex++;
      Y += RH;
    });
    // Bottom border on last row
    doc.setDrawColor(28, 58, 108); doc.setLineWidth(0.4);
    doc.rect(M, Y - RH, CW, RH, 'S');
    Y += 8;
  }

  // ✅ Disclaimer block at end of report
  function addDisclaimer() {
    needPage(30);
    doc.setFillColor(255, 250, 235);
    doc.setDrawColor(230, 200, 140); doc.setLineWidth(0.3);
    const lines = [
  '1. TDS will be deducted as per the provisions of the Income Tax Act, based on the employee\'s tax regime, declarations, and applicable tax rules.',
  '2. Variable pay, incentives, bonuses, and other performance-linked components are subject to eligibility and company policy.',
  '3. PF exemption is subject to verification that you are previously covered under PF or Not. If found covered than the Liability of PF is on Employees end.'
];
    const wrapped = [];
    lines.forEach(function(line) {
      const split = doc.splitTextToSize(line, CW - 10);
      wrapped.push(...split);
    });
    const boxH = 10 + (wrapped.length * 5);
    needPage(boxH + 6);
    doc.rect(M, Y, CW, boxH, 'FD');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5); doc.setTextColor(150, 100, 0);
    doc.text('DISCLAIMER', M + 5, Y + 7);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(90, 70, 20);
    let ly = Y + 13;
    wrapped.forEach(function(l) {
      doc.text(l, M + 5, ly);
      ly += 5;
    });
    Y += boxH + 8;
  }
 
  // Rows for the combined table: [label, monthly, annual, isSectionHeader, isHighlight].
  const allRows = [];
  buildExportSections(r).forEach(function(section) {
    allRows.push([section.title, null, null, true, false]);
    section.rows.forEach(function(item) {
      const format = item.decimals ? fmtPF : fmtP;
      allRows.push([item.label, format(item.monthly), item.annual === null ? '—' : format(item.annual), false, item.highlight]);
    });
  });

  addMainHeader();
  addInfo();
  addTitle('COMPLETE CTC BREAKDOWN — MONTHLY & ANNUAL');
  addTable3Col(['Component', 'Monthly', 'Annual (×12)'], allRows);
  addDisclaimer();
 
  const tp = doc.internal.getNumberOfPages();
  for (let p = 1; p <= tp; p++) { doc.setPage(p); addFooter(p, tp); }
 
  const safe = empName.replace(/[^a-z0-9]/gi, '_').toLowerCase().substring(0, 22);
  doc.save('CTC_Report_' + safe + '_' + new Date().toISOString().slice(0,10) + '.pdf');
  showToast('PDF downloaded successfully');
}


function exportCSV() {
  if (!calcResult) { showToast('⚠️ Please calculate first'); return; }
  const r       = calcResult;
  const empName = (document.getElementById('empName')?.value || '').trim() || 'Employee';
  const empFatherName  = (document.getElementById('empFatherName')?.value || '').trim() || '-';
  const empDesignation = (document.getElementById('empDesignation')?.value || '').trim() || '-';
  const empDepartment  = (document.getElementById('empDepartment')?.value || '').trim() || '-';
  const empDOB = document.getElementById('empDOB')?.value || '-';
  const empDOJ = document.getElementById('empDOJ')?.value || '-';
  const empLocation = (document.getElementById('empLocation')?.value || '').trim() || '-';
  const now     = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'long', year: 'numeric' });
  const bonusBaseLabelMap = { minwage: 'Min Wage', basic: 'Basic', gross: 'Gross' };
  const bonusBaseLabel    = bonusBaseLabelMap[r.bonusBase] || 'Min Wage';
  const bonusPercentLabel = (r.bonusPercent !== undefined && r.bonusPercent !== null) ? r.bonusPercent : 8.33;
  const pfOn = r.pfApplicable === 'Y';
  function stateOrDash(name) { return name && name !== 'Not Selected' && name !== 'N/A' ? name : '-'; }

  function cell(v) { return '"' + String(v !== null && v !== undefined ? v : '').replace(/"/g, '""') + '"'; }
  function amt(n, decimals) { return decimals ? roundCurrency(n || 0).toFixed(2) : Math.round(n || 0); }

  const rows = [
    ['CTC SALARY REPORT — MONTHLY & ANNUAL', '', ''],
    ['Employee Name', empName, ''],
    ['Father Name', empFatherName, ''],
    ['Designation', empDesignation, ''],
    ['Department', empDepartment, ''],
    ['Date of Birth', empDOB, ''],
    ['Date of Joining', empDOJ, ''],
    ['Location/Branch', empLocation, ''],
    ['Date', now, ''],
    ['PF Status', pfOn ? 'Applicable' : 'Not Applicable', ''],
    ['PF Mode', pfOn ? r.pfModeLabel : '-', ''],
    ['Employer PF Rate', pfOn ? r.pfEmployerRate + '%' : '-', ''],
    ['Bonus', r.bonusApplicable === 'N' ? 'Disabled' : 'Applicable (' + bonusPercentLabel + '% of ' + bonusBaseLabel + ')', ''],
    ['Gratuity', gratuityApplicable === 'Y' ? 'Applicable (4.81% of Basic)' : 'Disabled', ''],
    ['State Minimum Wage', amt(r.minWage), ''],
    ['LWF State', stateOrDash(r.lwfStateName), ''],
    ['Professional Tax State', stateOrDash(r.ptStateName), ''],
    ['Leaves per Year', r.leavesPerYear || 15, ''],
    ['', '', ''],
    ['COMPONENT', 'MONTHLY (Rs.)', 'ANNUAL (Rs.)'],
  ];

  buildExportSections(r).forEach(function(section) {
    rows.push(['--- ' + section.title + ' ---', '', '']);
    section.rows.forEach(function(item) {
      rows.push([item.label, amt(item.monthly, item.decimals), item.annual === null ? '—' : amt(item.annual, item.decimals)]);
    });
    rows.push(['', '', '']);
  });

  rows.push(
    ['--- DISCLAIMER ---', '', ''],
    ['1. TDS will be deducted as per the provisions of the Income Tax Act, based on the employee\'s tax regime, declarations, and applicable tax rules.', '', ''],
    ['2. Variable pay, incentives, bonuses, and other performance-linked components are subject to eligibility and company policy.', '', ''],
    ['3. PF exemption is subject to verification that you are previously covered under PF or Not. If found covered than the Liability of PF is on Employees end.', '', ''],
  );
 
  const csv = rows.map(function(row) { return row.map(function(c) { return cell(c); }).join(','); }).join('\n');
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'CTC_Report_' + empName.replace(/\s+/g, '_') + '_' + new Date().toISOString().slice(0, 10) + '.csv';
  document.body.appendChild(link); link.click(); document.body.removeChild(link);
  showToast('✓ CSV Downloaded');
}

function copyToClipboard() {
  if (!calcResult) { showToast('⚠️ Please calculate first'); return; }
  const r       = calcResult;
  const empName = (document.getElementById('empName')?.value || '').trim() || 'Employee';
  const lines = ['CTC Report — ' + empName, 'Component\tMonthly\tAnnual'];
  buildExportSections(r).forEach(function(section) {
    lines.push('', section.title);
    section.rows.forEach(function(item) {
      const format = item.decimals ? function(n) { return roundCurrency(n).toFixed(2); } : Math.round;
      lines.push(item.label + '\t' + format(item.monthly) + '\t' + (item.annual === null ? '—' : format(item.annual)));
    });
  });
  navigator.clipboard.writeText(lines.join('\n'))
    .then(function() { showToast('⎘ Copied to clipboard'); })
    .catch(function() { showToast('⚠️ Copy failed'); });
}

document.addEventListener('keydown', function(e) {
  if (e.key === 'Enter' && !e.target.matches('input[type="password"]')) {
    const mainApp = document.getElementById('mainApp');
    if (mainApp && !mainApp.classList.contains('hidden')) calculate();
  }
});

/* =====================================================
   BULK UPLOAD — FULL INDIVIDUAL-LEVEL PARITY
   ===================================================== */

let bulkRawData     = [];
let bulkCalcResults = [];

function initBulkTab() {
  const dropZone  = document.getElementById('bulkDropZone');
  const fileInput = document.getElementById('bulkFileInput');
  if (!dropZone || !fileInput) return;
  const newDrop  = dropZone.cloneNode(true);
  const newInput = fileInput.cloneNode(true);
  dropZone.parentNode.replaceChild(newDrop, dropZone);
  fileInput.parentNode.replaceChild(newInput, fileInput);
  newDrop.addEventListener('dragover',  function(e) { e.preventDefault(); newDrop.classList.add('drag-over'); });
  newDrop.addEventListener('dragleave', function()  { newDrop.classList.remove('drag-over'); });
  newDrop.addEventListener('drop', function(e) {
    e.preventDefault(); newDrop.classList.remove('drag-over');
    const file = e.dataTransfer.files[0];
    if (file) handleBulkFile(file, newInput);
  });
  newDrop.addEventListener('click', function(e) { if (e.target.tagName !== 'BUTTON') newInput.click(); });
  newInput.addEventListener('change', function(e) { if (e.target.files[0]) handleBulkFile(e.target.files[0], newInput); });
  const browseBtn = newDrop.querySelector('.btn-browse');
  if (browseBtn) browseBtn.addEventListener('click', function(e) { e.stopPropagation(); newInput.click(); });
}

function handleBulkFile(file, fileInputEl) {
  const ext = file.name.split('.').pop().toLowerCase();
  setBulkStatus('info', '⟳ Reading file: ' + file.name + '...');
  if (ext === 'csv') {
    Papa.parse(file, {
      header: true, skipEmptyLines: true,
      complete: function(result) {
        bulkRawData = result.data.filter(function(row) {
          return row && Object.values(row).some(function(v) {
            if (v === null || v === undefined) return false;
            const s = String(v).trim().toLowerCase();
            return s !== '' && s !== 'null' && s !== 'undefined' && s !== 'n/a' && s !== '-';
          });
        });
        onBulkFileReady(file.name, bulkRawData.length);
      },
      error: function(err) { setBulkStatus('error', '⚠️ CSV parse failed: ' + err.message); }
    });
  } else if (['xlsx', 'xls'].includes(ext)) {
    const reader = new FileReader();
    reader.onload = function(e) {
      try {
        const wb  = XLSX.read(new Uint8Array(e.target.result), { type: 'array' });
        const ws  = wb.Sheets[wb.SheetNames[0]];
        let rawJson = XLSX.utils.sheet_to_json(ws, { defval: null, raw: true });
        let processedData = findHeaderAndData(rawJson);
        if (!processedData || processedData.length === 0) {
          const rawData = XLSX.utils.sheet_to_json(ws, { defval: '', header: 1 });
          if (rawData && rawData.length > 1) {
            const headers = rawData[0].map(function(h) { return String(h || '').trim(); }).filter(function(h) { return h; });
            processedData = rawData.slice(1).map(function(row) {
              const obj = {};
              headers.forEach(function(h, i) { const val = row[i]; obj[h] = (val === undefined || val === null || String(val).trim() === '') ? null : val; });
              return obj;
            }).filter(function(row) { return row && Object.keys(row).length > 0; });
          }
        }
        bulkRawData = (processedData || []).filter(function(row) {
          if (!row || typeof row !== 'object') return false;
          return Object.values(row).some(function(v) {
            if (v === null || v === undefined) return false;
            const s = String(v).trim().toLowerCase();
            return s !== '' && s !== 'null' && s !== 'undefined' && s !== 'n/a' && s !== '-' && s !== 'na';
          });
        });
        if (bulkRawData.length > 0) onBulkFileReady(file.name, bulkRawData.length);
        else setBulkStatus('error', '⚠️ No valid data rows found. Check file headers & content.');
      } catch (err) { setBulkStatus('error', '⚠️ Excel read failed: ' + err.message); }
    };
    reader.onerror = function() { setBulkStatus('error', '⚠️ File read error - please try again'); };
    reader.readAsArrayBuffer(file);
  } else {
    setBulkStatus('error', '⚠️ Unsupported format. Please use .csv, .xlsx, or .xls');
  }
}

function onBulkFileReady(fileName, rowCount) {
  const actionRow  = document.getElementById('bulkActionRow');
  const fileNameEl = document.getElementById('bulkFileName');
  const rowCountEl = document.getElementById('bulkRowCount');
  if (actionRow)  actionRow.style.display = 'flex';
  if (fileNameEl) fileNameEl.textContent  = fileName;
  if (rowCountEl) rowCountEl.textContent  = rowCount + ' rows found';
  setBulkStatus('success', '✓ File loaded: "' + fileName + '" — ' + rowCount + ' rows. Click "Calculate All" to process.');
}

function normKey(k) {
  if (!k && k !== 0) return '';
  return k.toString().trim().toLowerCase().replace(/[\s_\-\/\(\)\.\,\'\"]+/g, '').replace(/[^a-z0-9]/g, '');
}

function getBulkField(row, aliases) {
  if (!row || typeof row !== 'object') return null;
  const normalizedRow = {};
  for (const [origKey, origVal] of Object.entries(row)) {
    const nk = normKey(origKey);
    if (nk) normalizedRow[nk] = { originalKey: origKey, value: origVal };
  }
  for (var i = 0; i < aliases.length; i++) {
    const alias = aliases[i];
    const nk = normKey(alias);
    if (!nk) continue;
    if (normalizedRow[nk]) {
      const val = normalizedRow[nk].value;
      if (val === undefined || val === null) continue;
      const s = String(val).trim();
      if (s === '' || ['null','undefined','n/a','-','na','none'].includes(s.toLowerCase())) continue;
      return s;
    }
  }
  for (var i = 0; i < aliases.length; i++) {
    const aliasNorm = normKey(aliases[i]);
    if (!aliasNorm) continue;
    for (const [keyNorm, data] of Object.entries(normalizedRow)) {
      if (keyNorm.includes(aliasNorm) || aliasNorm.includes(keyNorm)) {
        const val = data.value;
        if (val === undefined || val === null) continue;
        const s = String(val).trim();
        if (s === '' || ['null','undefined','n/a','-','na','none'].includes(s.toLowerCase())) continue;
        return s;
      }
    }
  }
  return null;
}

// Exact-name column lookup (no partial matching), so a short header such as
// "State" never picks up "PT State", "LWF State" or "State Min Wage".
function getBulkFieldExact(row, aliases) {
  if (!row || typeof row !== 'object') return null;
  const wanted = aliases.map(normKey).filter(Boolean);
  for (const [origKey, origVal] of Object.entries(row)) {
    if (!wanted.includes(normKey(origKey))) continue;
    if (origVal === undefined || origVal === null) continue;
    const s = String(origVal).trim();
    if (s === '' || ['null','undefined','n/a','-','na','none'].includes(s.toLowerCase())) continue;
    return s;
  }
  return null;
}

function cleanNum(v) {
  if (v === null || v === undefined) return NaN;
  if (String(v).trim().toLowerCase() === 'null') return NaN;
  const s = String(v).replace(/[₹,\s]/g,'').replace(/[^\d.\-]/g,'').trim();
  if (!s || s === '-' || s === '.' || ['null','undefined','n/a','na',''].includes(s.toLowerCase())) return NaN;
  const n = parseFloat(s);
  return isNaN(n) ? NaN : n;
}

function findHeaderAndData(rawRows) {
  if (!rawRows || !Array.isArray(rawRows) || rawRows.length === 0) return [];
  const headerKeywords = ['gross','employee','name','empname','minwage','minimumwage','salary','wage','basic','hra','pf','pt','lwf','health','insurance','leave','encashment','monthly','pay','amount'];
  for (var i = 0; i < Math.min(rawRows.length, 10); i++) {
    const row = rawRows[i];
    if (!row || typeof row !== 'object') continue;
    const allText = [...Object.keys(row).map(function(k) { return String(k || '').toLowerCase(); }), ...Object.values(row).map(function(v) { return String(v || '').toLowerCase(); })].join(' ');
    const keywordCount = headerKeywords.filter(function(kw) { return allText.includes(kw); }).length;
    if (keywordCount >= 3) {
      if (i === 0) return rawRows;
      const headerValues = Object.values(row).map(function(v, idx) { return String(v || '').trim() || 'Column' + (idx + 1); });
      const dataRows = rawRows.slice(i + 1).map(function(dataRow) {
        const vals = Object.values(dataRow);
        const remapped = {};
        headerValues.forEach(function(h, colIdx) {
          if (h) { const val = vals[colIdx]; remapped[h] = (val === undefined || val === null || String(val).trim() === '') ? null : val; }
        });
        return remapped;
      });
      return dataRows.filter(function(r) { return r && Object.keys(r).length > 0; });
    }
  }
  return rawRows;
}

// ============================================================
//  ✅ BULK SEARCH
// ============================================================
function injectBulkSearchBar() {
  const existing = document.getElementById('bulkSearchBar');
  if (existing) existing.remove();
  const noResultsDiv = document.getElementById('bulkNoResults');
  if (noResultsDiv) noResultsDiv.remove();
  const tableScroll = document.querySelector('.bulk-table-scroll');
  if (!tableScroll) return;
  const searchBarHTML = `
    <div class="bulk-search-bar" id="bulkSearchBar">
      <span class="bulk-search-icon">🔍</span>
      <input type="text" class="bulk-search-input" id="bulkSearchInput"
        placeholder="Search employees by name, code, branch, state, PF status, CTC..."
        autocomplete="off" spellcheck="false" />
      <span class="bulk-search-count" id="bulkSearchCount"></span>
      <button class="bulk-search-clear" id="bulkSearchClear" onclick="clearBulkSearch()" title="Clear search">✕ Clear</button>
    </div>
    <div class="bulk-no-results" id="bulkNoResults">
      <span style="font-size:24px;display:block;margin-bottom:8px;">🔎</span>
      No employees match your search. Try different keywords.
    </div>
  `;
  tableScroll.insertAdjacentHTML('beforebegin', searchBarHTML);
  const searchInput = document.getElementById('bulkSearchInput');
  if (searchInput) {
    searchInput.addEventListener('input', function() { filterBulkTable(this.value); });
    setTimeout(function() { searchInput.focus(); }, 100);
  }
  updateBulkSearchCount('', bulkCalcResults.length, bulkCalcResults.length);
}

function filterBulkTable(query) {
  const tbody     = document.getElementById('bulkTableBody');
  const clearBtn  = document.getElementById('bulkSearchClear');
  const noResults = document.getElementById('bulkNoResults');
  if (!tbody) return;
  const q = (query || '').trim().toLowerCase();
  if (clearBtn) clearBtn.style.display = q ? 'inline-block' : 'none';
  const rows       = Array.from(tbody.querySelectorAll('tr'));
  let visibleCount = 0;
  const total      = rows.length;
  if (!q) {
    rows.forEach(function(row) {
      row.classList.remove('bulk-hidden', 'bulk-match');
      const nameCell = row.querySelector('.td-name');
      if (nameCell && nameCell.dataset.originalText) nameCell.textContent = nameCell.dataset.originalText;
    });
    updateBulkSearchCount('', total, total);
    if (noResults) noResults.classList.remove('visible');
    return;
  }
  rows.forEach(function(row) {
    const rowText = row.textContent.toLowerCase();
    const matches = rowText.includes(q);
    if (matches) {
      row.classList.remove('bulk-hidden');
      row.classList.add('bulk-match');
      visibleCount++;
      const nameCell = row.querySelector('.td-name');
      if (nameCell) {
        if (!nameCell.dataset.originalText) nameCell.dataset.originalText = nameCell.textContent;
        const original  = nameCell.dataset.originalText;
        const lowerOrig = original.toLowerCase();
        const idx       = lowerOrig.indexOf(q);
        if (idx >= 0) {
          nameCell.innerHTML = escapeHtml(original.slice(0, idx)) +
            '<span class="bulk-search-highlight">' + escapeHtml(original.slice(idx, idx + q.length)) + '</span>' +
            escapeHtml(original.slice(idx + q.length));
        } else { nameCell.textContent = original; }
      }
    } else {
      row.classList.add('bulk-hidden');
      row.classList.remove('bulk-match');
      const nameCell = row.querySelector('.td-name');
      if (nameCell && nameCell.dataset.originalText) nameCell.textContent = nameCell.dataset.originalText;
    }
  });
  updateBulkSearchCount(q, visibleCount, total);
  if (noResults) noResults.classList.toggle('visible', visibleCount === 0);
}

function updateBulkSearchCount(query, visible, total) {
  const countEl = document.getElementById('bulkSearchCount');
  if (!countEl) return;
  if (!query) countEl.innerHTML = '<span class="match-count">' + total + '</span> employees';
  else countEl.innerHTML = '<span class="match-count">' + visible + '</span> of ' + total + ' match';
}

function clearBulkSearch() {
  const searchInput = document.getElementById('bulkSearchInput');
  if (searchInput) { searchInput.value = ''; searchInput.focus(); }
  filterBulkTable('');
}

// ===================================================================
//  ✅ BULK PROCESS — Bonus configurable per row
// ===================================================================
function processBulkFile() {
  if (!bulkRawData || bulkRawData.length === 0) {
    showToast('⚠️ No file loaded. Please upload first.');
    setBulkStatus('error', '⚠️ No data found in file.');
    return;
  }
  const rows = bulkRawData.filter(function(row) {
    return row && Object.values(row).some(function(v) {
      if (v === null || v === undefined) return false;
      const s = String(v).trim().toLowerCase();
      return s !== '' && s !== 'null' && s !== 'undefined' && s !== 'n/a' && s !== '-';
    });
  });
  if (rows.length === 0) { setBulkStatus('error', '⚠️ No valid data rows. Check file headers.'); return; }

  setBulkStatus('info', '⟳ Processing ' + rows.length + ' employees...');
  const progressWrap = document.getElementById('bulkProgressWrap');
  const progressFill = document.getElementById('bulkProgressFill');
  if (progressWrap) progressWrap.style.display = 'block';
  if (progressFill) progressFill.style.width = '0%';

  bulkCalcResults = [];
  let errors = 0;
  const total        = rows.length;
  const currentMonth = new Date().getMonth() + 1;

  rows.forEach(function(row, i) {
    setTimeout(function() {
      if (progressFill) progressFill.style.width = Math.round(((i + 1) / total) * 100) + '%';
    }, i * 5);

    const rowNum = i + 1;

    const name    = getBulkField(row, ['Employee Name','EmployeeName','Name','Emp Name','EmpName','Employee','EMPLOYEE NAME']) || 'Employee ' + rowNum;
    const empCode = getBulkField(row, ['Employee Code','Emp Code','EmployeeCode','EmpCode','Code','ID','Employee ID','EmpID']) || '';
    const branch  = getBulkField(row, ['Branch','Office','Location','Site','Branch Name','BranchName','Unit','Department']) || '';

    const prevBasicRaw  = getBulkField(row, ['Previous Basic','Prev Basic','PrevBasic','Old Basic','OldBasic','Last Basic','Previous Basic Salary']);
    const previousBasic = isNaN(cleanNum(prevBasicRaw)) ? null : cleanNum(prevBasicRaw);

    const grossRaw = getBulkField(row, ['Gross Salary','Gross','Monthly Gross','GrossSalary','GROSS','Gross Pay','Monthly Gross Salary','Gross_Amt','Total Gross']);
    const gross    = cleanNum(grossRaw);

    const minWageRaw = getBulkField(row, ['Min Wage','Minimum Wage','MinWage','State Min Wage','Min Salary','STATE MIN WAGE','Minimum Monthly Wage','min_wage']);
    const minWage    = cleanNum(minWageRaw);

    if (isNaN(gross) || gross <= 0) {
      bulkCalcResults.push({ name, rowNum, error: '❌ Gross Salary missing. Got: "' + grossRaw + '". Columns: ' + Object.keys(row).join(', ').substring(0,100) });
      errors++; return;
    }
    if (isNaN(minWage) || minWage <= 0) {
      bulkCalcResults.push({ name, rowNum, error: '❌ Min Wage missing. Got: "' + minWageRaw + '".' });
      errors++; return;
    }
    if (gross < minWage) {
      bulkCalcResults.push({ name, rowNum, error: '❌ Gross (Rs.' + Math.round(gross).toLocaleString('en-IN') + ') < Min Wage (Rs.' + Math.round(minWage).toLocaleString('en-IN') + '). Cannot calculate.' });
      errors++; return;
    }

    const pfRaw = getBulkField(row, ['PF','PF Applicable','PF (Y/N)','PF_Applicable','PF Applicability','pf_yn']);
    let pf = (pfRaw && pfRaw.toString().trim().toUpperCase() === 'N') ? 'N' : 'Y';

    const pfBaseModeRaw = getBulkField(row, ['PF Mode','PFMode','pf_mode','PF Type','PFType','PF Base Mode']);
    let bulkPfBase = 'standard';
    if (pfBaseModeRaw) {
      const s = pfBaseModeRaw.toString().trim().toLowerCase();
      if (s.includes('full'))                                  bulkPfBase = 'full_basic';
      else if (s.includes('specific') || s.includes('fixed')) bulkPfBase = 'specific_amt';
      else                                                     bulkPfBase = 'standard';
    }

    const pfVolRaw   = getBulkField(row, ['Voluntary PF','Has Voluntary','pfvoluntary','voluntary_pf','Voluntary Add-on']);
    const bulkHasVol = pfVolRaw ? ['y','yes','true','1'].includes(pfVolRaw.toString().trim().toLowerCase()) : false;
    const pfVolPctRaw = getBulkField(row, ['Voluntary PF %','VPF %','Voluntary PF Pct','vpf_pct','Vol PF Pct','voluntary_pct']);
    const bulkVolPct  = isNaN(cleanNum(pfVolPctRaw)) ? 0 : cleanNum(pfVolPctRaw);

    const pfSpecAmtRaw = getBulkField(row, ['Specific PF Amount','PF Specific Amt','Fixed PF Amount','pf_specific_amt','SpecificPFAmount']);
    const bulkSpecAmt  = isNaN(cleanNum(pfSpecAmtRaw)) ? 0 : cleanNum(pfSpecAmtRaw);

    const pfEmpRateRaw = getBulkField(row, ['Employer PF Rate','PF Employer Rate','Emp PF Rate','pf_employer_rate','employer_pf_rate']);
    const bulkEmpRate  = pfEmpRateRaw && ['12','12.5'].includes(pfEmpRateRaw.toString().trim()) ? pfEmpRateRaw.toString().trim() : '12.5';

    const salMonthRaw = getBulkField(row, ['Salary Month','Month','SalaryMonth','sal_month','pay_month','PT Month','LWF Month','Payroll Month']);
    let bulkMonth = currentMonth;
    if (salMonthRaw) {
      const mNum = parseInt(salMonthRaw);
      if (!isNaN(mNum) && mNum >= 1 && mNum <= 12) {
        bulkMonth = mNum;
      } else {
        const monthNames = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
        const mStr = salMonthRaw.toString().trim().toLowerCase().substring(0,3);
        const mIdx = monthNames.indexOf(mStr);
        if (mIdx >= 0) bulkMonth = mIdx + 1;
      }
    }

    const genderRaw  = getBulkField(row, ['Gender','gender','Sex','sex']);
    const bulkGender = (genderRaw && genderRaw.toString().trim().toLowerCase().includes('f')) ? 'Female' : 'Male';

    // ✅ One "State" column drives both PT and LWF. Separate "PT State" / "LWF State"
    // columns (older files) still work and take priority for their own component.
    const workStateRaw = getBulkFieldExact(row, ['State','Work State','Working State','Employee State','State Name','Location State']);
    const workKey      = workStateRaw ? resolveWorkState(workStateRaw) : null;
    const ptStateRaw  = getBulkFieldExact(row, ['PT State','PTState','Professional Tax State','pt_state','State PT','PT (State)','PT State Code']);
    const ptAmtRaw    = getBulkField(row, ['PT Amount','Professional Tax','PT (Monthly)','Prof Tax','ProfTax','pt_amt','PT','PT Manual']);
    const ptAmtManual = cleanNum(ptAmtRaw);

    let pt = 0, ptStateName = 'N/A', ptMode_row = 'manual';
    let ptCode = null, ptCodeName = null;
    if (ptStateRaw) {
      ptCode = resolvePTStateCode(ptStateRaw);
      if (!ptCode) {
        const k = resolveWorkState(ptStateRaw);
        if (k) { ptCode = WORK_STATES[k].pt; ptCodeName = WORK_STATES[k].name; }
      }
    } else if (workKey) {
      ptCode = WORK_STATES[workKey].pt;
      ptCodeName = WORK_STATES[workKey].name;
    }
    if (ptCode && PT_STATES[ptCode]) {
      // State without PT resolves to 'OTHER' -> Rs.0
      pt = computePTAuto(ptCode, gross, bulkMonth, bulkGender);
      ptStateName = ptCodeName || PT_STATES[ptCode].name;
      ptMode_row = 'auto';
    } else if (!isNaN(ptAmtManual) && ptAmtManual >= 0) {
      pt = Math.max(0, ptAmtManual);
      ptStateName = 'Manual';
      ptMode_row  = 'manual';
    } else if (ptStateRaw || workStateRaw) {
      ptStateName = 'Unknown (' + (ptStateRaw || workStateRaw) + ')';
    }

    const lwfStateRaw  = getBulkFieldExact(row, ['LWF State','LWFState','Labour Welfare Fund State','lwf_state','State LWF','LWF (State)','LWF State Code']);
    const lwfAmtRaw    = getBulkField(row, ['LWF Amount','Labour Welfare Fund','LWF (Monthly)','lwf','LWF_Amount','lwf_amt','LWF Manual']);
    const lwfAmtManual = cleanNum(lwfAmtRaw);

    let lwf = 0, lwfEmployer = 0, lwfStateName = 'N/A', lwfMode_row = 'manual';
    let lwfCode = null, lwfCodeName = null;
    if (lwfStateRaw) {
      lwfCode = resolveLWFStateCode(lwfStateRaw);
      if (!lwfCode) {
        const k = resolveWorkState(lwfStateRaw);
        if (k) { lwfCode = WORK_STATES[k].lwf; lwfCodeName = WORK_STATES[k].name; }
      }
    } else if (workKey) {
      lwfCode = WORK_STATES[workKey].lwf;
      lwfCodeName = WORK_STATES[workKey].name;
    }
    if (lwfCode && LWF_STATES[lwfCode]) {
      // State without LWF resolves to 'OTHER' -> Rs.0
      lwf = computeLWFAuto(lwfCode, bulkMonth, gross, true);
      lwfEmployer = computeLWFEmployerAuto(lwfCode, bulkMonth, gross);
      lwfStateName = lwfCodeName || LWF_STATES[lwfCode].name;
      lwfMode_row  = 'auto';
    } else if (!isNaN(lwfAmtManual) && lwfAmtManual >= 0) {
      lwf = Math.max(0, lwfAmtManual);
      lwfEmployer = lwf;
      lwfStateName = 'Manual';
      lwfMode_row  = 'manual';
    } else if (lwfStateRaw || workStateRaw) {
      lwfStateName = 'Unknown (' + (lwfStateRaw || workStateRaw) + ')';
    }

    const hiRaw = getBulkField(row, ['Health Insurance','HealthInsurance','Health Ins','HI Amount','health_insurance','Health Insurance Amount','hi_amt','Medical Insurance','MedicalInsurance']);
    // ✅ State minimum HRA (Maharashtra: 5% of Basic) from State / PT State / LWF State
    const hraStateKey  = workKey || resolveWorkState(ptStateRaw) || resolveWorkState(lwfStateRaw);
    const bulkHraMinPct = getStateMinHraPct(hraStateKey);

    const healthInsAmtBulk = (!isNaN(cleanNum(hiRaw)) && cleanNum(hiRaw) >= 0) ? cleanNum(hiRaw) : 0;

    const leaveAmtRaw   = getBulkField(row, ['Leave Encashment Amount','Leave Amount','Monthly Leave Amount','leave_enc_amount']);
    const leaveOverride = (leaveAmtRaw && !isNaN(cleanNum(leaveAmtRaw))) ? cleanNum(leaveAmtRaw) : null;

    const leavesRaw = getBulkField(row, ['Leaves per Year','Leaves','Leave Count','Leaves Count','No of Leaves','leaves_per_year','Annual Leaves','Yearly Leaves']);
    let bulkLeaves = 15;

    // ✅ Leave and Gratuity eligibility per row (default Y; N / No / False / 0 = not eligible)
    function bulkYesNo(raw) {
      if (raw === null || raw === undefined) return 'Y';
      const v = raw.toString().trim().toLowerCase();
      return ['n', 'no', 'false', '0', 'not applicable', 'not eligible'].includes(v) ? 'N' : 'Y';
    }
    const leaveApplRaw     = getBulkField(row, ['Leave (Y/N)', 'Leave Applicable', 'Leave Eligibility', 'Leave Eligible', 'Leave Encashment (Y/N)', 'Leave Encashment Applicable', 'leave_applicable']);
    const bulkLeaveAppl    = bulkYesNo(leaveApplRaw);
    const gratuityApplRaw  = getBulkField(row, ['Gratuity (Y/N)', 'Gratuity', 'Gratuity Applicable', 'Gratuity Eligibility', 'Gratuity Eligible', 'gratuity_applicable']);
    const bulkGratuityAppl = bulkYesNo(gratuityApplRaw);
    if (leavesRaw) {
      const parsed = parseInt(leavesRaw);
      if (!isNaN(parsed) && parsed >= 0 && parsed <= 365) bulkLeaves = parsed;
    }

    // ✅ Bonus fields for bulk
    const bonusApplRaw  = getBulkField(row, ['Bonus','Bonus Applicable','Bonus (Y/N)','bonus_applicable','StatutoryBonus','Bonus Status']);
    const bulkBonusAppl = (bonusApplRaw && bonusApplRaw.toString().trim().toUpperCase() === 'N') ? 'N' : 'Y';

    const bonusBaseRaw = getBulkField(row, ['Bonus Base','BonusBase','bonus_base','Bonus On','BonusOn','Bonus Calculation Base']);
    let bulkBonusBase  = 'minwage';
    if (bonusBaseRaw) {
      const s = bonusBaseRaw.toString().trim().toLowerCase();
      if (s.includes('basic'))      bulkBonusBase = 'basic';
      else if (s.includes('gross')) bulkBonusBase = 'gross';
      else                          bulkBonusBase = 'minwage';
    }

    // ✅ Bonus percentage override for bulk (defaults to 8.33% if not given)
    const bonusPercentRaw = getBulkField(row, ['Bonus Percent','Bonus %','BonusPercent','bonus_percent','Bonus Rate','Bonus Pct']);
    const bulkBonusPercent = (!isNaN(cleanNum(bonusPercentRaw)) && cleanNum(bonusPercentRaw) >= 0) ? cleanNum(bonusPercentRaw) : 8.33;

    // ✅ Ex-Gratia and PLI are separate bulk inputs.
    const exGratiaRaw = getBulkField(row, ['Ex-Gratia', 'ExGratia', 'Ex Gratia', 'ex_gratia']);
    const exGratiaAmt = (!isNaN(cleanNum(exGratiaRaw)) && cleanNum(exGratiaRaw) >= 0) ? cleanNum(exGratiaRaw) : 0;
    const pliRaw = getBulkField(row, ['PLI', 'Performance Linked Incentive', 'PerformanceLinkedIncentive', 'PLI Amount', 'pli_amt']);
    const pliAmt = (!isNaN(cleanNum(pliRaw)) && cleanNum(pliRaw) >= 0) ? cleanNum(pliRaw) : 0;

    try {
      const r = computeCTC(
        gross, minWage, pf, pt, lwf,
        healthInsAmtBulk, leaveOverride,
        bulkPfBase, bulkHasVol, bulkVolPct, bulkSpecAmt, bulkEmpRate,
        bulkLeaves, previousBasic,
        bulkBonusAppl, bulkBonusBase, bulkBonusPercent, exGratiaAmt,
        lwfEmployer, pliAmt,
        bulkLeaveAppl, bulkGratuityAppl,
        bulkHraMinPct
      );

      const bonusBaseLabelMap = { minwage: 'Min Wage', basic: 'Basic', gross: 'Gross' };

      bulkCalcResults.push({
        name, rowNum, empCode, branch, error: null,
        previousBasic,
        salaryMonth    : bulkMonth,
        gender         : bulkGender,
        leavesPerYear  : r.leavesPerYear,
        gross: r.gross, basic: r.basic, hra: r.hra, conv: r.conv,
        convLabel: r.convLabel, deferAllowance: r.deferAllowance, isHighGross: r.isHighGross,
        minWage: r.minWage, pfApplicable: r.pfApplicable, pfWages: r.pfWages, pfEmployerRate: r.pfEmployerRate,
        pfModeLabel: r.pfModeLabel, pfBaseUsed: r.pfBaseUsed, pfHasVoluntary: r.pfHasVoluntary,
        pfVolPct: r.pfVolPct, pfSpecAmt: r.pfSpecAmt,
        epfEmp: r.epfEmployer, edliEmployer: r.edliEmployer, bonus: r.bonus, initialCTC: r.initialCTC,
        esiEmp: r.esiEmployer,
        healthInsurance: r.healthInsurance,
        leaveUsed: r.leaveComponent, leaveAuto: r.leaveAuto, leaveMode: r.leaveMode,
        leaveApplicable: r.leaveApplicable,
        gratuityApplicable: r.gratuityApplicable,
        gratuity: r.gratuityComponent || 0,
        lwf: r.lwf, lwfEmployer: r.lwfEmployer, lwfStateName, lwfMode: lwfMode_row,
        pt: r.ptDeduction, ptStateName, ptMode: ptMode_row,
        finalCTC: r.finalCTC, finalAnnual: r.finalCTCAnnual,
        epfEe: r.epfEmployee, esiEe: r.esiEmployee, lwfEmployee: r.lwfEmployee,
        ptDeduction: r.ptDeduction, cash: r.cashInHand,
        // ✅ Bonus info
        bonusApplicable: bulkBonusAppl,
        bonusBase      : bulkBonusBase,
        bonusBaseLabel : bonusBaseLabelMap[bulkBonusBase] || 'Min Wage',
        bonusPercent   : r.bonusPercent,
        exGratia       : r.exGratiaMonthly,
        pli            : r.pliMonthly,
        exGratiaMonthly: r.exGratiaMonthly,
        exGratiaAnnual : r.exGratiaAnnual,
        pliMonthly     : r.pliMonthly,
        pliAnnual      : r.pliAnnual,
      });
    } catch (err) {
      bulkCalcResults.push({
        name, rowNum, empCode, branch, previousBasic,
        error: 'Calculation error: ' + err.message
      });
      errors++;
    }
  });

  const delay = Math.min(total * 8, 1500);
  setTimeout(function() {
    if (progressWrap) progressWrap.style.display = 'none';
    renderBulkResults(errors, total);
    if (errors === 0) showToast('✅ All ' + total + ' employees calculated!');
    else showToast('⚠️ ' + (total - errors) + '/' + total + ' calculated. ' + errors + ' errors.');
  }, delay + 200);
}

function bulkFmt(n) {
  if (n === null || n === undefined || isNaN(n)) return 'Rs.0';
  return 'Rs.' + Math.round(n).toLocaleString('en-IN');
}

// ===================================================================
//  ✅ BULK RESULTS TABLE — Bonus column added
// ===================================================================
function renderBulkResults(errors, total) {
  const valid        = bulkCalcResults.filter(function(r) { return !r.error; });
  const totalMonthly = valid.reduce(function(s, r) { return s + (r.finalCTC    || 0); }, 0);
  const totalAnnual  = valid.reduce(function(s, r) { return s + (r.finalAnnual || 0); }, 0);
  const avgCash      = valid.length ? Math.round(valid.reduce(function(s, r) { return s + (r.cash || 0); }, 0) / valid.length) : 0;
  const avgCTC       = valid.length ? Math.round(totalMonthly / valid.length) : 0;
  const minCTC       = valid.length ? Math.min.apply(null, valid.map(function(r) { return r.finalCTC || 0; })) : 0;
  const maxCTC       = valid.length ? Math.max.apply(null, valid.map(function(r) { return r.finalCTC || 0; })) : 0;
  const totalEpfEmp  = valid.reduce(function(s, r) { return s + (r.epfEmp         || 0); }, 0);
  const totalBonus   = valid.reduce(function(s, r) { return s + (r.bonus          || 0); }, 0);
  const totalHI      = valid.reduce(function(s, r) { return s + (r.healthInsurance|| 0); }, 0);
  const totalLeave   = valid.reduce(function(s, r) { return s + (r.leaveUsed      || 0); }, 0);
  const totalGratuity = valid.reduce(function(s, r) { return s + (r.gratuity      || 0); }, 0);
  const withPrevBasic = valid.filter(function(r) { return r.previousBasic !== null && r.previousBasic !== undefined && r.previousBasic > 0; }).length;

  const summaryEl = document.getElementById('bulkSummaryCards');
  if (summaryEl) {
    summaryEl.innerHTML = `
      <div class="bulk-sum-card"><div class="bsc-label">Total Employees</div><div class="bsc-val">${total}</div></div>
      <div class="bulk-sum-card"><div class="bsc-label">Calculated</div><div class="bsc-val green">${valid.length}</div></div>
      <div class="bulk-sum-card"><div class="bsc-label">Errors</div><div class="bsc-val ${errors > 0 ? 'danger' : ''}">${errors}</div></div>
      <div class="bulk-sum-card"><div class="bsc-label">Total Monthly CTC</div><div class="bsc-val accent">${bulkFmt(totalMonthly)}</div></div>
      <div class="bulk-sum-card"><div class="bsc-label">Total Annual CTC</div><div class="bsc-val accent">${bulkFmt(totalAnnual)}</div></div>
      <div class="bulk-sum-card"><div class="bsc-label">Avg Monthly CTC</div><div class="bsc-val">${bulkFmt(avgCTC)}</div></div>
      <div class="bulk-sum-card"><div class="bsc-label">Avg Cash in Hand</div><div class="bsc-val green">${bulkFmt(avgCash)}</div></div>
      <div class="bulk-sum-card"><div class="bsc-label">Min CTC</div><div class="bsc-val amber">${bulkFmt(minCTC)}</div></div>
      <div class="bulk-sum-card"><div class="bsc-label">Max CTC</div><div class="bsc-val amber">${bulkFmt(maxCTC)}</div></div>
      <div class="bulk-sum-card"><div class="bsc-label">Total EPF (Employer)</div><div class="bsc-val">${bulkFmt(totalEpfEmp)}</div></div>
      <div class="bulk-sum-card"><div class="bsc-label">Total Bonus</div><div class="bsc-val">${bulkFmt(totalBonus)}</div></div>
      <div class="bulk-sum-card"><div class="bsc-label">Total Health Insurance</div><div class="bsc-val">${bulkFmt(totalHI)}</div></div>
      <div class="bulk-sum-card"><div class="bsc-label">Total Leave Prov.</div><div class="bsc-val">${bulkFmt(totalLeave)}</div></div>
      <div class="bulk-sum-card"><div class="bsc-label">Total Gratuity</div><div class="bsc-val">${bulkFmt(totalGratuity)}</div></div>
      ${withPrevBasic > 0 ? `<div class="bulk-sum-card"><div class="bsc-label">Emp w/ Prev Basic</div><div class="bsc-val amber">${withPrevBasic}/${valid.length}</div></div>` : ''}
    `;
  }

  const headEl = document.getElementById('bulkTableHead');
  if (headEl) {
    headEl.innerHTML = `<tr>
      <th>#</th><th>Employee Name</th><th>Emp Code</th><th>Branch</th>
      <th>Month</th><th>Gender</th><th>Prev Basic</th>
      <th>PF</th><th>PF Mode</th><th>PF Wages</th><th>Emp Rate</th><th>Voluntary</th>
      <th>Gross</th><th>Basic</th><th>HRA</th><th>Defray(10%)</th><th>Conveyance</th>
      <th>EPF Employer</th><th>EDLI</th><th>Bonus Base</th><th>Bonus %</th><th>Bonus</th><th>ESI Employer</th><th>Ex-Gratia</th><th>PLI</th>
      <th>Health Ins.</th><th>Leave (Y/N)</th><th>Leave Enc.</th><th>Leaves/Yr</th><th>Gratuity (Y/N)</th><th>Gratuity</th>
      <th>LWF State</th><th>LWF</th><th>PT State</th><th>PT</th>
      <th>Initial CTC</th><th>Final CTC/Mo</th><th>Annual CTC</th>
      <th>EPF Employee</th><th>ESI Employee</th><th>Cash in Hand</th><th>Status</th>
    </tr>`;
  }

  const monthNames = ['','Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

  const tot = {};
  const totFields = ['gross','basic','hra','deferAllowance','conv','epfEmp','edliEmployer','bonus','esiEmp','exGratia','pli','healthInsurance','leaveUsed','gratuity','lwf','pt','initialCTC','finalCTC','finalAnnual','epfEe','esiEe','cash','pfWages'];
  totFields.forEach(function(k) { tot[k] = 0; });

  let bodyHtml = '';
  bulkCalcResults.forEach(function(r, i) {
    const alt = i % 2 === 0 ? '' : 'alt-row';

    if (r.error) {
      bodyHtml += '<tr class="error-row ' + alt + '">' +
        '<td style="color:var(--text-muted)">' + r.rowNum + '</td>' +
        '<td class="td-name">' + escapeHtml(r.name) + '</td>' +
        '<td colspan="39" style="font-size:11px;color:var(--danger);padding:8px 12px;">' + escapeHtml(r.error) + '</td>' +
        '<td class="td-err">⚠ Error</td>' +
        '</tr>';
      return;
    }

    totFields.forEach(function(k) { tot[k] += (r[k] || 0); });

    const pfModeBadge = r.pfApplicable === 'Y'
      ? '<span style="font-size:9px;padding:2px 5px;border-radius:4px;background:rgba(99,179,237,0.12);color:var(--accent)">' + (r.pfModeLabel || 'Standard').substring(0, 25) + '</span>'
      : '<span style="color:var(--text-muted);font-size:10px">0</span>';

    const volCell = r.pfHasVoluntary
      ? '<span style="color:var(--accent3);font-size:10px">+' + r.pfVolPct + '%</span>'
      : '<span style="color:var(--text-muted);font-size:10px">0%</span>';

    const deferCell  = r.isHighGross ? bulkFmt(r.deferAllowance) : '<span style="color:var(--text-muted)">Rs.0</span>';
    const edliCell   = r.edliEmployer > 0 ? bulkFmt(r.edliEmployer) : '<span style="color:var(--text-muted)">Rs.0</span>';
    const esiEmpCell = r.esiEmp > 0 ? bulkFmt(r.esiEmp) : '<span style="color:var(--text-muted)">Rs.0</span>';
    const esiEeCell  = r.esiEe  > 0 ? bulkFmt(r.esiEe)  : '<span style="color:var(--text-muted)">Rs.0</span>';
    const epfEeCell  = r.pfApplicable === 'Y' ? '<span style="color:var(--danger)">' + bulkFmt(r.epfEe) + '</span>' : '<span style="color:var(--text-muted)">Rs.0</span>';

    // ✅ Bonus cells
    const bonusBaseCell = r.bonusApplicable === 'N'
      ? '<span style="color:var(--text-muted);font-size:10px">0</span>'
      : '<span style="font-size:10px;color:var(--accent4)">' + (r.bonusBaseLabel || 'Min Wage') + '</span>';
    const bonusPercentCell = r.bonusApplicable === 'N'
      ? '<span style="color:var(--text-muted);font-size:10px">0%</span>'
      : '<span style="font-size:10px;color:var(--accent4)">' + (r.bonusPercent !== undefined ? r.bonusPercent : 8.33) + '%</span>';
    const bonusCell = (r.bonusApplicable === 'N' || !(r.bonus > 0))
      ? '<span style="color:var(--text-muted)">Rs.0</span>'
      : '<span style="color:var(--accent4)">' + bulkFmt(r.bonus) + '</span>';
    const exGratiaCell = r.exGratiaMonthly > 0 ? '<span style="color:var(--accent2)">' + bulkFmt(r.exGratiaMonthly) + '</span>' : '<span style="color:var(--text-muted)">Rs.0</span>';
    const pliCell = r.pliMonthly > 0 ? '<span style="color:var(--accent4)">' + bulkFmt(r.pliMonthly) + '</span>' : '<span style="color:var(--text-muted)">Rs.0</span>';

    const lwfStateCell = r.lwfStateName !== 'N/A'
      ? '<span style="font-size:10px;color:' + (r.lwfMode === 'auto' ? 'var(--accent3)' : 'var(--accent2)') + '">' + r.lwfStateName + (r.lwfMode === 'auto' ? ' ●' : ' ○') + '</span>'
      : '<span style="color:var(--text-muted);font-size:10px">0</span>';
    const lwfCell = r.lwf > 0 ? '<span style="color:var(--danger)">' + bulkFmt(r.lwf) + '</span>' : '<span style="color:var(--text-muted)">Rs.0</span>';

    const ptStateCell = r.ptStateName !== 'N/A'
      ? '<span style="font-size:10px;color:' + (r.ptMode === 'auto' ? 'var(--accent3)' : 'var(--accent2)') + '">' + r.ptStateName + (r.ptMode === 'auto' ? ' ●' : ' ○') + '</span>'
      : '<span style="color:var(--text-muted);font-size:10px">0</span>';
    const ptCell = r.pt > 0 ? '<span style="color:var(--danger)">' + bulkFmt(r.pt) + '</span>' : '<span style="color:var(--text-muted)">Rs.0</span>';

    const prevBasicCell = (r.previousBasic !== null && r.previousBasic !== undefined && r.previousBasic > 0)
      ? '<span style="color:var(--accent2);font-weight:500">' + bulkFmt(r.previousBasic) + '</span>'
      : '<span style="color:var(--text-muted)">Rs.0</span>';

    const hiCell = r.healthInsurance > 0
      ? '<span style="color:var(--accent4);font-weight:600">' + bulkFmt(r.healthInsurance) + '</span>'
      : '<span style="color:var(--text-muted)">Rs.0</span>';

    const leaveApplCell = r.leaveApplicable === 'N'
      ? '<span class="td-pf-n">N</span>' : '<span class="td-pf-y">Y</span>';
    const leaveCell = r.leaveApplicable === 'N'
      ? '<span style="color:var(--text-muted)">Rs.0</span>'
      : (r.leaveMode === 'manual'
          ? bulkFmt(r.leaveUsed) + ' <span style="font-size:9px;color:var(--accent2)">M</span>'
          : bulkFmt(r.leaveUsed));
    const gratuityApplCell = r.gratuityApplicable === 'N'
      ? '<span class="td-pf-n">N</span>' : '<span class="td-pf-y">Y</span>';
    const gratuityCell = r.gratuityApplicable === 'N'
      ? '<span style="color:var(--text-muted)">Rs.0</span>'
      : bulkFmt(r.gratuity);

    bodyHtml += '<tr class="' + alt + '">' +
      '<td style="color:var(--text-muted)">' + r.rowNum + '</td>' +
      '<td class="td-name">' + escapeHtml(r.name) + '</td>' +
      '<td class="td-name" style="font-size:11px;color:var(--accent)">' + escapeHtml(r.empCode || '—') + '</td>' +
      '<td>' + escapeHtml(r.branch || '—') + '</td>' +
      '<td style="text-align:center;font-size:11px;color:var(--text-dim)">' + (monthNames[r.salaryMonth] || '—') + '</td>' +
      '<td style="text-align:center;font-size:10px;color:var(--text-dim)">' + (r.gender || 'M') + '</td>' +
      '<td class="td-right">' + prevBasicCell + '</td>' +
      '<td class="' + (r.pfApplicable === 'Y' ? 'td-pf-y' : 'td-pf-n') + '">' + r.pfApplicable + '</td>' +
      '<td style="min-width:130px">' + pfModeBadge + '</td>' +
      '<td class="td-right">' + bulkFmt(r.pfWages) + '</td>' +
      '<td class="td-right">' + (r.pfApplicable === 'Y' ? r.pfEmployerRate + '%' : '<span style="color:var(--text-muted);font-size:10px">0%</span>') + '</td>' +
      '<td class="td-right">' + volCell + '</td>' +
      '<td class="td-right">' + bulkFmt(r.gross) + '</td>' +
      '<td class="td-right">' + bulkFmt(r.basic) + '</td>' +
      '<td class="td-right">' + bulkFmt(r.hra) + '</td>' +
      '<td class="td-right">' + deferCell + '</td>' +
      '<td class="td-right">' + bulkFmt(r.conv) + '</td>' +
      '<td class="td-right">' + (r.pfApplicable === 'Y' ? bulkFmt(r.epfEmp) : '<span style="color:var(--text-muted)">Rs.0</span>') + '</td>' +
      '<td class="td-right">' + edliCell + '</td>' +
      '<td class="td-right">' + bonusBaseCell + '</td>' +
      '<td class="td-right">' + bonusPercentCell + '</td>' +
      '<td class="td-right">' + bonusCell + '</td>' +
      '<td class="td-right">' + esiEmpCell + '</td>' +
      '<td class="td-right">' + exGratiaCell + '</td>' +
      '<td class="td-right">' + pliCell + '</td>' +
      '<td class="td-right">' + hiCell + '</td>' +
      '<td style="text-align:center">' + leaveApplCell + '</td>' +
      '<td class="td-right">' + leaveCell + '</td>' +
      '<td class="td-right" style="font-size:10px;color:var(--text-dim)">' + (r.leaveApplicable === 'N' ? 0 : (r.leavesPerYear || 15)) + '</td>' +
      '<td style="text-align:center">' + gratuityApplCell + '</td>' +
      '<td class="td-right">' + gratuityCell + '</td>' +
      '<td>' + lwfStateCell + '</td>' +
      '<td class="td-right">' + lwfCell + '</td>' +
      '<td>' + ptStateCell + '</td>' +
      '<td class="td-right">' + ptCell + '</td>' +
      '<td class="td-right">' + bulkFmt(r.initialCTC) + '</td>' +
      '<td class="td-right td-ctc">' + bulkFmt(r.finalCTC) + '</td>' +
      '<td class="td-right td-annual">' + bulkFmt(r.finalAnnual) + '</td>' +
      '<td class="td-right">' + epfEeCell + '</td>' +
      '<td class="td-right">' + esiEeCell + '</td>' +
      '<td class="td-right td-cash">' + bulkFmt(r.cash) + '</td>' +
      '<td class="td-ok">✓ Done</td>' +
      '</tr>';
  });

  if (valid.length > 0) {
    bodyHtml += '<tr class="total-row">' +
      '<td colspan="12">TOTAL (' + valid.length + ' employees)</td>' +
      '<td class="td-right">' + bulkFmt(tot.gross) + '</td>' +
      '<td class="td-right">' + bulkFmt(tot.basic) + '</td>' +
      '<td class="td-right">' + bulkFmt(tot.hra) + '</td>' +
      '<td class="td-right">' + bulkFmt(tot.deferAllowance) + '</td>' +
      '<td class="td-right">' + bulkFmt(tot.conv) + '</td>' +
      '<td class="td-right">' + bulkFmt(tot.epfEmp) + '</td>' +
      '<td class="td-right">' + bulkFmt(tot.edliEmployer) + '</td>' +
      '<td></td>' + // bonus base
      '<td></td>' + // bonus %
      '<td class="td-right">' + bulkFmt(tot.bonus) + '</td>' +
      '<td class="td-right">' + bulkFmt(tot.esiEmp) + '</td>' +
      '<td class="td-right">' + bulkFmt(tot.exGratia) + '</td>' +
      '<td class="td-right">' + bulkFmt(tot.pli) + '</td>' +
      '<td class="td-right">' + bulkFmt(tot.healthInsurance) + '</td>' +
      '<td></td>' + // leave Y/N
      '<td class="td-right">' + bulkFmt(tot.leaveUsed) + '</td>' +
      '<td></td>' + // leaves/yr
      '<td></td>' + // gratuity Y/N
      '<td class="td-right">' + bulkFmt(tot.gratuity) + '</td>' +
      '<td></td><td class="td-right">' + bulkFmt(tot.lwf) + '</td>' +
      '<td></td><td class="td-right">' + bulkFmt(tot.pt) + '</td>' +
      '<td class="td-right">' + bulkFmt(tot.initialCTC) + '</td>' +
      '<td class="td-right td-ctc">' + bulkFmt(tot.finalCTC) + '</td>' +
      '<td class="td-right td-annual">' + bulkFmt(tot.finalAnnual) + '</td>' +
      '<td class="td-right">' + bulkFmt(tot.epfEe) + '</td>' +
      '<td class="td-right">' + bulkFmt(tot.esiEe) + '</td>' +
      '<td class="td-right td-cash">' + bulkFmt(tot.cash) + '</td>' +
      '<td>—</td>' +
      '</tr>';
  }

  const bodyEl = document.getElementById('bulkTableBody');
  if (bodyEl) bodyEl.innerHTML = bodyHtml;
  const resultsSection = document.getElementById('bulkResultsSection');
  if (resultsSection) resultsSection.style.display = 'block';

  setBulkStatus(errors > 0 ? 'info' : 'success',
    '✓ Done! ' + valid.length + ' calculated' + (errors > 0 ? ', ' + errors + ' error(s)' : '') +
    ' | ● = Auto State-wise  ○ = Manual  M = Manual Override');

  injectBulkSearchBar();
}

// ===================================================================
//  ✅ BULK EXPORT CSV — Bonus columns
// ===================================================================
function bulkExportCSV() {
  if (!bulkCalcResults.length) { showToast('⚠️ Calculate first'); return; }

  function cell(v) { return '"' + String(v !== null && v !== undefined ? v : '').replace(/"/g, '""') + '"'; }
  function amt(n)  { return (n && !isNaN(n)) ? Math.round(n) : 0; }

  const now        = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'long', year: 'numeric' });
  const monthNames = ['','January','February','March','April','May','June','July','August','September','October','November','December'];

  const metaRows = [
    ['BULK CTC SALARY REPORT — NEW LABOUR CODE'],
    ['Date: ' + now],
    ['Note: ● = Auto State-wise  ○ = Manual Input  M = Manual Override'],
    [''],
  ];

  const headers = [
    'Sr. No.', 'Employee Name', 'Employee Code', 'Branch', 'Salary Month', 'Gender',
    'Previous Basic (Rs.)', 'PF Status', 'PF Mode', 'PF Wages (Rs.)', 'Employer PF Rate', 'Voluntary PF %',
    'Gross Salary', 'Basic Salary', 'HRA',
    'Defray Expenses 10%', 'Conveyance',
    'EPF – Employer (Rs.)', 'EDLI – Employer (Rs.)',
    'Bonus Applicable', 'Bonus Base', 'Bonus Percent (%)', 'Bonus Amount (Rs.)',
    'ESI – Employer (Rs.)',
    'Ex-Gratia Monthly (Rs.)', 'Ex-Gratia Annual (Rs.)', 'PLI Monthly (Rs.)', 'PLI Annual (Rs.)',
    'Health Insurance (Rs.)',
    'Leave Applicable', 'Leave Encashment (Rs.)', 'Leave Mode', 'Leaves Per Year',
    'Gratuity Applicable', 'Gratuity (Rs.)',
    'LWF State', 'LWF Mode', 'LWF – Employee (Rs.)', 'LWF – Employer (Rs.)',
    'PT State', 'PT Mode', 'Professional Tax (Rs.)',
    'Initial CTC (Monthly)', 'Final CTC (Monthly)', 'Final CTC (Annual)',
    'EPF – Employee (Rs.)', 'ESI – Employee (Rs.)', 'Net Cash in Hand (Rs.)',
    'Status'
  ];

  const dataRows = bulkCalcResults.map(function(r) {
    if (r.error) {
      const blanks = new Array(headers.length - 5).fill('');
      return [r.rowNum, r.name, r.empCode || '', r.branch || '', ...blanks, 'Error: ' + r.error];
    }
    const prevBasicVal = (r.previousBasic !== null && r.previousBasic !== undefined && r.previousBasic > 0) ? amt(r.previousBasic) : 0;
    return [
      r.rowNum, r.name, r.empCode || '', r.branch || '',
      monthNames[r.salaryMonth] || r.salaryMonth || '', r.gender || 'Male',
      prevBasicVal,
      r.pfApplicable === 'Y' ? 'Applicable' : 'Not Applicable',
      r.pfApplicable === 'Y' ? (r.pfBaseUsed === 'standard' ? 'Standard' : r.pfBaseUsed === 'full_basic' ? 'Full Basic' : 'Specific Amount') : 0,
      r.pfApplicable === 'Y' ? amt(r.pfWages) : 0,
      r.pfApplicable === 'Y' ? r.pfEmployerRate + '%' : '0%',
      r.pfHasVoluntary ? r.pfVolPct + '%' : '0%',
      amt(r.gross), amt(r.basic), amt(r.hra),
      r.isHighGross ? amt(r.deferAllowance) : 0,
      amt(r.conv),
      r.pfApplicable === 'Y' ? amt(r.epfEmp) : 0,
      r.edliEmployer > 0 ? amt(r.edliEmployer) : 0,
      r.bonusApplicable === 'N' ? 'No' : 'Yes',
      r.bonusApplicable === 'N' ? 0 : (r.bonusBaseLabel || 'Min Wage'),
      r.bonusApplicable === 'N' ? 0 : (r.bonusPercent !== undefined ? r.bonusPercent : 8.33),
      r.bonusApplicable === 'N' ? 0 : amt(r.bonus),
      r.esiEmp > 0 ? amt(r.esiEmp) : 0,
      amt(r.exGratiaMonthly), amt(r.exGratiaAnnual),
      amt(r.pliMonthly), amt(r.pliAnnual),
      amt(r.healthInsurance || 0),
      r.leaveApplicable === 'N' ? 'No' : 'Yes',
      r.leaveApplicable === 'N' ? 0 : amt(r.leaveUsed),
      r.leaveApplicable === 'N' ? 0 : (r.leaveMode === 'manual' ? 'Manual' : 'Auto (Formula)'),
      r.leaveApplicable === 'N' ? 0 : (r.leavesPerYear || 15),
      r.gratuityApplicable === 'N' ? 'No' : 'Yes',
      r.gratuityApplicable === 'N' ? 0 : amt(r.gratuity),
      (!r.lwfStateName || r.lwfStateName === 'N/A') ? 0 : r.lwfStateName,
      (!r.lwfStateName || r.lwfStateName === 'N/A') ? 0 : (r.lwfMode === 'auto' ? 'Auto (State-wise)' : 'Manual'),
      r.lwf > 0 ? amt(r.lwf) : 0,
      r.lwfEmployer > 0 ? amt(r.lwfEmployer) : 0,
      (!r.ptStateName || r.ptStateName === 'N/A') ? 0 : r.ptStateName,
      (!r.ptStateName || r.ptStateName === 'N/A') ? 0 : (r.ptMode === 'auto' ? 'Auto (State-wise)' : 'Manual'),
      r.pt > 0 ? amt(r.pt) : 0,
      amt(r.initialCTC), amt(r.finalCTC), amt(r.finalAnnual),
      r.pfApplicable === 'Y' ? amt(r.epfEe) : 0,
      r.esiEe > 0 ? amt(r.esiEe) : 0,
      amt(r.cash), 'Calculated'
    ];
  });

  const valid   = bulkCalcResults.filter(function(r) { return !r.error; });
  const totRow  = [
    'TOTAL (' + valid.length + ')', '', '', '', '', '', '', '', '', '', '', '',
    valid.reduce(function(s,r){ return s+amt(r.gross); }, 0),
    valid.reduce(function(s,r){ return s+amt(r.basic); }, 0),
    valid.reduce(function(s,r){ return s+amt(r.hra); }, 0),
    valid.reduce(function(s,r){ return s+(r.isHighGross?amt(r.deferAllowance):0); }, 0),
    valid.reduce(function(s,r){ return s+amt(r.conv); }, 0),
    valid.reduce(function(s,r){ return s+amt(r.epfEmp); }, 0),
    valid.reduce(function(s,r){ return s+amt(r.edliEmployer); }, 0),
    '', '', '', // bonus applicable, base, percent
    valid.reduce(function(s,r){ return s+amt(r.bonus); }, 0),
    valid.reduce(function(s,r){ return s+amt(r.esiEmp); }, 0),
    valid.reduce(function(s,r){ return s+amt(r.exGratiaMonthly); }, 0),
    valid.reduce(function(s,r){ return s+amt(r.exGratiaAnnual); }, 0),
    valid.reduce(function(s,r){ return s+amt(r.pliMonthly); }, 0),
    valid.reduce(function(s,r){ return s+amt(r.pliAnnual); }, 0),
    valid.reduce(function(s,r){ return s+amt(r.healthInsurance||0); }, 0),
    '', valid.reduce(function(s,r){ return s+amt(r.leaveUsed); }, 0), '', '',
    '', valid.reduce(function(s,r){ return s+amt(r.gratuity); }, 0),
    '', '', valid.reduce(function(s,r){ return s+amt(r.lwf); }, 0),
    valid.reduce(function(s,r){ return s+amt(r.lwfEmployer||0); }, 0),
    '', '', valid.reduce(function(s,r){ return s+amt(r.pt); }, 0),
    valid.reduce(function(s,r){ return s+amt(r.initialCTC); }, 0),
    valid.reduce(function(s,r){ return s+amt(r.finalCTC); }, 0),
    valid.reduce(function(s,r){ return s+amt(r.finalAnnual); }, 0),
    valid.reduce(function(s,r){ return s+amt(r.epfEe); }, 0),
    valid.reduce(function(s,r){ return s+amt(r.esiEe); }, 0),
    valid.reduce(function(s,r){ return s+amt(r.cash); }, 0), ''
  ];

  const allRows = metaRows.concat([headers]).concat(dataRows).concat([totRow]);
  const csv     = allRows.map(function(row) {
    return (Array.isArray(row) ? row : [row]).map(function(c) { return cell(c); }).join(',');
  }).join('\n');

  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'Bulk_CTC_Report_' + new Date().toISOString().slice(0, 10) + '.csv';
  link.click();
  showBulkExportStatus('✓ CSV Downloaded!');
  showToast('✓ Bulk CSV Downloaded');
}

function bulkExportTXT() {
  if (!bulkCalcResults.length) { showToast('⚠️ Calculate first'); return; }
  const valid        = bulkCalcResults.filter(function(r) { return !r.error; });
  const now          = new Date().toLocaleDateString('en-IN', { year:'numeric', month:'long', day:'numeric' });
  const totalMonthly = valid.reduce(function(s, r) { return s + (r.finalCTC    || 0); }, 0);
  const totalAnnual  = valid.reduce(function(s, r) { return s + (r.finalAnnual || 0); }, 0);
  const monthNames   = ['','January','February','March','April','May','June','July','August','September','October','November','December'];
  function padR(s, n) { s = String(s); return s.length >= n ? s.slice(0,n) : s + ' '.repeat(n - s.length); }
  function padL(s, n) { s = String(s); return s.length >= n ? s.slice(0,n) : ' '.repeat(n - s.length) + s; }
  const SEP  = '+' + '-'.repeat(36) + '+' + '-'.repeat(18) + '+';
  function tableRow(label, val) { return '| ' + padR(label,35) + '| ' + padL(val,17) + '|\n'; }
  let txt = '═'.repeat(60) + '\n   BULK CTC SALARY REPORT — NEW LABOUR CODE\n' + '═'.repeat(60) + '\n';
  txt += '  Date              : ' + now + '\n';
  txt += '  Total Employees   : ' + bulkCalcResults.length + '\n';
  txt += '  Calculated        : ' + valid.length + '\n';
  txt += '  Total Monthly CTC : ' + bulkFmt(totalMonthly) + '\n';
  txt += '  Total Annual CTC  : ' + bulkFmt(totalAnnual) + '\n';
  txt += '═'.repeat(60) + '\n\n';
  valid.forEach(function(r, i) {
    txt += '┌' + '─'.repeat(58) + '┐\n';
    txt += '│  ' + padR((i+1) + '. ' + r.name, 56) + '│\n';
    txt += '│  Emp Code: ' + padR((r.empCode || 'N/A'), 48) + '│\n';
    if (r.previousBasic > 0) txt += '│  Prev Basic: Rs.' + padR(Math.round(r.previousBasic).toLocaleString('en-IN'), 40) + '│\n';
    txt += '└' + '─'.repeat(58) + '┘\n';
    txt += SEP + '\n';
    txt += tableRow('Gross Salary', bulkFmt(r.gross));
    txt += tableRow('Basic Salary', bulkFmt(r.basic));
    txt += tableRow('HRA', bulkFmt(r.hra));
    txt += tableRow('Conveyance', bulkFmt(r.conv));
    txt += SEP + '\n';
    // Not-applicable / disabled amounts print as Rs.0
    function txtState(name) { return (!name || name === 'N/A') ? '' : ' (' + name + ')'; }
    txt += tableRow('EPF – Employer', r.pfApplicable === 'Y' ? bulkFmt(r.epfEmp) : 'Rs.0');
    txt += tableRow(r.bonusApplicable === 'N' ? 'Bonus' : 'Bonus (' + (r.bonusPercent !== undefined ? r.bonusPercent : 8.33) + '% of ' + (r.bonusBaseLabel||'Min Wage') + ')', r.bonusApplicable === 'N' ? 'Rs.0' : bulkFmt(r.bonus));
    txt += tableRow('Initial CTC', bulkFmt(r.initialCTC));
    txt += tableRow('ESI – Employer', bulkFmt(r.esiEmp));
    txt += tableRow('Health Insurance (Monthly)', bulkFmt(r.healthInsurance || 0));
    txt += tableRow(r.leaveApplicable === 'N' ? 'Leave Encashment' : 'Leave Encashment (' + (r.leavesPerYear||15) + ' leaves)', r.leaveApplicable === 'N' ? 'Rs.0' : bulkFmt(r.leaveUsed));
    txt += tableRow('Gratuity (4.81% of Basic)', r.gratuityApplicable === 'N' ? 'Rs.0' : bulkFmt(r.gratuity));
    txt += tableRow('Ex-Gratia Monthly', bulkFmt(r.exGratiaMonthly));
    txt += tableRow('Ex-Gratia Annual', bulkFmt(r.exGratiaAnnual));
    txt += tableRow('PLI Monthly', bulkFmt(r.pliMonthly));
    txt += tableRow('PLI Annual', bulkFmt(r.pliAnnual));
    txt += tableRow('LWF – Employer' + txtState(r.lwfStateName), bulkFmt(r.lwfEmployer));
    txt += SEP + '\n';
    txt += tableRow('EPF – Employee', r.pfApplicable === 'Y' ? bulkFmt(r.epfEe) : 'Rs.0');
    txt += tableRow('ESI – Employee', bulkFmt(r.esiEe));
    txt += tableRow('Professional Tax' + txtState(r.ptStateName), bulkFmt(r.pt));
    txt += tableRow('LWF – Employee' + txtState(r.lwfStateName), bulkFmt(r.lwf));
    txt += SEP + '\n';
    txt += tableRow('Final CTC (Monthly)', bulkFmt(r.finalCTC));
    txt += tableRow('Final CTC (Annual)', bulkFmt(r.finalAnnual));
    txt += tableRow('NET CASH IN HAND', bulkFmt(r.cash));
    txt += SEP + '\n\n';
  });
  const blob = new Blob([txt], { type: 'text/plain;charset=utf-8;' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'Bulk_CTC_Summary_' + new Date().toISOString().slice(0,10) + '.txt';
  link.click();
  showBulkExportStatus('✓ TXT Downloaded!');
  showToast('✓ Summary TXT Downloaded');
}

function bulkCopyClipboard() {
  if (!bulkCalcResults.length) { showToast('⚠️ Calculate first'); return; }
  const valid   = bulkCalcResults.filter(function(r) { return !r.error; });
  const headers = ['#','Employee Name','Emp Code','Branch','Gross','Basic','HRA','EPF Emp','Bonus Base','Bonus %','Bonus','ESI Emp','Ex-Gratia Monthly','Ex-Gratia Annual','PLI Monthly','PLI Annual','Health Ins.','Leave (Y/N)','Leave Enc.','Gratuity (Y/N)','Gratuity','LWF','PT','Initial CTC','Final CTC/Mo','Annual CTC','EPF Employee','ESI Employee','Cash in Hand'];
  const rows    = valid.map(function(r, i) {
    return [
      i+1, r.name, r.empCode || '', r.branch || '',
      Math.round(r.gross), Math.round(r.basic), Math.round(r.hra),
      r.pfApplicable === 'Y' ? Math.round(r.epfEmp) : 0,
      r.bonusApplicable === 'N' ? 0 : (r.bonusBaseLabel || 'Min Wage'),
      r.bonusApplicable === 'N' ? 0 : (r.bonusPercent !== undefined ? r.bonusPercent : 8.33),
      r.bonusApplicable === 'N' ? 0 : Math.round(r.bonus),
      r.esiEmp > 0 ? Math.round(r.esiEmp) : 0,
      Math.round(r.exGratiaMonthly), Math.round(r.exGratiaAnnual),
      Math.round(r.pliMonthly), Math.round(r.pliAnnual),
      Math.round(r.healthInsurance || 0),
      r.leaveApplicable === 'N' ? 'N' : 'Y',
      r.leaveApplicable === 'N' ? 0 : Math.round(r.leaveUsed),
      r.gratuityApplicable === 'N' ? 'N' : 'Y',
      r.gratuityApplicable === 'N' ? 0 : Math.round(r.gratuity),
      r.lwf > 0 ? Math.round(r.lwf) : 0,
      r.pt > 0 ? Math.round(r.pt) : 0,
      Math.round(r.initialCTC), Math.round(r.finalCTC), Math.round(r.finalAnnual),
      r.pfApplicable === 'Y' ? Math.round(r.epfEe) : 0,
      r.esiEe > 0 ? Math.round(r.esiEe) : 0, Math.round(r.cash)
    ].join('\t');
  });
  const text = [headers.join('\t')].concat(rows).join('\n');
  navigator.clipboard.writeText(text)
    .then(function() { showBulkExportStatus('✓ Copied!'); showToast('⎘ Bulk data copied to clipboard'); })
    .catch(function() { showToast('⚠️ Copy failed'); });
}

// ✅ Updated template with Bonus columns (base + percent)
function bulkDownloadTemplate() {
  const csv = [
    'Employee Name,Employee Code,Branch,Gross Salary,Min Wage,Previous Basic,PF (Y/N),PF Mode,Voluntary PF,Voluntary PF %,Specific PF Amount,Employer PF Rate,Bonus (Y/N),Bonus Base,Bonus Percent,State,Salary Month,Gender,Health Insurance,Leave (Y/N),Leave Encashment Amount,Leaves per Year,Gratuity (Y/N),Ex-Gratia,PLI',
    'Rahul Sharma,EMP001,Mumbai-HO,30000,16868,14000,Y,standard,N,,0,12.5,Y,minwage,8.33,Karnataka,12,Male,500,Y,,15,Y,0,0',
    'Priya Verma,EMP002,Delhi-Branch,45000,16868,20000,Y,full_basic,N,,0,12,Y,basic,10,Maharashtra,12,Male,1000,Y,500,18,Y,1000,1500',
    'Amit Patel,EMP003,Bangalore-Site,55000,16868,,N,standard,N,,0,12.5,Y,minwage,8.33,Delhi,12,Male,750,N,,15,Y,0,0',
    'Neha Singh,EMP004,Chennai-Branch,60000,16868,30000,Y,standard,Y,5,0,12.5,N,,8.33,Gujarat,6,Female,800,Y,,20,N,500,0',
    'Vikram Gupta,EMP005,Hyderabad-Unit,25000,16868,12000,Y,specific_amt,N,,15000,12,Y,gross,8.33,Andhra Pradesh,12,Male,500,Y,,15,Y,0,0',
    'Sunita Kumar,EMP006,Pune-Branch,50000,14000,22000,Y,full_basic,Y,3,0,12.5,Y,basic,20,Telangana,12,Female,600,N,500,12,N,750,1000',
  ].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'CTC_Bulk_Upload_Template_WithBonus.csv';
  link.click();
  showToast('✓ Template Downloaded');
}

function resetBulk() {
  bulkRawData     = [];
  bulkCalcResults = [];
  const actionRow      = document.getElementById('bulkActionRow');
  const resultsSection = document.getElementById('bulkResultsSection');
  const progressWrap   = document.getElementById('bulkProgressWrap');
  const statusEl       = document.getElementById('bulkStatus');
  const progressFill   = document.getElementById('bulkProgressFill');
  if (actionRow)      actionRow.style.display      = 'none';
  if (resultsSection) resultsSection.style.display = 'none';
  if (progressWrap)   progressWrap.style.display   = 'none';
  if (statusEl)       statusEl.style.display       = 'none';
  if (progressFill)   progressFill.style.width     = '0%';
  const searchBar = document.getElementById('bulkSearchBar');
  if (searchBar) searchBar.remove();
  const noResults = document.getElementById('bulkNoResults');
  if (noResults) noResults.remove();
  initBulkTab();
  showToast('↺ Bulk upload reset');
}

function setBulkStatus(type, msg) {
  const el = document.getElementById('bulkStatus');
  if (!el) return;
  el.textContent   = msg;
  el.className     = 'bulk-status ' + type;
  el.style.display = 'block';
}

function showBulkExportStatus(msg) {
  const el = document.getElementById('bulkExportStatus');
  if (!el) return;
  el.textContent = msg;
  setTimeout(function() { el.textContent = ''; }, 3000);
}

/* =====================================================
   THEME TOGGLE — Add this JS to the END of script.js
   (or inside the onReady callback)
   ===================================================== */

// ============== DARK / LIGHT MODE ==============
(function() {
  // 1. Read saved theme from localStorage (or system preference)
  function getInitialTheme() {
    const saved = localStorage.getItem('ctcTheme');
    if (saved) return saved;
    // Fallback to system preference
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }

  // 2. Apply theme to <html> data attribute
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme === 'light' ? 'light' : '');
    localStorage.setItem('ctcTheme', theme);

    // Update all toggle buttons
    document.querySelectorAll('.theme-toggle-btn').forEach(function(btn) {
      var icon  = btn.querySelector('.theme-icon');
      var label = btn.querySelector('.theme-label');
      if (theme === 'light') {
        if (icon)  icon.textContent  = '🌙';
        if (label) label.textContent = 'Dark';
        btn.title = 'Switch to Dark Mode';
        btn.setAttribute('aria-label', 'Switch to Dark Mode');
      } else {
        if (icon)  icon.textContent  = '☀️';
        if (label) label.textContent = 'Light';
        btn.title = 'Switch to Light Mode';
        btn.setAttribute('aria-label', 'Switch to Light Mode');
      }
    });
  }

  // 3. Toggle function (called by onclick)
  window.toggleTheme = function() {
    var current = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
    var next    = current === 'light' ? 'dark' : 'light';
    applyTheme(next);
    showToast((next === 'light' ? '☀️ Light Mode' : '🌙 Dark Mode') + ' enabled');
  };

  // 4. On page load — apply saved/system theme immediately
  //    (Run before DOMContentLoaded to avoid flash)
  var initialTheme = getInitialTheme();
  if (initialTheme === 'light') {
    document.documentElement.setAttribute('data-theme', 'light');
  }

  // 5. After DOM ready — sync button state
  document.addEventListener('DOMContentLoaded', function() {
    applyTheme(getInitialTheme());
  });
})();