import { useState, useEffect, useRef, useMemo } from 'react';
import { vmm } from '../../api/vmm';
import { useAuth } from '../../context/AuthContext';
import { useAmcVendors } from '../../hooks/useAmcVendors';
import {
  ATTACHMENT_MANDATORY, COMPLAINT_STEPS, PRODUCT_VENDORS, AUTO_WARRANTY_VALUES,
  getAutoWarranty, getFixedVendor, getVendorsForProduct, getAmcServiceType,
  isAmcLookupProduct, isHoDirectProduct, isFireProductName, isGensetProduct,
  isVendorOwnedProduct, norm, showsTemperatureOption, isTemperatureNature,
  getStoreAmcVendors, resolveStoreAmcVendor, catalogOptions,
} from './caseWorkflow';
import { AddableSelect, ProductSearch, WorkflowStep } from './WorkflowControls';
import { getWarrantyVendorEmail } from '../../data/warrantyVendors';

function bufStr(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'object' && v.type === 'Buffer' && Array.isArray(v.data))
    return new TextDecoder().decode(new Uint8Array(v.data));
  return String(v);
}

// The PHP API uses snake_case column names while older helpers used camelCase.
// Accept either so every detail fills regardless of the response shape.
function pick(obj, ...keys) {
  for (const k of keys) {
    const v = bufStr(obj?.[k]);
    if (v) return v;
  }
  return '';
}

function addDays(date, days) {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

function formatDate(date) {
  return date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

const emptyWf = { category: '', warranty: '', vendorQuery: '', vendorFreeText: '', noneBrand: '' };

const emptyForm = {
  storeCode: '', storeName: '', storeEmail: '', smEmail: '', fmEmail: '', hoEmail: '', vendorEmail: '', contractType: '', city: '', region: '', state: '', zone: '',
  fmName: '', managerName: '', managerMobile: '',
  asmName: '', asmMobile: '',
  employeeCode: '', employeeName: '', contactNumber: '', designation: '',
  productName: '', productShortName: '', vendorName: '', productType: '',
  natureOfComplaint: '', complaintType: '', tatDays: '',
  productLocation: '', remarks: '', attachments: [],
  source: '', emailSubject: '', callTxnId: '',
};

export default function CaseLoggingForm() {
  const { currentUser } = useAuth();
  const { rows: amcRows } = useAmcVendors();
  const [form, setForm]           = useState(emptyForm);
  const [errors, setErrors]       = useState({});
  const [storeErr, setStoreErr]   = useState('');
  const [memberErr, setMemberErr] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitErr, setSubmitErr] = useState('');
  const [escalationErr, setEscalationErr] = useState('');
  const [result, setResult]       = useState(null);
  const [noImage,   setNoImage]   = useState(false);
  const [quantity,  setQuantity]  = useState(1);
  const [unitLocations,    setUnitLocations]    = useState([]);
  const [unitNatures,      setUnitNatures]      = useState([]);
  const [results,          setResults]          = useState([]);
  const [recentComplaints, setRecentComplaints] = useState([]);
  const [loadingRecent,    setLoadingRecent]    = useState(false);
  const [autoFillNote,     setAutoFillNote]     = useState('');
  const [warrantyQty,      setWarrantyQty]      = useState(0);
  const [multipleUnits,    setMultipleUnits]    = useState(false);
  const [warrantyVendor,   setWarrantyVendor]   = useState('');
  const [showConfirm,      setShowConfirm]      = useState(false);
  const [gensetChoice,     setGensetChoice]     = useState('');
  const [resolvedTo,       setResolvedTo]       = useState([]);
  const [resolvedCc,       setResolvedCc]       = useState([]);
  const [escalationSource, setEscalationSource] = useState('');
  const [extraTo,          setExtraTo]          = useState('');
  const [extraCc,          setExtraCc]          = useState('');
  const [polishing,        setPolishing]        = useState(false);

  const [products, setProducts]   = useState([]);
  const [natures, setNatures]     = useState([]);
  const [loadingRef, setLoadingRef] = useState(true);
  const [refError, setRefError]   = useState('');
  const lookupTimer = useRef(null);

  // One smart search accepts employee code, store code or mobile number
  const [lookupQuery, setLookupQuery]     = useState('');
  const [lookupMsg, setLookupMsg]         = useState('');
  const [lookupLoading, setLookupLoading] = useState(false);
  const [showEmpReg,   setShowEmpReg]     = useState(false);
  const [empRegForm,   setEmpRegForm]     = useState({ name: '', code: '', storeCode: '', designation: '' });
  const [empRegLoading,setEmpRegLoading]  = useState(false);
  const [empRegError,  setEmpRegError]    = useState('');
  const [wf, setWf] = useState(emptyWf);

  // Mirrors used by async lookups so they can see the latest warranty/product
  // selection even if the user changes it while a network request is in flight.
  const formRef = useRef(form);
  formRef.current = form;
  const wfRef = useRef(wf);
  wfRef.current = wf;
  const amcAutoFillKeyRef = useRef('');

  const today = new Date();
  const edc   = form.tatDays ? addDays(today, Number(form.tatDays)) : null;

  // Dropdowns are driven entirely by the live SQL reference data.
  useEffect(() => {
    Promise.all([vmm.getProducts(), vmm.getNatures()])
      .then(([pRes, nRes]) => {
        setProducts(pRes.products || []);
        setNatures(nRes.natures || []);
        if (!pRes.products?.length || !nRes.natures?.length)
          setRefError('SQL reference data returned no rows — please check the API.');
      })
      .catch(() => setRefError('Unable to load dropdown data from the SQL API. Please try again.'))
      .finally(() => setLoadingRef(false));
  }, []);

  // Clear any pending debounced lookups when the form unmounts
  useEffect(() => () => {
    clearTimeout(lookupTimer.current);
  }, []);

  // Options for the interactive workflow controls, derived from the loaded reference lists
  const { categories: categoryOptions, vendors: sqlVendorOptions } = catalogOptions(products);

  // Portal-derived view state for the Complaint → Vendor steps.
  const visibleNatures   = natures.filter(n =>
    !isTemperatureNature(n.nature) || showsTemperatureOption(form.productName)
  );
  const autoWarranty     = getAutoWarranty(form.productName);
  const isFixedVendor    = !!getFixedVendor(form.productName);
  const isHoDirect       = isHoDirectProduct(form.productName);
  const isGenset         = isGensetProduct(form.productName);
  const isFireProduct    = isFireProductName(form.productName);
  const isAutoRouted     = !!autoWarranty;
  const isAmcStoreMode  = wf.warranty === 'Under AMC' && isAmcLookupProduct(form.productName) && !isAutoRouted;
  const isAmcManualMode = wf.warranty === 'Under AMC' && !isAutoRouted;
  const isBrandMode     = wf.warranty === 'Under Warranty' && !isAutoRouted;
  const isPlainVendorMode = !!wf.warranty && !isAutoRouted && !isAmcManualMode && !isBrandMode;

  // Store-wise AMC vendors come from the vmm_amc_vendors dataset.
  const amcServiceType = getAmcServiceType(form.productName);
  const storeAmcVendors = useMemo(
    () => getStoreAmcVendors(amcRows, form.storeCode, form.productName),
    [amcRows, form.storeCode, form.productName]
  );
  const storeAmcEscalationVendor = useMemo(
    () => resolveStoreAmcVendor(amcRows, form.storeCode, form.productName, form.vendorName),
    [amcRows, form.storeCode, form.productName, form.vendorName]
  );
  // Warranty master hint — only shown for Under Warranty brand mode.
  const warrantyMasterEmail = useMemo(
    () => (isBrandMode ? getWarrantyVendorEmail(form.vendorName) : ''),
    [isBrandMode, form.vendorName]
  );

  // Auto-fill the store's AMC vendor once per store/product/warranty combination.
  // The ref stops a later re-render (or a manual edit) from overwriting the agent's
  // choice, while a store, product or warranty switch triggers a fresh fill.
  useEffect(() => {
    if (!isAmcStoreMode || !storeAmcVendors.length) {
      amcAutoFillKeyRef.current = '';
      return;
    }
    const key = `${form.storeCode}|${amcServiceType}|${wf.warranty}`;
    if (amcAutoFillKeyRef.current === key) return;
    amcAutoFillKeyRef.current = key;
    setWf(w => ({ ...w, vendorQuery: '', vendorFreeText: '' }));
    setForm(f => ({ ...f, vendorName: storeAmcVendors[0] }));
  }, [isAmcStoreMode, storeAmcVendors, form.storeCode, amcServiceType, wf.warranty]);

  // "Under Warranty" uses the portal's product→brand map; "Under AMC" uses the
  // store's AMC vendor first, then the live SQL vendor list; other statuses keep
  // the full SQL list. The search box always keeps the current selection visible
  // so the <select> never goes blank mid-typing.
  const brandOptions    = getVendorsForProduct(form.productName);
  const filteredBrands  = brandOptions.filter(v =>
    !wf.vendorQuery.trim() || v.toLowerCase().includes(wf.vendorQuery.toLowerCase()) || v === form.vendorName
  );
  // AMC products must only offer the vendor(s) mapped to that service type for
  // this store. Mixing in the global product-vendor list let an AC complaint
  // show Lift/Pest vendors (and vice versa). Fall back to the full list only
  // when this store has no AMC row, so the agent can still pick/create one.
  const vendorOptions   = (isAmcStoreMode && storeAmcVendors.length)
    ? storeAmcVendors
    : sqlVendorOptions;
  const filteredVendors = vendorOptions.filter(v =>
    !wf.vendorQuery.trim() || v.toLowerCase().includes(wf.vendorQuery.toLowerCase()) || v === form.vendorName);

  // One fill routine for all three search boxes — picks camelCase or snake_case
  // field names so every detail populates whatever the API returns.
  const applyDetails = (employee, store) => {
    setForm(f => ({
      ...f,
      employeeCode:  pick(employee, 'code', 'empcode', 'employeeCode') || f.employeeCode,
      employeeName:  pick(employee, 'name', 'empname', 'employeeName') || f.employeeName,
      contactNumber: pick(employee, 'mobile', 'mobileno', 'empmobileno', 'contactNumber') || f.contactNumber,
      designation:   pick(employee, 'designation', 'empdesignation') || f.designation,
      storeCode:     pick(store, 'code', 'storecode') || pick(employee, 'storeCode', 'storecode') || f.storeCode,
      storeName:     pick(store, 'name', 'storename') || pick(employee, 'storeName', 'storename') || f.storeName,
      storeEmail:    pick(store, 'email', 'storeemail') || f.storeEmail,
      city:          pick(store, 'city', 'fmcity') || f.city,
      region:        pick(store, 'region', 'regionname') || f.region,
      state:         pick(store, 'state', 'statename') || f.state,
      zone:          pick(store, 'zone') || f.zone,
      fmName:        pick(store, 'fmName', 'fmname') || f.fmName,
      fmEmail:       pick(store, 'fmEmail', 'fmemail') || f.fmEmail,
      fmMobile:      pick(store, 'fmMobile', 'fmmobileno') || f.fmMobile,
      managerName:   pick(store, 'managerName', 'managername') || f.managerName,
      managerMobile: pick(store, 'managerMobile', 'managermobileno') || f.managerMobile,
      asmName:       pick(store, 'asmName', 'asmname') || f.asmName,
      asmMobile:     pick(store, 'asmMobile', 'asmmobileno') || f.asmMobile,
    }));
  };

  // Fetch the complete store record for a store code discovered via employee/phone.
  const enrichStore = async (storeCode) => {
    if (!storeCode) return;
    try {
      const sr = await vmm.lookupStore(storeCode);
      if (sr?.store) applyDetails(null, sr.store);
    } catch { /* store enrichment is best-effort */ }
  };

  // Each helper returns true when a record was found so the smart search can
  // try the remaining identifier types when the first guess misses.
  const tryEmployee = async (code) => {
    const res = await vmm.lookupEmployee(code);
    const e = res?.employee;
    if (!e) return false;
    applyDetails(e, null);
    let storeCode = pick(e, 'storeCode', 'storecode');
    if (storeCode) await enrichStore(storeCode);
    const finalStore = storeCode || form.storeCode;
    if (finalStore) fetchRecentComplaints(finalStore);
    setLookupMsg(`✓ ${pick(e, 'name')} · ${pick(e, 'code')} · ${storeCode || ''} — details filled`);
    return true;
  };

  const tryStore = async (code) => {
    const res = await vmm.lookupStore(code);
    const s = res?.store;
    if (!s) return false;
    applyDetails(null, s);
    setForm(f => ({ ...f, smEmail: pick(s, 'smEmail', 'email', 'storeemail') || f.smEmail }));
    const storeCode = pick(s, 'code', 'storecode') || code;
    fetchRecentComplaints(storeCode);
    setLookupMsg(`✓ ${pick(s, 'name', 'storename')} · ${storeCode} — details filled`);
    return true;
  };

  const tryPhone = async (mobile) => {
    let employee = null, store = null;
    try {
      const r = await vmm.lookupCaller(mobile);
      employee = r?.employee || null;
      store = r?.store || null;
    } catch { /* fall back to the employee-by-mobile lookup */ }
    if (!employee) {
      const r = await vmm.lookupEmployeeByMobile(mobile);
      employee = r?.employee || null;
    }
    if (!employee && !store) return false;

    const employeeStore = pick(employee, 'storeCode', 'storecode');
    applyDetails(employee, employeeStore ? null : store);
    const storeCode = employeeStore || pick(store, 'code', 'storecode') || pick(store, 'storeCode');
    if (storeCode) { await enrichStore(storeCode); fetchRecentComplaints(storeCode); }
    setLookupMsg(`✓ ${mobile} · ${pick(employee, 'name') || storeCode} — details filled`);
    return true;
  };

  // One input handles all three identifiers — detect by shape, then fall back
  // to the other lookup types if the first guess does not match.
  const runSmartLookup = async (raw) => {
    const q = String(raw || '').trim();
    if (!q) { setLookupMsg('Enter an employee code, store code or 10-digit mobile.'); return; }
    setLookupLoading(true);
    setLookupMsg('');
    setMemberErr('');
    setStoreErr('');
    setAutoFillNote('');

    const digits = q.replace(/\D/g, '');
    const candidates = /^\d{10}$/.test(q) ? ['phone', 'employee', 'store']
                     : /^\d+$/.test(q)    ? ['employee', 'phone', 'store']
                     :                      ['store', 'employee', 'phone'];
    let matched = false;
    for (const kind of candidates) {
      try {
        const ok = kind === 'employee' ? await tryEmployee(q)
                 : kind === 'phone'    ? await tryPhone(digits)
                 :                       await tryStore(q);
        if (ok) { matched = true; break; }
      } catch { /* try the next identifier type */ }
    }
    if (!matched) setLookupMsg('No matching employee, store or mobile found. Please check the value.');
    setLookupLoading(false);
  };

  const handleEmpRegister = async () => {
    setEmpRegError('');
    if (!empRegForm.name.trim() || !empRegForm.code.trim() || !empRegForm.storeCode.trim() || !lookupQuery.trim()) {
      setEmpRegError('Name, Employee Code, Store Code and mobile/code are required'); return;
    }
    setEmpRegLoading(true);
    try {
      const mobile = /^\d{10}$/.test(lookupQuery.replace(/\D/g,'')) ? lookupQuery.replace(/\D/g,'') : '';
      await vmm.addEmployee({ name: empRegForm.name.trim(), code: empRegForm.code.trim().toUpperCase(), mobile, storeCode: empRegForm.storeCode.trim().toUpperCase(), designation: empRegForm.designation });
      setShowEmpReg(false);
      setEmpRegForm({ name: '', code: '', storeCode: '', designation: '' });
      await runSmartLookup(mobile || empRegForm.code.trim().toUpperCase());
    } catch (err) {
      setEmpRegError(err.message || 'Could not register employee');
    } finally {
      setEmpRegLoading(false);
    }
  };


  const fetchRecentComplaints = async (storeCode) => {
    setLoadingRecent(true);
    setRecentComplaints([]);
    setAutoFillNote('');
    try {
      const res = await vmm.getRecentComplaints(storeCode);
      const list = res.complaints || [];
      setRecentComplaints(list.map(c => ({
        ...c,
        complaintno:     bufStr(c.complaintno),
        empname:         bufStr(c.empname),
        empcode:         bufStr(c.empcode || c.empCode),
        productname:     bufStr(c.productname),
        natureofproblem: bufStr(c.natureofproblem),
        typeofcomplaint: bufStr(c.typeofcomplaint),
        status:          bufStr(c.status || c.current_status),
      })));

      // Auto-fill empty fields from the store's latest SQL complaint.
      // The search row carries employee/TAT data; the detail row carries location/remarks.
      if (list.length) {
        try {
          const latest    = list[0];
          const latestNo  = bufStr(latest.complaintno);
          const detailRes = await vmm.getComplaint(latestNo);
          const c         = detailRes?.complaint || {};
          const productName = bufStr(c.productname || latest.productname);
          const natureName  = bufStr(c.natureofproblem || latest.natureofproblem);
          const natureMeta  = natures.find(n => norm(n.nature) === norm(natureName));
          const productMeta = products.find(p => norm(p.name) === norm(productName));
          const category    = productMeta?.category || bufStr(latest.producttype) || '';
          // AMC, genset, fire and HO-direct products own the vendor field —
          // never seed it from the previous complaint, or a slow response can
          // overwrite the portal-routed value.
          const vendorOwned = isVendorOwnedProduct(productName) || isVendorOwnedProduct(formRef.current.productName);
          const rawTat      = parseInt(String(bufStr(latest.tat || c.tat) || ''), 10);
          const fallbackTat = Number.isFinite(rawTat) ? rawTat : '';

          // SQL complaint rows carry the employee mobile but not the code —
          // resolve the registered employee so every employee field fills too.
          let complaintEmployee = null;
          const complaintMobile = bufStr(latest.empmobileno);
          if (!form.employeeCode && complaintMobile) {
            try {
              const er = await vmm.lookupEmployeeByMobile(complaintMobile);
              complaintEmployee = er?.employee || null;
            } catch { /* employee resolution is best-effort */ }
          }

          setForm(f => {
            const next = {
              ...f,
              employeeCode:      f.employeeCode      || bufStr(complaintEmployee?.code || latest.empcode) || '',
              employeeName:      f.employeeName      || bufStr(complaintEmployee?.name || latest.empname) || '',
              contactNumber:     f.contactNumber     || bufStr(complaintMobile) || '',
              designation:       f.designation       || pick(complaintEmployee, 'designation') || '',
              productName:        f.productName        || productName || '',
              productShortName:   f.productShortName   || bufStr(c.productmodel) || '',
              productType:        f.productType        || category || '',
              vendorName:         vendorOwned ? f.vendorName : (f.vendorName || bufStr(c.vendorname || latest.vendorname) || ''),
              natureOfComplaint:  f.natureOfComplaint  || natureName || '',
              complaintType:      f.complaintType      || natureMeta?.type || bufStr(c.typeofcomplaint || latest.typeofcomplaint) || '',
              tatDays:            f.tatDays !== '' && f.tatDays != null ? f.tatDays : (natureMeta?.tatDays ?? fallbackTat),
              productLocation:    f.productLocation    || bufStr(c.productlocation) || '',
              remarks:            f.remarks            || bufStr(c.remarks || c.description) || '',
            };
            // Portal rule: temperature nature is AC / Server Room AC only.
            if (!showsTemperatureOption(next.productName) && isTemperatureNature(next.natureOfComplaint)) {
              next.natureOfComplaint = '';
              next.complaintType = '';
              next.tatDays = '';
            }
            return next;
          });
          setWf(w => ({ ...w, category: w.category || category }));
          setAutoFillNote(`Form auto-filled from last SQL complaint ${latestNo} — please review before submitting.`);
        } catch { /* auto-fill is best-effort */ }
      }
    } catch { setRecentComplaints([]); }
    finally { setLoadingRecent(false); }
  };

  // New natures are saved to the master sheet immediately, so they appear in
  // Settings, email parsing and reports. The inline list updates even if the
  // sync service is unreachable.
  const addCustomNature = async (nature) => {
    const name = String(nature || '').trim();
    if (!name) return;
    setNatures(prev => prev.some(n => norm(n.nature) === norm(name))
      ? prev
      : [...prev, { nature: name, type: 'Repair', tatDays: null }]);
    try {
      await vmm.saveMasterRow('Nature', 'create', { nature: name, type: 'Repair', tatDays: null });
    } catch { /* keep the value in the local list */ }
  };

  const handleNatureChange = (value) => {
    const nature = natures.find(n => n.nature === value);
    setForm(f => ({
      ...f,
      natureOfComplaint: value,
      complaintType:     nature?.type || (value ? 'Repair' : ''),
      tatDays:           nature ? (nature.tatDays ?? '') : (value ? 7 : ''),
    }));
  };

  const polishRemarks = async () => {
    if (!form.remarks.trim()) return;
    setPolishing(true);
    try {
      const res = await vmm.polishRemarks(form.remarks);
      if (res?.success && res.polishedText)
        setForm(f => ({ ...f, remarks: res.polishedText }));
    } catch { /* keep the original text if polishing is unavailable */ }
    finally { setPolishing(false); }
  };

  const validate = () => {
    const e = {};
    if (!form.storeCode || !form.storeName)                  e.storeCode      = 'Valid store code is required';
    if (!form.employeeCode || !form.employeeName)            e.employeeCode   = 'Valid registered employee code is required';
    if (!form.contactNumber || !/^\d{10}$/.test(form.contactNumber)) e.contactNumber = 'Valid 10-digit contact number required';
    if (!form.productName)                                   e.productName    = 'Select a product';
    if (!form.natureOfComplaint)                             e.natureOfComplaint = 'Select nature of complaint';
    if (!autoWarranty && !wf.warranty)                        e.warranty       = 'Select warranty / AMC status';
    if ((isBrandMode || isGenset || isAmcManualMode || isPlainVendorMode) && !form.vendorName)
      e.vendor = isBrandMode ? 'Select a brand (or choose None of the above)'
               : isAmcManualMode ? 'Select or enter the AMC vendor'
               : 'Enter the vendor name';
    if (!multipleUnits && !form.productLocation.trim())       e.productLocation = 'Product location is required';
    if (!form.remarks.trim())                                e.remarks         = 'Complaint description is required';
    if (ATTACHMENT_MANDATORY.includes(form.complaintType) && form.attachments.length === 0 && !noImage)
      e.attachments = `At least 1 attachment is mandatory for ${form.complaintType} complaints (or check "No image available")`;
    return e;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const errs = validate();
    if (Object.keys(errs).length) { setErrors(errs); return; }
    setErrors({});
    // Resolve escalation recipients so user can preview/edit in confirm modal
    try {
      const resolved = vmm.resolveEscalationRecipients({
        storeCode:  form.storeCode,
        storeEmail: form.storeEmail,
        storeName:  form.storeName,
        clientEmail: form.smEmail || form.storeEmail || '',
        clientName:  form.employeeName  || form.storeName  || '',
        fmEmail:    form.fmEmail,
        fmName:     form.fmName,
        vendorName: form.vendorName,
        productName: form.productName,
        storeState: form.state,
        storeCity:  form.city,
        warrantyStatus: wf.warranty,
        manualVendorEmail: form.vendorEmail || '',
        amcVendorEmail:    storeAmcEscalationVendor?.email || '',
        amcVendorName:     storeAmcEscalationVendor?.name || '',
        amcVendorSource:   storeAmcEscalationVendor?.source || '',
      });
      setResolvedTo(resolved.toAddresses || []);
      setResolvedCc(resolved.ccAddresses || []);
      setEscalationSource(resolved.vendorSource || '');
    } catch { setResolvedTo([]); setResolvedCc([]); setEscalationSource(''); }
    setShowConfirm(true);
  };

  const doSubmit = async () => {
    setShowConfirm(false);
    setSubmitErr('');
    setEscalationErr('');
    setSubmitting(true);
    const payload = {
      storeCode:         form.storeCode,
      storeName:         form.storeName,
      city:              form.city,
      region:            form.region,
      state:             form.state,
      zone:              form.zone,
      storeEmail:        form.storeEmail,
      fmName:            form.fmName,
      managerName:       form.managerName,
      managerMobile:     form.managerMobile,
      asmName:           form.asmName,
      asmMobile:         form.asmMobile,
      employeeCode:      form.employeeCode,
      employeeName:      form.employeeName,
      contactNumber:     form.contactNumber,
      designation:       form.designation,
      productName:       form.productName,
      productShortName:  form.productShortName,
      vendorName:        form.vendorName,
      productType:       form.productType,
      natureOfComplaint: form.natureOfComplaint,
      complaintType:     form.complaintType,
      warrantyStatus:    wf.warranty,
      tatDays:           form.tatDays,
      productLocation:   form.productLocation,
      remarks:           wf.noneBrand ? `Brand info: ${wf.noneBrand}. ${form.remarks}` : form.remarks,
      source:            form.source,
      emailSubject:      form.emailSubject,
      callTxnId:         form.callTxnId,
      uid: currentUser?.id ?? 1,
      agentName: currentUser?.name || '',
    };
    try {
      const qty    = Math.max(1, Math.min(quantity, 20));
      const wQty   = Math.max(0, Math.min(warrantyQty, qty));
      const baseRem = wf.noneBrand ? `Brand info: ${wf.noneBrand}. ${form.remarks}` : form.remarks;
      const wVendor = warrantyVendor || form.vendorName;

      const unitLoc = (i) => (unitLocations[i] || '').trim() || (multipleUnits ? '' : form.productLocation) || '';

      const buildLines = (fromIdx, toIdx, markW) => Array.from({ length: toIdx - fromIdx }, (_, j) => {
        const idx = fromIdx + j;
        const loc = unitLoc(idx);
        const nat = (unitNatures[idx] || '').trim();
        let line  = `Unit ${idx + 1}`;
        if (loc) line += ` (${loc})`;
        if (nat) line += `: ${nat}`;
        if (markW) line += ' [Warranty]';
        return line;
      });

      const emailBase = {
        storeCode:         form.storeCode,
        storeName:         form.storeName,
        storeEmail:        form.storeEmail        || '',
        fmName:            form.fmName            || '',
        fmEmail:           form.fmEmail           || '',
        productName:       form.productName        || '',
        natureOfComplaint: form.natureOfComplaint  || '',
        storeState:        form.state              || '',
        storeCity:         form.city               || '',
        extraToEmails: extraTo.split(/[;,]/).map(s => s.trim()).filter(Boolean),
        extraCcEmails: extraCc.split(/[;,]/).map(s => s.trim()).filter(Boolean),
      };

      const isSplit       = wQty > 0 && wQty < qty;
      const isAllWarranty = wQty > 0 && wQty === qty;
      const amcQty        = qty - wQty;

      if (isSplit) {
        // --- 2 complaints: AMC units (0..amcQty-1) + Warranty units (amcQty..qty-1) ---
        const amcLines  = buildLines(0, amcQty, false);
        const amcDetails = `${amcQty} AMC AC unit${amcQty !== 1 ? 's' : ''} reported. ${amcLines.join('. ')}.`;
        const amcRemarks = amcDetails + (baseRem ? ` — ${baseRem}` : '');
        const firstAmcLoc = unitLoc(0) || form.productLocation;
        const amcLoc = amcQty > 1 ? `${amcQty} AMC units` : firstAmcLoc;

        const wLines   = buildLines(amcQty, qty, true);
        const wDetails  = `${wQty} Warranty AC unit${wQty !== 1 ? 's' : ''} reported. ${wLines.join('. ')}.`;
        const wRemarks  = wDetails + (baseRem ? ` — ${baseRem}` : '');
        const firstWLoc = unitLoc(amcQty) || form.productLocation;
        const wLoc = wQty > 1 ? `${wQty} Warranty units` : firstWLoc;

        const [amcRes, wRes] = await Promise.all([
          vmm.logComplaint({ ...payload, vendorName: form.vendorName, warrantyStatus: wf.warranty,     remarks: amcRemarks, productLocation: amcLoc }),
          vmm.logComplaint({ ...payload, vendorName: wVendor,         warrantyStatus: 'Under Warranty', remarks: wRemarks,   productLocation: wLoc  }),
        ]);

        if (!amcRes.success) { setSubmitErr(amcRes.message || 'AMC complaint logging failed');      setSubmitting(false); return; }
        if (!wRes.success)   { setSubmitErr(wRes.message   || 'Warranty complaint logging failed'); setSubmitting(false); return; }

        vmm.sendEscalationEmail({ ...emailBase, vendorName: form.vendorName, complaints: [{
          complaintno: amcRes.complaintno, productLocation: amcLoc,
          natureOfProblem: form.natureOfComplaint || '', edcDate: amcRes.edcDate, description: amcRemarks,
        }] }).catch(() => {});
        vmm.sendEscalationEmail({ ...emailBase, vendorName: wVendor, complaints: [{
          complaintno: wRes.complaintno, productLocation: wLoc,
          natureOfProblem: form.natureOfComplaint || '', edcDate: wRes.edcDate, description: wRemarks,
        }] }).catch(() => {});

        setResults([
          { ...amcRes, productLocation: amcLoc, _label: 'AMC' },
          { ...wRes,   productLocation: wLoc,   _label: 'Warranty' },
        ]);
        setResult({ ...amcRes, productLocation: amcLoc });
        setSubmitted(true);

      } else {
        // --- 1 complaint (all AMC, or all Warranty) ---
        let unitDetails = '';
        if (qty > 1 || unitLocations.some(l => l?.trim()) || unitNatures.some(n => n?.trim())) {
          const lines = Array.from({ length: qty }, (_, i) => {
            const loc = unitLoc(i);
            const nat = (unitNatures[i] || '').trim();
            let line  = `Unit ${i + 1}`;
            if (loc) line += ` (${loc})`;
            if (nat) line += `: ${nat}`;
            if (isAllWarranty) line += ' [Warranty]';
            return line;
          });
          unitDetails = `${qty} AC unit${qty > 1 ? 's' : ''} reported. ${lines.join('. ')}.`;
        }

        const fullRemarks  = unitDetails ? (unitDetails + (baseRem ? ` — ${baseRem}` : '')) : baseRem;
        const firstUnitLoc = unitLoc(0) || form.productLocation;

        const singlePayload = {
          ...payload,
          vendorName:      isAllWarranty ? wVendor : form.vendorName,
          warrantyStatus:  isAllWarranty ? 'Under Warranty' : wf.warranty,
          remarks:         fullRemarks,
          productLocation: qty > 1 ? `${qty} units` : (firstUnitLoc || form.productLocation),
        };

        const res = await vmm.logComplaint(singlePayload);
        if (!res.success) { setSubmitErr(res.message || 'Logging failed'); setSubmitting(false); return; }

        const singleResult = { ...res, productLocation: singlePayload.productLocation };
        const allResults = [singleResult];

        vmm.sendEscalationEmail({
          storeCode:        form.storeCode,
          storeName:        form.storeName,
          storeEmail:       form.storeEmail       || '',
          clientEmail:      form.smEmail || form.storeEmail || '',
          clientName:       form.employeeName  || form.storeName  || '',
          fmName:           form.fmName           || '',
          fmEmail:          form.fmEmail          || '',
          vendorName:       form.vendorName        || '',
          productName:      form.productName       || '',
          natureOfComplaint: form.natureOfComplaint || '',
          warrantyStatus:   wf.warranty             || '',
          storeState:       form.state             || '',
          storeCity:        form.city              || '',
          manualVendorEmail: form.vendorEmail      || '',
          amcVendorEmail:    storeAmcEscalationVendor?.email  || '',
          amcVendorName:     storeAmcEscalationVendor?.name   || '',
          amcVendorSource:   storeAmcEscalationVendor?.source || '',
          complaints: allResults.map(r => ({
            complaintno:     r.complaintno,
            productLocation: r.productLocation,
            natureOfProblem: r._nature        || '',
            edcDate:         r.edcDate,
            description:     form.remarks     || '',
          })),
          extraToEmails: extraTo.split(/[;,]/).map(s => s.trim()).filter(Boolean),
          extraCcEmails: extraCc.split(/[;,]/).map(s => s.trim()).filter(Boolean),
        }).catch(err => {
          console.error('Escalation email failed:', err);
          setEscalationErr(err?.message || 'Escalation email could not be sent');
        });
        setResults(allResults);
        setResult(allResults[0]);
        setSubmitted(true);
      }
    } catch (err) {
      setSubmitErr('Could not reach server. Please check your connection and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReset = () => {
    setForm(emptyForm);
    setErrors({});
    setStoreErr('');
    setMemberErr('');
    setSubmitted(false);
    setResult(null);
    setResults([]);
    setSubmitErr('');
    setEscalationErr('');
    setNoImage(false);
    setQuantity(1);
    setWarrantyQty(0);
    setMultipleUnits(false);
    setWarrantyVendor('');
    setUnitLocations([]);
    setUnitNatures([]);
    setRecentComplaints([]);
    setWf(emptyWf);
    wfRef.current = emptyWf;
    setGensetChoice('');
    setLookupQuery('');
    setLookupMsg('');
    setAutoFillNote('');
    setExtraTo('');
    setExtraCc('');
    setPolishing(false);
    setResolvedTo([]);
    setResolvedCc([]);
  };

  // AC/HVAC product detection — quantity and warranty only apply to these
  const isAcProduct = norm(form.productName) === 'ac';

  // Duplicate warning — same product logged for this store within recent complaints
  const duplicateWarning = recentComplaints.find(c =>
    c.productname && form.productName &&
    c.productname.toLowerCase() === form.productName.toLowerCase() &&
    new Date(c.created) > new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
  );

  if (submitted && result) {
    return (
      <div className="success-wrap">
        <div className="success-card">
          <div className="success-check">✓</div>
          <h2>Case Logged Successfully</h2>
          {results.length > 1 ? (
            <>
              <p style={{ fontSize: 14, color: '#6d28d9', marginBottom: 8 }}>2 complaints logged (AMC + Warranty)</p>
              {results.map((r, idx) => (
                <div key={idx} style={{ marginBottom: 8 }}>
                  <p className="case-id-label">{r._label} Case ID</p>
                  <p className="case-id-value">{r.complaintno}</p>
                </div>
              ))}
            </>
          ) : (
            <>
              <p className="case-id-label">Case ID</p>
              <p className="case-id-value">{result.complaintno}</p>
              {quantity > 1 && (
                <p style={{ fontSize: 13, color: '#6d28d9', background: '#ede9fe', borderRadius: 8, padding: '6px 14px', display: 'inline-block', marginBottom: 8 }}>
                  {quantity} AC units covered under this complaint
                </p>
              )}
            </>
          )}

          <div className="success-grid">
            <div><span>Store</span><strong>{form.storeName}</strong></div>
            <div><span>Complainant</span><strong>{form.employeeName}</strong></div>
            <div><span>Product</span><strong>{form.productName}</strong></div>
            <div><span>Complaint Type</span><strong>{form.complaintType}</strong></div>
            <div><span>TAT</span><strong>{form.tatDays} day{form.tatDays > 1 ? 's' : ''}</strong></div>
            <div><span>Expected Closure</span><strong>{result.edcDate || (edc ? formatDate(edc) : '-')}</strong></div>
          </div>
          {escalationErr ? (
            <div className="alert-banner" style={{ marginBottom: 8 }}>
              ⚠ Cases logged, but the escalation email failed: {escalationErr}. Use Resend Escalation from the Email Inbox.
            </div>
          ) : (
            <p className="escalation-note">
              {results.length > 1
                ? `1 escalation email sent with all ${results.length} units.`
                : 'Escalation email has been triggered automatically.'}
            </p>
          )}
          <button className="btn-primary" onClick={handleReset}>Log New Case</button>
        </div>
      </div>
    );
  }

  return (
    <div className="form-page">
      <div className="form-heading">
        <div>
          <h2>New Case</h2>
          <p>Facility Complaint — VMM</p>
        </div>
        <span className="draft-badge">Draft</span>
      </div>

      {/* Confirmation modal — shown before actual submission */}
      {showConfirm && (
        <div className="clf-confirm-overlay" onClick={() => setShowConfirm(false)}>
          <div className="clf-confirm-modal" onClick={e => e.stopPropagation()}>
            <div className="clf-confirm-title">Confirm before logging</div>
            <div className="clf-confirm-subtitle">Verify all details are correct:</div>

            {/* Duplicate warning */}
            {duplicateWarning && (
              <div className="clf-dup-warn">
                ⚠ Similar complaint already exists for this store:<br/>
                <strong>{duplicateWarning.complaintno || `#${duplicateWarning.complaintid}`}</strong> — {duplicateWarning.productname} ({new Date(duplicateWarning.created).toLocaleDateString('en-IN')})
                <br/><span style={{ fontSize: 11 }}>Confirm only if this is a NEW complaint for a different unit.</span>
              </div>
            )}

            {/* WIP warning — check if same product/store is in WIP */}
            <div className="clf-confirm-grid">
              {[
                { label: 'Store',           val: `${form.storeCode} — ${form.storeName}` },
                { label: 'Employee',        val: `${form.employeeCode} — ${form.employeeName}` },
                { label: 'Contact',         val: form.contactNumber },
                { label: 'Product',         val: form.productName },
                { label: 'Warranty',        val: wf.warranty },
                { label: 'Vendor',          val: form.vendorName },
                { label: 'Nature',          val: form.natureOfComplaint },
                { label: 'Type / TAT',      val: `${form.complaintType} · ${form.tatDays}d` },
                { label: 'Location',        val: form.productLocation },
                { label: 'Units', val: isAcProduct && quantity > 1
                  ? (warrantyQty > 0 && warrantyQty < quantity
                    ? `${quantity} ACs → 2 complaints (${quantity - warrantyQty} AMC + ${warrantyQty} Warranty)`
                    : warrantyQty === quantity
                    ? `${quantity} ACs — all Warranty (1 complaint)`
                    : `${quantity} AC units (1 complaint)`)
                  : (isAcProduct ? '1 AC unit' : '—') },
              ].map(({ label, val }) => (
                <div key={label} className="clf-confirm-row">
                  <span className="clf-confirm-label">{label}</span>
                  <span className="clf-confirm-val">{val || '—'}</span>
                </div>
              ))}
            </div>
            {/* Escalation email recipients preview + extra To/CC */}
            <div className="clf-email-section">
              <div className="clf-email-section-title">Escalation Email</div>

              <div className="clf-recip-row">
                <span className="clf-recip-label">To</span>
                <div className="clf-recip-tags">
                  {resolvedTo.length > 0
                    ? resolvedTo.map((r, i) => (
                        <span key={i} className="clf-recip-tag clf-recip-tag-to" title={r.emailAddress.address}>
                          {r.emailAddress.name ? `${r.emailAddress.name} · ${r.emailAddress.address}` : r.emailAddress.address}
                        </span>
                      ))
                    : <span className="clf-recip-none">No recipient resolved — add one below</span>
                  }
                </div>
              </div>

              <div className="clf-recip-row">
                <span className="clf-recip-label">CC</span>
                <div className="clf-recip-tags">
                  {resolvedCc.length > 0
                    ? resolvedCc.map((r, i) => (
                        <span key={i} className="clf-recip-tag clf-recip-tag-cc" title={r.emailAddress.address}>
                          {r.emailAddress.name ? `${r.emailAddress.name} · ${r.emailAddress.address}` : r.emailAddress.address}
                        </span>
                      ))
                    : <span className="clf-recip-none">None</span>
                  }
                </div>
              </div>

              <div className="clf-recip-row">
                <span className="clf-recip-label">Route</span>
                <div className="clf-recip-tags">
                  <span className="clf-recip-tag">
                    {escalationSource || (resolvedTo.length ? 'Manual / OEM vendor' : 'FM fallback')}
                  </span>
                </div>
              </div>

              <div className="clf-recip-row clf-recip-extra">
                <span className="clf-recip-label">+ Add To</span>
                <input
                  type="text"
                  className="clf-extra-input"
                  placeholder="email1@domain.com, email2@domain.com"
                  value={extraTo}
                  onChange={e => setExtraTo(e.target.value)}
                />
              </div>

              <div className="clf-recip-row clf-recip-extra">
                <span className="clf-recip-label">+ Add CC</span>
                <input
                  type="text"
                  className="clf-extra-input"
                  placeholder="email1@domain.com, email2@domain.com"
                  value={extraCc}
                  onChange={e => setExtraCc(e.target.value)}
                />
              </div>
            </div>

            <div className="clf-confirm-actions">
              <button type="button" className="clf-confirm-cancel" onClick={() => setShowConfirm(false)}>Go Back &amp; Edit</button>
              <button type="button" className="clf-confirm-ok" onClick={doSubmit}>
                Confirm — Log Case
              </button>
            </div>
          </div>
        </div>
      )}

      {submitErr && <div className="alert-banner" style={{ marginBottom: 8 }}>⚠ {submitErr}</div>}

      <form onSubmit={handleSubmit} noValidate>

        {/* ── Search Bar ── */}
        <div className="search-card">
          <div className="search-card-title">
            Identify Complainant &amp; Store
            <span className="search-card-sub">Both store and employee details are required to log a complaint</span>
          </div>
          <div className="search-bar-row">

            {/* One smart search box for all three identifiers */}
            <div className="search-block search-block-single">
              <label className="search-label">
                Employee Code / Store Code / Phone No
                <span className="search-badge recommended">Smart search</span>
                {(form.employeeName || form.storeName) && <span className="search-badge filled">✓ Filled</span>}
                {!form.employeeName && !form.storeName && (errors.employeeCode || errors.storeCode) && (
                  <span className="search-badge missing">Required</span>
                )}
              </label>
              <div className="search-input-wrap">
                <input
                  type="text"
                  className={`search-input ${lookupMsg && !lookupMsg.startsWith('✓') ? 'err' : (form.employeeName || form.storeName) ? 'filled' : ''}`}
                  placeholder="Enter employee code, store code or 10-digit mobile"
                  value={lookupQuery}
                  onChange={e => {
                    const val = e.target.value;
                    setLookupQuery(val);
                    setLookupMsg('');
                    setForm(f => ({ ...f, employeeName: '', storeName: '', contactNumber: '' }));
                    clearTimeout(lookupTimer.current);
                    if (val.trim().length >= 4) lookupTimer.current = setTimeout(() => runSmartLookup(val), 600);
                  }}
                  onKeyDown={e => e.key === 'Enter' && (e.preventDefault(), runSmartLookup(lookupQuery))}
                />
                <button type="button" className="search-btn" onClick={() => runSmartLookup(lookupQuery)} disabled={lookupLoading}>
                  {lookupLoading ? 'Searching…' : 'Search'}
                </button>
              </div>
              {lookupMsg && (
                <p className="search-err" style={{ color: lookupMsg.startsWith('✓') ? '#15803d' : '#b91c1c' }}>{lookupMsg}</p>
              )}
              {lookupMsg && !lookupMsg.startsWith('✓') && !showEmpReg && (
                <button type="button" onClick={() => { setShowEmpReg(true); setEmpRegError(''); }} style={{ marginTop: 6, padding: '5px 12px', border: '1px solid #7c3aed', borderRadius: 6, background: '#fff', color: '#7c3aed', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                  + Register New Employee
                </button>
              )}
              {showEmpReg && (
                <div style={{ marginTop: 10, padding: '12px 14px', border: '1px solid #e2e8f0', borderRadius: 8, background: '#f8fafc', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: '#1e293b' }}>Register New Employee</div>
                  <input style={{ padding: '6px 10px', border: '1.5px solid #e2e8f0', borderRadius: 6, fontSize: 12, outline: 'none' }} placeholder="Employee Name *" value={empRegForm.name} onChange={e => setEmpRegForm(f => ({ ...f, name: e.target.value }))} />
                  <input style={{ padding: '6px 10px', border: '1.5px solid #e2e8f0', borderRadius: 6, fontSize: 12, outline: 'none' }} placeholder="Employee Code *" value={empRegForm.code} onChange={e => setEmpRegForm(f => ({ ...f, code: e.target.value.toUpperCase() }))} />
                  <input style={{ padding: '6px 10px', border: '1.5px solid #e2e8f0', borderRadius: 6, fontSize: 12, outline: 'none' }} placeholder="Store Code *" value={empRegForm.storeCode} onChange={e => setEmpRegForm(f => ({ ...f, storeCode: e.target.value.toUpperCase() }))} />
                  <select style={{ padding: '6px 10px', border: '1.5px solid #e2e8f0', borderRadius: 6, fontSize: 12, background: '#fff' }} value={empRegForm.designation} onChange={e => setEmpRegForm(f => ({ ...f, designation: e.target.value }))}>
                    <option value="">Designation (optional)</option>
                    <option value="SM">SM</option>
                    <option value="ASM">ASM</option>
                    <option value="Staff">Staff</option>
                    <option value="Security">Security</option>
                    <option value="Other">Other</option>
                  </select>
                  {empRegError && <div style={{ fontSize: 11, color: '#dc2626', background: '#fef2f2', padding: '5px 8px', borderRadius: 5 }}>{empRegError}</div>}
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="button" onClick={() => { setShowEmpReg(false); setEmpRegError(''); }} style={{ flex: 1, padding: '6px', border: '1px solid #e2e8f0', borderRadius: 6, background: '#fff', color: '#64748b', fontSize: 12, cursor: 'pointer' }}>Cancel</button>
                    <button type="button" onClick={handleEmpRegister} disabled={empRegLoading} style={{ flex: 2, padding: '6px', border: 'none', borderRadius: 6, background: '#7c3aed', color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer', opacity: empRegLoading ? .6 : 1 }}>
                      {empRegLoading ? 'Registering…' : 'Register & Fill'}
                    </button>
                  </div>
                </div>
              )}
              {(errors.employeeCode || errors.storeCode || memberErr || storeErr) && (
                <p className="search-err">{errors.employeeCode || errors.storeCode || memberErr || storeErr}</p>
              )}
              <p className="search-hint">One search fills employee, store and complaint details automatically</p>
            </div>

          </div>

          {/* Inline warning when store filled but complainant still missing */}
          {form.storeName && !form.employeeName && (
            <div className="search-warning">
              ⚠ Store found — search again with the employee code or mobile to fill complainant details.
            </div>
          )}
        </div>

        {/* ── Confirmation Card ── */}
        {(form.storeName || form.employeeName) && (
          <div className="confirm-card">
            <div className="confirm-sections">

              {form.storeName && (
                <div className="confirm-section">
                  <div className="confirm-section-title">Store Details</div>
                  <div className="confirm-grid">
                    <div className="confirm-item">
                      <span>Store Code</span>
                      <strong>{form.storeCode}</strong>
                    </div>
                    <div className="confirm-item">
                      <span>Store Name</span>
                      <strong>{form.storeName}</strong>
                    </div>
                    <div className="confirm-item">
                      <span>City</span>
                      <strong>{form.city || '—'}</strong>
                    </div>
                    <div className="confirm-item">
                      <span>Region / Zone</span>
                      <strong>{[form.region, form.zone].filter(Boolean).join(' · ') || '—'}</strong>
                    </div>
                    <div className="confirm-item">
                      <span>State</span>
                      <strong>{form.state || '—'}</strong>
                    </div>
                    <div className="confirm-item">
                      <span>FM Name</span>
                      <strong>{form.fmName || '—'}</strong>
                    </div>
                    {form.managerName && (
                      <div className="confirm-item">
                        <span>Manager</span>
                        <strong>{form.managerName}</strong>
                      </div>
                    )}
                    {form.asmName && (
                      <div className="confirm-item">
                        <span>ASM</span>
                        <strong>{form.asmName}</strong>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {form.employeeName && (
                <div className="confirm-section">
                  <div className="confirm-section-title">Complainant Details</div>
                  <div className="confirm-grid">
                    <div className="confirm-item">
                      <span>Employee Code</span>
                      <strong>{form.employeeCode}</strong>
                    </div>
                    <div className="confirm-item">
                      <span>Employee Name</span>
                      <strong>{form.employeeName}</strong>
                    </div>
                    {form.designation && (
                      <div className="confirm-item">
                        <span>Designation</span>
                        <strong>{form.designation}</strong>
                      </div>
                    )}
                    <div className="confirm-item confirm-item-input">
                      <span>Contact Number <span className="req">*</span></span>
                      <input
                        type="text"
                        placeholder="10-digit mobile"
                        value={form.contactNumber}
                        maxLength={10}
                        onChange={e => setForm(f => ({ ...f, contactNumber: e.target.value }))}
                        className={errors.contactNumber ? 'err' : ''}
                      />
                      {errors.contactNumber && <p className="err-msg">{errors.contactNumber}</p>}
                    </div>
                  </div>
                </div>
              )}

            </div>

            {/* Recent complaints for this store */}
            {(loadingRecent || recentComplaints.length > 0) && (
              <div className="rcl-wrap" style={{ padding: '10px 16px 12px' }}>
                <div className="rcl-title">
                  Recent complaints — {form.storeName || form.storeCode || ''}
                  {recentComplaints.length > 0 && (
                    <span className="rcl-count">{recentComplaints.length}</span>
                  )}
                </div>
                {loadingRecent ? (
                  <p className="rcl-loading">Loading…</p>
                ) : (
                  <div className="rcl-rows">
                    {recentComplaints.map((c, idx) => (
                      <div key={idx} className="rcl-row">
                        <span className="rcl-no">{c.complaintno || `#${c.complaintid}`}</span>
                        <span className="rcl-product" title={c.productname}>{c.productname || '—'}</span>
                        <span className="rcl-nature" title={c.natureofproblem}>{c.natureofproblem || '—'}</span>
                        <span className={`rcl-status rcl-s-${(c.status || 'unknown').toLowerCase().replace(/[\s/]+/g, '-')}`}>{c.status || '—'}</span>
                        <span className="rcl-date">{c.created ? new Date(c.created).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '—'}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Complaint workflow — clean, aligned form layout */}
        <div className="card workflow-card">
          <div className="wf-header">
            <h3 className="card-title">Complaint Workflow</h3>
            <span className="wf-count">9 steps</span>
          </div>
          {loadingRef && <p className="hint">Loading product and nature lists from SQL…</p>}
          {!loadingRef && refError && (
            <div className="wf-notice warn">⚠ {refError}</div>
          )}
          {autoFillNote && (
            <div className="wf-notice ok">✓ {autoFillNote}</div>
          )}
          <div className="wf-grid">
            {COMPLAINT_STEPS.map((step, i) => (
              <WorkflowStep key={step.name} n={i + 1} title={step.name} sub={step.sub} wide={i === 8}>
                {i === 0 && (
                  <>
                    <ProductSearch
                      products={products}
                      value={form.productName}
                      error={!!errors.productName}
                      onChange={p => {
                        const fixedVendor = getFixedVendor(p.name);
                        const hoDirect    = isHoDirectProduct(p.name);
                        const amcLookup   = isAmcLookupProduct(p.name);
                        const autoWarranty = getAutoWarranty(p.name);
                        // Keep a manually chosen warranty (e.g. Under AMC) when
                        // changing between ordinary products. Only auto-routed
                        // products replace it, and leaving one clears it.
                        const previousWarranty = wfRef.current.warranty;
                        const warranty = autoWarranty ||
                          (AUTO_WARRANTY_VALUES.has(previousWarranty) ? '' : previousWarranty);

                        // HTML product selection sets the category from the
                        // chosen product and auto-routes special products.
                        let vendorName = p.vendor || '';
                        if (fixedVendor)      vendorName = fixedVendor;
                        else if (hoDirect)    vendorName = 'N/A — HO Direct';
                        else if (amcLookup || isGensetProduct(p.name) || isFireProductName(p.name)) vendorName = '';

                        const nextWf = {
                          ...wfRef.current,
                          category: p.category || '',
                          warranty,
                          vendorQuery: '',
                          vendorFreeText: '',
                          noneBrand: '',
                        };
                        formRef.current = { ...formRef.current, productName: p.name, vendorName };
                        wfRef.current = nextWf;
                        setWf(nextWf);
                        setGensetChoice('');
                        setForm(f => {
                          const next = {
                            ...f,
                            productName: p.name,
                            productShortName: p.shortName || '',
                            vendorName,
                            productType: p.category || '',
                          };
                          // Portal rule: temperature nature is AC-only.
                          if (!showsTemperatureOption(p.name) && isTemperatureNature(f.natureOfComplaint)) {
                            next.natureOfComplaint = '';
                            next.complaintType = '';
                            next.tatDays = '';
                          }
                          return next;
                        });
                      }}
                      disabled={loadingRef}
                    />
                    {errors.productName && <p className="err-msg">{errors.productName}</p>}
                  </>
                )}
                {i === 1 && (
                  <>
                    <AddableSelect
                      className="wf-input"
                      value={wf.category}
                      disabled={!!form.productName}
                      options={categoryOptions}
                      placeholder="— Select category —"
                      storageKey="categories"
                      inputPlaceholder="New category name"
                      onChange={value => setWf(w => ({ ...w, category: value }))}
                    />
                    {form.productName && (
                      <p className="wf-msg ok">✓ Auto-selected from “{form.productName}” — change the product to change the category.</p>
                    )}
                  </>
                )}
                {i === 2 && (
                  <>
                    <AddableSelect
                      className="wf-input"
                      error={!!errors.natureOfComplaint}
                      value={form.natureOfComplaint}
                      options={visibleNatures.map(n => n.nature)}
                      placeholder="— Select Nature of Complaint —"
                      storageKey="natures"
                      inputPlaceholder="New nature of complaint"
                      onAddValue={addCustomNature}
                      onChange={handleNatureChange}
                    />
                    {!showsTemperatureOption(form.productName) && (
                      <p className="wf-help">Temperature complaints are shown only for AC / Server Room AC (portal rule).</p>
                    )}
                    {errors.natureOfComplaint && <p className="err-msg">{errors.natureOfComplaint}</p>}
                  </>
                )}
                {i === 3 && (
                  isAutoRouted ? (
                    <p className={`wf-msg ${isFixedVendor || isHoDirect ? 'ok' : ''}`}>
                      {isFixedVendor && `Portal rule — vendor ${getFixedVendor(form.productName)} auto-assigned; warranty step skipped.`}
                      {isHoDirect && 'Portal rule — routed to Facility Manager / HO Team; warranty and vendor steps skipped.'}
                      {isGenset && 'Portal rule — genset skips warranty; choose the brand in the Vendor step.'}
                      {isFireProduct && 'Portal rule — fire products skip warranty; vendor from sticker is optional.'}
                    </p>
                  ) : (
                    <>
                      <select className={`wf-input ${errors.warranty ? 'err' : ''}`} value={wf.warranty || ''} onChange={e => {
                        const warranty = e.target.value;
                        const nextWf = {
                          ...wfRef.current,
                          warranty,
                          vendorQuery: '',
                          vendorFreeText: '',
                          noneBrand: '',
                        };
                        setWf(nextWf);
                        wfRef.current = nextWf;
                        // Portal buildVendorStep() resets the vendor on every
                        // warranty switch — never keep a value from the previous
                        // status (brand → AMC → plain text, etc.).
                        setGensetChoice('');
                        setForm(f => ({ ...f, vendorName: '' }));
                      }}>
                        <option value="">— Select warranty / AMC status —</option>
                        {['Under Warranty', 'Under AMC', 'Not Applicable'].map(x => <option key={x} value={x}>{x}</option>)}
                      </select>
                      {wf.warranty === 'Not Applicable' && (
                        <p className="wf-help">Not sure? Portal guidance says select Not Applicable — the team verifies during inspection.</p>
                      )}
                      {errors.warranty && <p className="err-msg">{errors.warranty}</p>}
                    </>
                  )
                )}
                {i === 4 && (
                  <div className="wf-stack">
                    {isFixedVendor && (
                      <p className="wf-msg ok">
                        Portal rule — {getFixedVendor(form.productName)} auto-assigned as the vendor.
                      </p>
                    )}
                    {isHoDirect && (
                      <p className="wf-msg ok">Portal rule — no vendor required; routed to HO / Facility Manager.</p>
                    )}
                    {isGenset && (
                      <>
                        <p className="wf-help">Portal rule — choose Kirloskar, or send other brands to HO.</p>
                        <div className="wf-inline">
                          <button
                            type="button"
                            className={`wf-btn ${gensetChoice === 'Kirloskar' ? 'active' : ''}`}
                            onClick={() => { setGensetChoice('Kirloskar'); setForm(f => ({ ...f, vendorName: 'Kirloskar' })); }}
                          >
                            Kirloskar
                          </button>
                          <button
                            type="button"
                            className={`wf-btn ${gensetChoice === 'other' ? 'active' : ''}`}
                            onClick={() => { setGensetChoice('other'); setForm(f => ({ ...f, vendorName: 'N/A — HO Direct' })); }}
                          >
                            Other brand (HO)
                          </button>
                        </div>
                        {errors.vendor && <p className="err-msg">{errors.vendor}</p>}
                      </>
                    )}
                    {isFireProduct && (
                      <>
                        <p className="wf-help">Portal rule — enter the vendor from the unit sticker. This is optional.</p>
                        <input
                          className="wf-input"
                          type="text"
                          placeholder="Sticker vendor (optional)"
                          value={wf.vendorFreeText}
                          onChange={e => {
                            const v = e.target.value;
                            setWf(w => ({ ...w, vendorFreeText: v }));
                            setForm(f => ({ ...f, vendorName: v.trim() }));
                          }}
                        />
                      </>
                    )}
                    {isAmcManualMode && (
                      <>
                        {isAmcStoreMode && (
                          <p className={`wf-msg ${storeAmcVendors.length ? 'ok' : ''}`}>
                            {storeAmcVendors.length
                              ? `✓ ${form.storeCode} · ${amcServiceType}: ${storeAmcVendors[0]} — auto-filled from the store record`
                              : `No ${amcServiceType} vendor mapped for ${form.storeCode || 'this store'} — select below or enter manually.`}
                          </p>
                        )}
                        <p className="wf-help">
                          {isAmcStoreMode
                            ? 'Auto-filled from this store’s AMC record — you can change it below or type a custom vendor name.'
                            : 'Select the AMC vendor from the live SQL list, or type a custom vendor name.'}
                        </p>
                        <input
                          className="wf-input"
                          type="text"
                          placeholder="Search AMC vendor…"
                          value={wf.vendorQuery}
                          onChange={e => setWf(w => ({ ...w, vendorQuery: e.target.value }))}
                        />
                        <AddableSelect
                          className="wf-input"
                          error={!!errors.vendor}
                          value={form.vendorName}
                          options={filteredVendors}
                          placeholder="— Select AMC vendor —"
                          storageKey="vendors"
                          inputPlaceholder="New AMC vendor name"
                          onChange={value => {
                            setWf(w => ({ ...w, vendorFreeText: '' }));
                            setForm(f => ({ ...f, vendorName: value }));
                          }}
                        />
                        <input
                          className="wf-input"
                          type="text"
                          placeholder="Or enter AMC vendor manually"
                          value={wf.vendorFreeText}
                          onChange={e => {
                            const v = e.target.value;
                            setWf(w => ({ ...w, vendorFreeText: v, vendorQuery: '' }));
                            setForm(f => ({ ...f, vendorName: v.trim() }));
                          }}
                        />
                        {errors.vendor && <p className="err-msg">{errors.vendor}</p>}
                      </>
                    )}
                    {isBrandMode && (
                      <>
                        <input
                          className="wf-input"
                          type="text"
                          placeholder="Search brand…"
                          value={wf.vendorQuery}
                          onChange={e => setWf(w => ({ ...w, vendorQuery: e.target.value }))}
                        />
                        <AddableSelect
                          className="wf-input"
                          error={!!errors.vendor}
                          value={form.vendorName === 'N/A — HO Direct' ? '__none__' : form.vendorName}
                          options={filteredBrands}
                          extraOptions={[{ value: '__none__', label: 'None of the above (HO team will handle)' }]}
                          placeholder="— Select brand —"
                          storageKey="vendors"
                          inputPlaceholder="New brand name"
                          onChange={value => {
                            setWf(w => ({ ...w, noneBrand: '' }));
                            setForm(f => ({ ...f, vendorName: value === '__none__' ? 'N/A — HO Direct' : value }));
                          }}
                        />
                        {form.vendorName === 'N/A — HO Direct' && (
                          <input
                            className="wf-input"
                            type="text"
                            placeholder="Brand name (optional — added to remarks)"
                            value={wf.noneBrand}
                            onChange={e => setWf(w => ({ ...w, noneBrand: e.target.value }))}
                          />
                        )}
                        <p className="wf-help">
                          {brandOptions.length} brand(s) available for {form.productName || 'this product'}
                          {!PRODUCT_VENDORS[norm(form.productName)] && ' — showing the standard warranty brand list'}
                        </p>
                        {form.vendorName && form.vendorName !== 'N/A — HO Direct' && (
                          warrantyMasterEmail
                            ? <p className="wf-help wf-warranty-hint">Warranty routing → {warrantyMasterEmail}</p>
                            : <p className="wf-help wf-warranty-hint missing">No warranty email on file — add it under AMC Vendors → Warranty Emails.</p>
                        )}
                        {errors.vendor && <p className="err-msg">{errors.vendor}</p>}
                      </>
                    )}
                    {isPlainVendorMode && (
                      <>
                        <p className="wf-help">
                          Select the vendor from the live SQL list, or type a custom name / NA.
                        </p>
                        <input
                          className="wf-input"
                          type="text"
                          placeholder="Search vendor…"
                          value={wf.vendorQuery}
                          onChange={e => setWf(w => ({ ...w, vendorQuery: e.target.value }))}
                        />
                        <AddableSelect
                          className="wf-input"
                          error={!!errors.vendor}
                          value={form.vendorName}
                          options={filteredVendors}
                          placeholder="— Select vendor —"
                          storageKey="vendors"
                          inputPlaceholder="New vendor name"
                          onChange={value => {
                            setWf(w => ({ ...w, vendorFreeText: '' }));
                            setForm(f => ({ ...f, vendorName: value }));
                          }}
                        />
                        <input
                          className="wf-input"
                          type="text"
                          placeholder="Or enter vendor manually (or NA)"
                          value={wf.vendorFreeText}
                          onChange={e => {
                            const v = e.target.value;
                            setWf(w => ({ ...w, vendorFreeText: v, vendorQuery: '' }));
                            setForm(f => ({ ...f, vendorName: v.trim() }));
                          }}
                        />
                        {errors.vendor && <p className="err-msg">{errors.vendor}</p>}
                      </>
                    )}
                    {!wf.warranty && <p className="wf-help">Select a warranty status first.</p>}
                  </div>
                )}
                {i === 5 && (
                  <>
                    {isAcProduct && quantity > 1 && (
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, fontSize: 14, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={multipleUnits}
                          onChange={e => { setMultipleUnits(e.target.checked); if (e.target.checked) setForm(f => ({ ...f, productLocation: '' })); }}
                        />
                        Multiple Units — each AC is in a different location (set location per unit below)
                      </label>
                    )}
                    {!multipleUnits && (
                      <>
                        <input className={`wf-input ${errors.productLocation ? 'err' : ''}`} type="text" placeholder="e.g. Ground Floor near lift" value={form.productLocation} onChange={e => setForm(f => ({ ...f, productLocation: e.target.value }))} />
                        {errors.productLocation && <p className="err-msg">{errors.productLocation}</p>}
                      </>
                    )}
                    {multipleUnits && isAcProduct && quantity > 1 && (
                      <p className="hint" style={{ color: '#16a34a', marginTop: 4 }}>Location will be entered for each unit in the AC Units section below.</p>
                    )}
                  </>
                )}
                {i === 6 && (
                  <div className="wf-stack">
                    {ATTACHMENT_MANDATORY.includes(form.complaintType) && !noImage && (
                      <p className="wf-help">Mandatory for {form.complaintType} complaints.</p>
                    )}
                    {!noImage && (
                      <>
                        <input
                          className={`wf-input wf-file ${errors.attachments ? 'err' : ''}`}
                          type="file"
                          accept=".jpg,.jpeg,.png,.pdf"
                          multiple
                          onChange={e => setForm(f => ({ ...f, attachments: Array.from(e.target.files || []) }))}
                        />
                        <p className="wf-help">Accepted: JPG, PNG, PDF</p>
                        {form.attachments.length > 0 && (
                          <ul className="file-list">
                            {form.attachments.map((f, i) => <li key={i}>📎 {f.name}</li>)}
                          </ul>
                        )}
                      </>
                    )}
                    <label className="no-image-check">
                      <input
                        type="checkbox"
                        checked={noImage}
                        onChange={e => { setNoImage(e.target.checked); setForm(f => ({ ...f, attachments: e.target.checked ? [] : f.attachments })); }}
                      />
                      No image available / will be shared later
                    </label>
                    {errors.attachments && <p className="err-msg">{errors.attachments}</p>}
                  </div>
                )}
                {i === 7 && (
                  <>
                    <div className="wf-remarks-head">
                      <span>Describe the problem</span>
                      <button
                        type="button"
                        className={`btn-ai-polish ${polishing ? 'loading' : ''}`}
                        onClick={polishRemarks}
                        disabled={polishing || !form.remarks.trim()}
                        title="Let AI rewrite this professionally"
                      >
                        {polishing ? '✦ Polishing…' : '✦ AI Polish'}
                      </button>
                    </div>
                    <textarea className={`wf-input ${errors.remarks ? 'err' : ''}`} rows={3} placeholder="Describe the problem…" value={form.remarks} onChange={e => setForm(f => ({ ...f, remarks: e.target.value }))} />
                    <p className="wf-help">You can write in English or Hinglish — AI Polish will rewrite it professionally.</p>
                    {errors.remarks && <p className="err-msg">{errors.remarks}</p>}
                  </>
                )}
                {i === 8 && (
                  <div className="wf-review">
                    {[
                      ['Type', form.complaintType],
                      ['Category', wf.category],
                      ['Product', form.productName],
                      ['Nature', form.natureOfComplaint],
                      ['Warranty', wf.warranty],
                      ['Vendor', form.vendorName],
                      ...(wf.noneBrand ? [['Brand info', wf.noneBrand]] : []),
                      ['Location', form.productLocation],
                      ['Attachments', form.attachments.length ? form.attachments.map(f => f.name).join(', ') : ''],
                      ['Remarks', form.remarks],
                    ].map(([label, value]) => (
                      <div key={label} className="wf-review-item">
                        <span>{label}</span>
                        <strong className={value ? '' : 'empty'}>{value || '—'}</strong>
                      </div>
                    ))}
                  </div>
                )}
              </WorkflowStep>
            ))}
          </div>
        </div>

        {/* Auto-calculated */}
        {form.complaintType && (
          <div className="auto-card">
            <h3 className="card-title">Auto-Calculated</h3>
            <div className="auto-grid">
              <div className="auto-item">
                <span>Complaint Type</span>
                <strong className={`type-badge type-${form.complaintType.toLowerCase()}`}>{form.complaintType}</strong>
              </div>
              <div className="auto-item">
                <span>TAT</span>
                <strong>{form.tatDays} day{form.tatDays > 1 ? 's' : ''}</strong>
              </div>
              <div className="auto-item">
                <span>Case Logging Date</span>
                <strong>{formatDate(today)}</strong>
              </div>
              <div className="auto-item">
                <span>Expected Date of Closure (EDC)</span>
                <strong className="edc-value">{edc ? formatDate(edc) : '—'}</strong>
              </div>
            </div>
          </div>
        )}

        {/* Number of ACs — only shown when product is AC/HVAC */}
        {isAcProduct && (
          <div className="card">
            <h3 className="card-title">Number of AC Units</h3>
            <p className="hint" style={{ marginBottom: 12 }}>
              All AC units will be covered under <strong>1 complaint number</strong>. Add location and issue for each unit below.
            </p>
            <div className="field" style={{ marginBottom: 16 }}>
              <label style={{ fontWeight: 500, fontSize: 14 }}>Product Type <span style={{ color: '#64748b', fontWeight: 400 }}>(e.g. Split, Cassette, Duct)</span></label>
              <input
                type="text"
                className="wf-input"
                placeholder="e.g. Split AC, Duct AC, Cassette AC…"
                value={form.productType}
                onChange={e => setForm(f => ({ ...f, productType: e.target.value }))}
                style={{ marginTop: 6 }}
              />
            </div>
            <div className="qty-row">
              {[1,2,3,4,5,6,7,8,9,10].map(n => (
                <button
                  key={n}
                  type="button"
                  className={`qty-btn ${quantity === n ? 'active' : ''}`}
                  onClick={() => { setQuantity(n); setWarrantyQty(w => Math.min(w, n - 1)); }}
                >{n}</button>
              ))}
              <input
                type="number"
                min={1} max={20}
                value={quantity}
                onChange={e => {
                  const v = Math.max(1, Math.min(20, parseInt(e.target.value) || 1));
                  setQuantity(v);
                  setWarrantyQty(w => Math.min(w, v - 1));
                }}
                className="qty-input"
                title="Enter custom quantity (max 20)"
              />
            </div>

            {/* Warranty split — shown when more than 1 AC */}
            {quantity > 1 && (
              <div className="warranty-split">
                <div className="warranty-split-label">
                  Of these {quantity} ACs, how many are under warranty?
                </div>
                <div className="qty-row" style={{ marginTop: 8, alignItems: 'center' }}>
                  <input
                    type="number"
                    min={0}
                    max={quantity}
                    value={warrantyQty}
                    onChange={e => setWarrantyQty(Math.max(0, Math.min(quantity, parseInt(e.target.value) || 0)))}
                    className="qty-input"
                    style={{ width: 70 }}
                    placeholder="0"
                  />
                  <button
                    type="button"
                    className={`qty-btn${warrantyQty === quantity ? ' active warranty' : ''}`}
                    onClick={() => setWarrantyQty(quantity)}
                  >All</button>
                </div>
                {warrantyQty > 0 && (
                  <>
                    <div className="warranty-note">
                      {warrantyQty === quantity
                        ? `All ${quantity} units under warranty — 1 complaint will be logged.`
                        : `2 complaints will be logged: ${quantity - warrantyQty} AMC unit${quantity - warrantyQty !== 1 ? 's' : ''} + ${warrantyQty} Warranty unit${warrantyQty !== 1 ? 's' : ''} with separate vendors.`}
                    </div>
                    <div className="field" style={{ marginTop: 12 }}>
                      <label>Warranty Vendor <span style={{ color: '#64748b', fontWeight: 400 }}>(manufacturer handling the claim)</span></label>
                      <AddableSelect
                        value={warrantyVendor}
                        options={[...new Set(products.map(p => p.vendor).filter(Boolean))].sort()}
                        placeholder={`— Same as AMC vendor (${form.vendorName || 'none selected'}) —`}
                        storageKey="vendors"
                        inputPlaceholder="New warranty vendor name"
                        onChange={setWarrantyVendor}
                      />
                      <p className="hint">Select the manufacturer handling the warranty claim.</p>
                    </div>
                  </>
                )}
                {warrantyQty === 0 && quantity > 1 && (
                  <p className="qty-note">1 complaint will be logged covering all {quantity} units.</p>
                )}
              </div>
            )}
            {quantity === 1 && (
              <p className="qty-note" style={{ marginTop: 8 }}>1 complaint will be logged.</p>
            )}

            {/* Per-unit locations + nature — shown when logging multiple units */}
            {quantity > 1 && (
              <div className="unit-locations">
                <div className="unit-locations-title">
                  Unit Details
                  <span className="unit-locations-hint">Set location and, if different from the main selection above, the nature of complaint for each unit — shown in the escalation email</span>
                </div>
                <div className="unit-locations-grid">
                  {Array.from({ length: quantity }, (_, i) => (
                    <div key={i} className="unit-loc-row">
                      <span className="unit-loc-label">
                        Unit {i + 1}
                        {i >= quantity - warrantyQty && warrantyQty > 0 && <span className="unit-loc-warranty">W</span>}
                      </span>
                      <input
                        type="text"
                        className="unit-loc-input"
                        placeholder={form.productLocation || 'e.g. Ground Floor, Near Entrance…'}
                        value={unitLocations[i] !== undefined ? unitLocations[i] : ''}
                        onChange={e => {
                          const updated = Array.from({ length: quantity }, (_, j) =>
                            unitLocations[j] !== undefined ? unitLocations[j] : ''
                          );
                          updated[i] = e.target.value;
                          setUnitLocations(updated);
                        }}
                      />
                      <AddableSelect
                        className="unit-loc-input"
                        style={{ marginTop: 6 }}
                        value={unitNatures[i] !== undefined ? unitNatures[i] : ''}
                        options={natures.map(n => n.nature)}
                        placeholder={`— Same as main: ${form.natureOfComplaint || 'none selected'} —`}
                        storageKey="natures"
                        inputPlaceholder="New nature of complaint"
                        onAddValue={addCustomNature}
                        onChange={value => {
                          const updated = Array.from({ length: quantity }, (_, j) =>
                            unitNatures[j] !== undefined ? unitNatures[j] : ''
                          );
                          updated[i] = value;
                          setUnitNatures(updated);
                        }}
                      />
                    </div>
                  ))}
                </div>
                <p className="unit-loc-hint-text">Leave blank to use the main location above for that unit.</p>
              </div>
            )}
          </div>
        )}

        <div className="form-actions">
          <button type="button" className="btn-ghost" onClick={handleReset} disabled={submitting}>Clear Form</button>
          <button type="submit" className="btn-primary" disabled={submitting}>
            {submitting ? 'Logging…' : 'Log Case →'}
          </button>
        </div>
      </form>
    </div>
  );
}
